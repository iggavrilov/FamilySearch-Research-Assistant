import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { readFileSync, statSync } from 'node:fs';
import { extname } from 'node:path';
import { promisify } from 'node:util';
import type { DatabaseSync } from 'node:sqlite';
import { csv } from './archive.ts';
import { privatePath } from './local-path.ts';
import { normalize } from './research.ts';
const exec=promisify(execFile);
export const officialHosts=['arhiva.gov.md','www.arhiva.gov.md','doc.arhiva.gov.md'];
export function httpsLink(value:string,hosts?:string[]) {
  const url=new URL(value);
  if(url.protocol!=='https:' || url.username || url.password || url.port || (hosts&&!hosts.includes(url.hostname)) ||
      [...url.searchParams.keys()].some(key=>/token|session|password|secret|^code$/i.test(key))) throw new Error('Недопустимый URL источника');
  return url.href;
}
const fieldNames=['fond','inventory','file','locality','parish','religion','from','to','event','page','title','familysearch','status','entry','sourceText'] as const;
export type OfficialRow=Record<typeof fieldNames[number],string>;
type Fields=Partial<OfficialRow>;
const field=(value:unknown,limit=4000)=>{
  if(value===null||value===undefined) return '';
  if(!['string','number'].includes(typeof value)||String(value).length>limit) throw new Error('Некорректное значение поля');
  return String(value).trim();
};
export function formatPlace(value:string) {
  return normalize(value.replace(/^(?:(?:or|s|t|col|tg)\.\s*|(?:ora[șşs]ul|satul|târgul|село|город)\s+)+/iu,''));
}
function htmlRows(body:string) {
  const decode=(s:string)=>s.replace(/<[^>]*>/g,' ').replace(/&(?:amp|lt|gt|quot|apos|nbsp);/g,
    n=>({'&amp;':'&','&lt;':'<','&gt;':'>','&quot;':'"','&apos;':"'",'&nbsp;':' '}[n]??n))
    .replace(/&#(x[0-9a-f]+|\d+);/gi,(_,n:string)=>{const code=n[0].toLowerCase()==='x'?parseInt(n.slice(1),16):Number(n);return code<=0x10ffff?String.fromCodePoint(code):'';}).replace(/\s+/g,' ').trim();
  return Array.from(body.matchAll(/<table\b[^>]*>([\s\S]*?)<\/table>/gi)).flatMap(table=>{
    const rows=Array.from(table[1].matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi),r=>
      Array.from(r[1].matchAll(/<t[dh]\b[^>]*>([\s\S]*?)<\/t[dh]>/gi),c=>decode(c[1])));
    return tableRows(rows);
  });
}
function tableRows(rows:string[][]) {
  const header=rows[0]?.map(s=>s.trim().toLowerCase());
  if(!header?.includes('title')||!header.includes('fond')||!header.includes('inventory')) return [];
  if(new Set(header).size!==header.length) throw new Error('Неуникальные заголовки');
  return rows.slice(1).filter(r=>r.some(Boolean)).map(r=>Object.fromEntries(header.map((h,i)=>[h,r[i]??''])));
}
const xlsxReader=String.raw`
import json,sys,re,zipfile,xml.etree.ElementTree as E
ns={'s':'http://schemas.openxmlformats.org/spreadsheetml/2006/main'}
with zipfile.ZipFile(sys.argv[1]) as z:
 if len(z.infolist())>500 or sum(x.file_size for x in z.infolist())>75000000: raise ValueError('xlsx size')
 def read(n):
  data=z.read(n)
  if b'<!DOCTYPE' in data.upper() or b'<!ENTITY' in data.upper(): raise ValueError('XML declaration')
  return E.fromstring(data)
 strings=[]
 if 'xl/sharedStrings.xml' in z.namelist():
  strings=[''.join(t.text or '' for t in a.findall('.//s:t',ns)) for a in read('xl/sharedStrings.xml').findall('s:si',ns)]
 sheets=[]
 for p in sorted(x for x in z.namelist() if re.fullmatch(r'xl/worksheets/sheet\d+\.xml',x)):
  rows=[]
  for row in read(p).findall('.//s:row',ns):
   arr=[]
   for c in row.findall('s:c',ns):
    if c.find('s:f',ns) is not None: raise ValueError('formulas are not imported')
    m=re.match(r'[A-Z]+',c.get('r','')); i=0
    if not m: continue
    for a in m.group(): i=i*26+ord(a)-64
    if i>80: raise ValueError('xlsx column limit')
    v=c.findtext('s:v','',ns); typ=c.get('t')
    if typ=='s': v=strings[int(v)]
    if typ=='inlineStr': v=''.join(t.text or '' for t in c.findall('.//s:t',ns))
    while len(arr)<i: arr.append('')
    arr[i-1]=v
   if arr: rows.append(arr)
  sheets.append(rows)
 print(json.dumps(sheets))
`;

