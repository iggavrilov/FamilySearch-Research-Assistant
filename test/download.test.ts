import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Downloads, bookFrames } from '../src/download.ts';
import { Library } from '../src/library.ts';
import { browserProfile } from '../src/browser.ts';

const book={
  url:'https://www.familysearch.org/ark:/61903/3:1:3QS7-99SG-S341?i=2&groupId=1943763',
  title:'Test book',dgs:'005610764',total:380,frames:[3,4],
  source:{archive:'ANRM',fond:'211',inventory:'19',file:'123',locality:'Lipcani',source:'unit fixture',rights:'authorized_local'},
};
test('номера кадров отображаются в порядке книги, без повторов и выхода за пределы',()=>{
  assert.deepEqual(bookFrames({...book,frames:[10,4,10,5]}),[4,5,10]);
  assert.deepEqual(bookFrames({...book,frames:undefined,from:5,to:8}),[5,6,7,8]);
  assert.throws(()=>bookFrames({...book,frames:[381]}),/список/);
});
test('Chrome и Edge используют отдельные постоянные профили',()=>{
  assert.equal(browserProfile('chrome').channel,'chrome');
  assert.match(browserProfile('chrome').profile,/chrome-profile$/);
  assert.match(browserProfile('msedge').profile,/edge-profile$/);
  assert.throws(()=>browserProfile('chromium'),/FSRA_BROWSER/);
});
test('очередь сверяет пределы и исключает уже сохранённый кадр без запуска браузера',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'fsra-download-'));
  const previous=process.env.FSRA_DOWNLOAD_PERMISSION;
  const library=new Library(dir);
  try{
    const dl=new Downloads(library);
    delete process.env.FSRA_DOWNLOAD_PERMISSION;
    assert.throws(()=>dl.create([book]),/FSRA_DOWNLOAD_PERMISSION/);
    const permission=join(dir,'permission.json');
    process.env.FSRA_DOWNLOAD_PERMISSION=permission;
    writeFileSync(permission,JSON.stringify({method:'viewer_download',reference:'test',maxAttempts:3,intervalMs:1,
      books:[{url:book.url,title:book.title,dgs:book.dgs,from:3,to:5}]}));
    assert.throws(()=>dl.create([{...book,frames:[6]}]),/за пределами/);
    assert.throws(()=>dl.create([{...book,frames:undefined,whole:true}]),/за пределами/);
    const jpeg=join(dir,'placeholder.jpg');
    writeFileSync(jpeg,Buffer.from('ffd8ff','hex'));
    const holding=library.importFile(jpeg,{...book.source,dgs:book.dgs,image:'3',url:book.url});
    const job=dl.create([book]);
    assert.equal(dl.pause(job.id).paused,true);
    const result=await new Downloads(library).run(job.id,1);
    assert.deepEqual(result.counts,{exists:1,pending:1});
    assert.equal(result.frames[0].holding,holding.id);
    assert.equal(dl.viewer.context,undefined);
    dl.viewer.open=async()=>dl.viewer.guard() as never;
    dl.viewer.page={isClosed:()=>true};
    const closed=await dl.run(job.id);
    assert.equal(closed.paused,true);
    assert.match(String(closed.frames[1].detail),/закрыт/);
    assert.equal(closed.frames[1].state,'pending');
    dl.viewer.page={isClosed:()=>false,url:()=>'https://ident.familysearch.org/login',
      getByText:()=>({first:()=>({isVisible:async()=>false})}),
      locator:()=>({count:async()=>0})};
    const signedOut=await dl.run(job.id);
    assert.equal(signedOut.paused,true);
    assert.match(String(signedOut.frames[1].detail),/Требуется вход/);
    assert.equal(signedOut.frames[0].state,'exists');
    const interrupted=dl.create([{...book,frames:[5]}]);
    const location={total:380,current:5,ark:'TEST-FRAME-5',url:book.url,input:null};
    dl.viewer.open=async()=>location;
    dl.viewer.move=async()=>location;
    let clicks=0;
    dl.viewer.download=async(_path,beforeClick)=>{
      beforeClick();
      clicks++;
      throw new Error('Target page, context or browser has been closed');
    };
    const inFlight=await dl.run(interrupted.id);
    assert.equal(inFlight.frames[0].state,'clicking');
    const uncertain=await dl.run(interrupted.id);
    assert.match(String(uncertain.frames[0].detail),/Исход предыдущего нажатия неизвестен/);
    assert.equal(clicks,1);
    dl.viewer.open=async()=>dl.viewer.guard() as never;
    dl.viewer.blocking='HTTP 403';
    dl.viewer.page={isClosed:()=>false,getByText:()=>({first:()=>({isVisible:async()=>true})}),
      locator:()=>({innerText:async()=>'Access Denied\nError 15\nIncident ID: TEST-123456'})};
    const denied=await dl.run(job.id);
    assert.match(String(denied.security?.reason),/Error 15 · HTTP 403 · Incident ID TEST-123456/);
    dl.block('Test Error 15');
    await assert.rejects(new Downloads(library).run(job.id,1),/Error 15/);
    assert.equal(dl.status(job.id).paused,true);
  }finally{
    if(previous===undefined) delete process.env.FSRA_DOWNLOAD_PERMISSION;
    else process.env.FSRA_DOWNLOAD_PERMISSION=previous;
    library.close();
    rmSync(dir,{recursive:true,force:true});
  }
});
