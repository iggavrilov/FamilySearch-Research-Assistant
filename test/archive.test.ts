import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Archive, archiveQuery, csv } from '../src/archive.ts';
import { detectLayout } from '../src/layout.ts';

function fixture(date:number) {
  const ref='211-1/1';
  return [
    JSON.stringify({cote:ref,villages:[{village_inventory:'or. Bălţi',folios:'7',view:3,image_url:'https://www.familysearch.org/ark:/61903/3:1:ABC'}],films:[]}),
    'cote,village_inventory,church,view,image_url,other_spellings,folios\n'+ref+',or. Bălţi,Sf. Nicolae,3,https://www.familysearch.org/ark:/61903/3:1:ABC,,7',
    'cote,inventory,file,uezd,year_from,year_to,microfilm,file_start_url,film_url\n'+ref+',1,1,Bălți,'+date+','+date+',1234,,https://www.familysearch.org/search/film/000123456',
  ].map(value=>Buffer.from(value));
}
test('архивный CSV сохраняет экранирование, переносы и ведущие нули', ()=>{
  assert.deepEqual(csv('\uFEFFa,b\r\n001,"строка, ""цитата""\nвторая"\r\n').rows,
    [{a:'001',b:'строка, "цитата"\nвторая'}]);
  assert.throws(()=>csv('a,b\n1,"broken'));
  assert.equal(archiveQuery({query:'Find birth registers in Beltsy between 1890 and 1895'}).event,'birth');
  assert.equal(archiveQuery({query:'Registre de naștere din Bălți 1890–1895'}).from,1890);
  assert.equal(archiveQuery({query:'Найди метрические книги Бельц 1890–1895'}).to,1895);
});
test('архивные снимки проверяются, повторный импорт идемпотентен, откат возвращает предыдущий',async ()=>{
  const root=await mkdtemp(join(tmpdir(),'fsra-archive-'));
  const archive=new Archive(root);
  try {
    const old=archive.import('metric',fixture(1890))[0];
    assert.equal(archive.import('metric',fixture(1890))[0].version,old.version);
    const changed=archive.import('metric',fixture(1891))[0];
    assert.equal(changed.previousVersion,old.version);
    assert.throws(()=>archive.import('metric',[Buffer.from('{}'),...fixture(1892).slice(1)]));
    assert.equal(archive.coverage()[0].version,changed.version);
    assert.equal(archive.search({locality:'Бэлць',from:1890,to:1890}).cases,0);
    assert.equal(archive.rollback('metric')[0].version,old.version);
    const search=archive.search({locality:'Бѣльцы',from:1890,to:1890,event:'birth',dgs:'123456'});
    assert.equal(search.cases,1);
    assert.equal(search.results[0].eventStatus,'check_book_section');
    assert.equal(archive.link(String(search.results[0].id)).access,'requires_manual_verification');
    assert.equal(archive.search({locality:'несуществующее'}).status,'no_matching_index_rows');
  } finally {archive.close();await rm(root,{recursive:true,force:true});}
});
test('проекции различают светлый центральный сгиб и одиночный лист',()=>{
  const spread=detectLayout({width:800,height:400,vertical:Array.from({length:100},(_,i)=>i>44&&i<56?0:15),
    horizontal:Array.from({length:50},(_,i)=>i===20||i===35?70:8)});
  assert.equal(spread.leafBoxes.length,2);
  assert.deepEqual(spread.rowLines,[160,280]);
  assert.equal(detectLayout({width:400,height:800,vertical:Array(50).fill(4),horizontal:Array(100).fill(4)}).spread,false);
});