export function officialSchema(db:DatabaseSync) {
  db.exec('CREATE TABLE IF NOT EXISTS official_sources(id TEXT PRIMARY KEY,url TEXT NOT NULL,sha TEXT NOT NULL,format TEXT NOT NULL,imported TEXT NOT NULL);'+
    'CREATE TABLE IF NOT EXISTS official_rows(id TEXT PRIMARY KEY,source TEXT NOT NULL REFERENCES official_sources,idkind TEXT NOT NULL,locality_key TEXT NOT NULL, payload TEXT NOT NULL);'+
    'CREATE INDEX IF NOT EXISTS official_place ON official_rows(locality_key);');
}
export async function importOfficial(db:DatabaseSync,input:{path:string;url:string;authorization:boolean;verifiedCsv?:string;fond?:string;inventory?:string}) {
  if(input.authorization!==true) throw new Error('Подтвердите право локальной обработки описи');
  const path=privatePath(input.path);
  const url=httpsLink(input.url,officialHosts);
  const ext=extname(path).toLowerCase();
  if(!['.pdf','.csv','.html','.htm','.xlsx'].includes(ext)||statSync(path).size>100*1024*1024) throw new Error('Несовместимый формат или размер описи');
  const content=readFileSync(path);
  const fileHash=createHash('sha256').update(content).digest('hex');
  let rows:Fields[]=[];
  let rawPages:string[]=[];
  if(ext==='.pdf') {
    if(content.subarray(0,5).toString()!=='%PDF-') throw new Error('Файл не является PDF');
    const commandOptions={timeout:120000,maxBuffer:24*1024*1024,windowsHide:true};
    const pythonPdf='import sys; from pypdf import PdfReader; sys.stdout.reconfigure(encoding="utf8"); print("\\f".join((p.extract_text(extraction_mode="layout") or "") or " " for p in PdfReader(sys.argv[1]).pages)+"\\f",end="")';
    const out=await exec(process.env.FSRA_PDFTOTEXT||'pdftotext',['-layout','-enc','UTF-8',path,'-'],commandOptions)
      .catch(()=>exec(process.env.FSRA_PYTHON||'python',['-c',pythonPdf,path],commandOptions))
      .catch(()=>{throw new Error('Для извлечения PDF нужен локальный pdftotext или Python с pypdf');});
    rawPages=out.stdout.split('\f');
    if(rawPages.at(-1)==='') rawPages.pop();
    if(input.verifiedCsv) rows=csv(readFileSync(privatePath(input.verifiedCsv),'utf8')).rows;
    if(rows.some(r=>!/^[1-9]\d*$/.test(String(r.page))||Number(r.page)>rawPages.length)) throw new Error('Укажите корректную PDF-страницу для каждой строки');
  } else if(ext==='.csv') rows=csv(new TextDecoder('utf8',{fatal:true}).decode(content)).rows;
  else if(ext==='.xlsx') {
    const out=await exec(process.env.FSRA_PYTHON||'python',['-c',xlsxReader,path],
      {timeout:30000,maxBuffer:24*1024*1024,windowsHide:true}).catch(()=>{throw new Error('Для XLSX нужен локальный Python и таблица без формул');});
    rows=(JSON.parse(out.stdout) as string[][][]).flatMap(tableRows);
  } else rows=htmlRows(new TextDecoder('utf8',{fatal:true}).decode(content));
  if(rows.length>150000) throw new Error('Слишком много строк официальной описи');
  if(!rows.length&&ext!=='.pdf') throw new Error('Таблица не содержит строк с нормализованными заголовками fond, inventory, title');
  const clean=rows.map(source=>{
    const columns=new Map(Object.entries(source).map(([key,value])=>[key.toLowerCase(),value]));
    const row=Object.fromEntries(fieldNames.map(k=>[k,field(columns.get(k.toLowerCase()))])) as OfficialRow;
    row.fond ||= field(input.fond); row.inventory ||= field(input.inventory);
    if(!row.fond||!row.inventory||!row.title||(!row.file&&!row.entry)) throw new Error('Ожидаются фонд, опись, название и опубликованный шифр или № строки');
    if(row.familysearch) row.familysearch=httpsLink(row.familysearch,['www.familysearch.org','familysearch.org']);
    if([row.from,row.to].some(v=>v&&!/^\d{4}$/.test(v))||(row.from&&row.to&&row.from>row.to)) throw new Error('Некорректные годы официальной строки');
    if(row.status!=='verified_official_row') row.status='needs_verification';
    return row;
  });
  const id=createHash('sha256').update(url+'\n'+fileHash).digest('hex');
  const add=db.prepare('INSERT OR IGNORE INTO official_rows VALUES(?,?,?,?,?)');
  db.exec('BEGIN IMMEDIATE');
  try {
    db.prepare('INSERT OR IGNORE INTO official_sources VALUES(?,?,?,?,?)').run(id,url,fileHash,ext,new Date().toISOString());
    let added=0;
    for(const r of clean) {
      const payload=JSON.stringify(r);
      added+=Number(add.run(createHash('sha256').update(id+payload).digest('hex'),id,'record',formatPlace(r.locality),payload).changes);
    }
    for(const [i,body] of rawPages.entries()) {
      const payload=JSON.stringify({page:i+1,text:body.slice(0,60000)});
      add.run(createHash('sha256').update(id+'page'+(i+1)).digest('hex'),id,'pdf_page','',payload);
    }
    db.exec('COMMIT');
    return {id,sha256:fileHash,rows:clean.length,added,pdfPages:rawPages.length,searchablePdfPages:rawPages.filter(p=>p.trim()).length};
  } catch(error){db.exec('ROLLBACK');throw error;}
}
export function findOfficial(db:DatabaseSync,query:{places:string[];from?:number;to?:number;event?:string}) {
  const keys=new Set(query.places.map(formatPlace).filter(Boolean));
  const rows=db.prepare("SELECT r.payload,s.url FROM official_rows r JOIN official_sources s ON s.id=r.source WHERE r.idkind='record'").all();
  return rows.flatMap(row=>{
    const r=JSON.parse(String(row.payload)) as OfficialRow;
    if(keys.size&&!keys.has(formatPlace(r.locality))) return [];
    if(query.from&&(!r.to||Number(r.to)<query.from)||query.to&&(!r.from||Number(r.from)>query.to)) return [];
    if(query.event&&r.event&&query.event!==r.event&&r.event!=='metric_general') return [];
    const source=new URL(String(row.url));
    if(r.page) source.hash='page='+r.page;
    return [{...r,archive:'ANRM',source:source.href,eventStatus:query.event&&r.event===query.event?'explicit':'section_requires_verification',
      access:r.familysearch?'requires_manual_verification':'official_inventory_only'}];
  });
}

export function findOfficialPages(db:DatabaseSync,term:string) {
  const needle=normalize(term);
  if(needle.length<3||needle.length>150) throw new Error('Введите от 3 до 150 символов для поиска по PDF');
  const rows=db.prepare("SELECT r.payload,s.url FROM official_rows r JOIN official_sources s ON s.id=r.source WHERE r.idkind='pdf_page'").iterate();
  const hits=[];
  for(const row of rows) {
    const {page,text}=JSON.parse(String(row.payload));
    const evidence=String(text).split('\n').filter(line=>normalize(line).includes(needle)).slice(0,5);
    if(!evidence.length) continue;
    const source=new URL(String(row.url));
    source.hash='page='+page;
    hits.push({page,source:source.href,evidence,status:'raw_inventory_text_requires_verification'});
    if(hits.length===50) break;
  }
  return hits;
}
