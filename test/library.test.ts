import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Library } from '../src/library.ts';
import { importOfficial, findOfficial } from '../src/official.ts';
import { auditMetric } from '../src/person.ts';

test('локальная библиотека сохраняет происхождение, очередь и права независимо от SHA-256', async () => {
  const dir = mkdtempSync(join(tmpdir(),'fsra-library-'));
  const library = new Library(dir);
  try {
    const image = join(dir,'scan.png');
    writeFileSync(image,Buffer.from('89504e470d0a1a0a','hex'));
    const source = {source:'test fixture', rights:'public_domain', locality:'Lipcani', year:1912};
    const publicCopy = library.importFile(image,source);
    assert.equal(library.importFile(image,source).id,publicCopy.id);
    const restricted = library.importFile(image,{...source,rights:'restricted_manual'});
    assert.equal(publicCopy.sha256,restricted.sha256);
    assert.notEqual(publicCopy.id,restricted.id);
    await assert.rejects(library.queue(restricted.id,{}),/ручной/);
    library.addTranscript(publicCopy.id,1,'Tesseract/rus','Хава Гойхманъ');
    const queue = await library.queue(publicCopy.id,{});
    assert.equal((await library.work(queue.id,'pause')).paused,true);
    assert.equal((await library.work(queue.id,'continue')).completed,1);
    const backup = join(dir,'backup.sqlite');
    library.backup(backup);
    assert.ok(existsSync(backup));
  } finally {
    library.close();
    rmSync(dir,{recursive:true,force:true});
  }
});

test('проверенная строка описи сохраняет номер строки отдельно от архивного шифра', async () => {
  const dir = mkdtempSync(join(tmpdir(),'fsra-official-'));
  const library = new Library(dir);
  try {
    const source = join(dir,'inventory.csv');
    writeFileSync(source,'fond,inventory,entry,page,locality,from,to,title,event,status\n211,34,14,2,Lipcani,1911,1913,Registre,metric_general,verified_official_row\n');
    const input = {path:source,url:'https://arhiva.gov.md/inventory.csv',authorization:true};
    assert.equal((await importOfficial(library.db,input)).added,1);
    assert.equal((await importOfficial(library.db,input)).added,0);
    const rows = findOfficial(library.db,{places:['Lipcani'],from:1912,to:1912,event:'birth'});
    assert.equal(rows[0].entry,'14');
    assert.equal(rows[0].file,'');
    assert.equal(rows[0].eventStatus,'section_requires_verification');
  } finally {
    library.close();
    rmSync(dir,{recursive:true,force:true});
  }
});

test('аудит отделяет городские браки, неопределённые разделы и пригороды', () => {
  const results = [
    {ref:'1',locality:'or. Chişinău, Rabinat',title:'căsătoriţi'},
    {ref:'2',locality:'or. Chişinău, sub. Buiucani',title:'căsătoriţi'},
    {ref:'3',locality:'Chișinău',title:'nașteri'},
    {ref:'4',locality:'oraşul Chişinău',title:'Registre metricale'},
  ];
  const archive = {search:()=>({results,nextOffset:null})};
  const audit = auditMetric(archive as never,{locality:'Chișinău',from:1880,to:1900,event:'marriage'});
  assert.deepEqual(audit.explicit.results.map(row=>row.ref),['1']);
  assert.deepEqual(audit.pending.results.map(row=>row.ref),['4']);
  assert.equal(audit.excluded.fullyExcludedCases,2);
});
