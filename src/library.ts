import { DatabaseSync } from 'node:sqlite';
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, statSync, writeFileSync, existsSync } from 'node:fs';
import { basename, extname, join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { privatePath } from './local-path.ts';
import { analyze } from './analyze.ts';
import { normalizeTranscript, ranges } from './book.ts';
import { normalize, plan } from './research.ts';
import { officialSchema, formatPlace, httpsLink } from './official.ts';
const exec=promisify(execFile);
const iso=()=>new Date().toISOString();
const hash=(value:string|Buffer)=>createHash('sha256').update(value).digest('hex');
const segments=['archive','fond','inventory','file','locality','year'] as const;
const words=(s:string)=>' '+normalize(s)+' ';
export const libraryRoot=()=>process.env.FSRA_LIBRARY_DIR||'C:/ArchiveResearch/ArchiveLibrary';
export type LibrarySource={archive?:string;fond?:string;inventory?:string;file?:string;locality?:string;year?:string|number;
  url?:string;officialUrl?:string;dgs?:string;image?:string;folios?:string;source?:string;rights:string;restrictions?:string;
  parish?:string;film?:string;collection?:string;ark?:string;downloadedAt?:string;reviewStatus?:string};
const useRights=['public_domain','authorized_local','restricted_manual'];
const clean=(s:unknown)=>typeof s==='string'||typeof s==='number'?String(s).trim().slice(0,1000):'';
function segment(s:unknown) {
  const v=clean(s).replace(/[^\p{L}\p{N}_.-]+/gu,'_').replace(/^[.]+|[.]+$/g,'').slice(0,80);
  return v&&!/^(con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i.test(v)?v:'unspecified';
}
function reference(s:any) {return [s.archive,s.fond,s.inventory,s.file].every(Boolean)?[s.archive,s.fond,s.inventory,s.file].map(clean).join('/') : '';}

export class Library {
  db:DatabaseSync; root:string;
  constructor(dir=libraryRoot()) {
    this.root=privatePath(dir); mkdirSync(this.root,{recursive:true});
    this.db=new DatabaseSync(privatePath(join(this.root,'library.sqlite')));
    this.db.exec("PRAGMA busy_timeout=8000; PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;"+
      "CREATE TABLE IF NOT EXISTS blobs(id TEXT PRIMARY KEY, relative TEXT NOT NULL, bytes INTEGER NOT NULL);"+
      "CREATE TABLE IF NOT EXISTS holdings(id TEXT PRIMARY KEY, blob TEXT NOT NULL REFERENCES blobs(id), ref TEXT NOT NULL, locality TEXT NOT NULL, metadata TEXT NOT NULL, imported TEXT NOT NULL);"+
      "CREATE INDEX IF NOT EXISTS holding_ref ON holdings(ref,locality);"+
      "CREATE TABLE IF NOT EXISTS access_log(id INTEGER PRIMARY KEY, source TEXT NOT NULL, status TEXT NOT NULL, note TEXT NOT NULL, created TEXT NOT NULL);"+
      "CREATE TABLE IF NOT EXISTS transcripts(blob TEXT NOT NULL REFERENCES blobs(id), page INTEGER NOT NULL, engine TEXT NOT NULL, payload TEXT NOT NULL, created TEXT NOT NULL, PRIMARY KEY(blob,page,engine));"+
      "CREATE TABLE IF NOT EXISTS jobs(id TEXT PRIMARY KEY, holding TEXT NOT NULL REFERENCES holdings(id), settings TEXT NOT NULL, paused INTEGER NOT NULL DEFAULT 0, created TEXT NOT NULL);"+
      "CREATE TABLE IF NOT EXISTS job_pages(job TEXT NOT NULL REFERENCES jobs(id), page INTEGER NOT NULL, priority INTEGER NOT NULL, state TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, lease TEXT, error TEXT, PRIMARY KEY(job,page));"+
      "CREATE TABLE IF NOT EXISTS verifications(id TEXT PRIMARY KEY, holding TEXT NOT NULL REFERENCES holdings(id), page INTEGER NOT NULL, engine TEXT NOT NULL, evidence TEXT NOT NULL, state TEXT NOT NULL, note TEXT NOT NULL, created TEXT NOT NULL);"+
      "CREATE TABLE IF NOT EXISTS person_cases(id TEXT PRIMARY KEY, created TEXT NOT NULL, criteria TEXT NOT NULL, result TEXT NOT NULL);");
    officialSchema(this.db);
  }
  close(){this.db.close();}
  importFile(file:string,source:LibrarySource) {
    if(!source||!useRights.includes(source.rights)||!clean(source.source)) throw new Error('Укажите источник и разрешённый режим хранения');
    const path=privatePath(file);
    if(!statSync(path).isFile()||statSync(path).size>250*1024*1024) throw new Error('Требуется файл до 250 МиБ');
    const ext=extname(path).toLowerCase();
    const data=readFileSync(path);
    const signature=data.subarray(0,8).toString('hex');
    const types:Record<string,RegExp>={'.pdf':/^255044462d/,'.png':/^89504e470d0a1a0a/,'.jpg':/^ffd8ff/,'.jpeg':/^ffd8ff/,'.tif':/^(49492a00|4d4d002a)/,'.tiff':/^(49492a00|4d4d002a)/};
    if(!types[ext]?.test(signature)) throw new Error('Формат или заголовок файла не поддержан');
    const metadata:Record<string,string>={};
    for(const key of [...segments,'dgs','image','folios','source','rights','restrictions','parish','film','collection','ark','downloadedAt','reviewStatus'] as const) metadata[key]=clean(source[key]);
    if(source.url) metadata.url=httpsLink(source.url);
    if(source.officialUrl) metadata.officialUrl=httpsLink(source.officialUrl);
    if(metadata.year&&!/^\d{4}$/.test(metadata.year)) throw new Error('Для папки укажите один известный год или оставьте поле пустым');
    const blob=hash(data);
    const ref=reference(metadata);
    const holding=hash(JSON.stringify([blob,metadata]));
    const relative=join('documents',...segments.map(k=>segment(metadata[k])),blob+ext);
    this.db.exec('BEGIN IMMEDIATE');
    try{
      const existing=this.db.prepare('SELECT relative FROM blobs WHERE id=?').get(blob);
      if(!existing){
        const target=privatePath(join(this.root,relative));
        mkdirSync(join(target,'..'),{recursive:true});
        if(!existsSync(target)) writeFileSync(target,data,{flag:'wx',mode:0o600});
        else if(hash(readFileSync(target))!==blob) throw new Error('Файл библиотеки не прошёл проверку SHA-256');
        this.db.prepare('INSERT INTO blobs VALUES(?,?,?)').run(blob,relative,data.length);
      } else if(!existsSync(privatePath(join(this.root,String(existing.relative))))) throw new Error('Копия уже зарегистрирована, но файл библиотеки отсутствует');
      this.db.prepare('INSERT OR IGNORE INTO holdings VALUES(?,?,?,?,?,?)')
        .run(holding,blob,ref,formatPlace(metadata.locality),JSON.stringify({...metadata,originalName:basename(path)}),iso());
      this.db.exec('COMMIT');
      return {id:holding,sha256:blob,duplicateBytes:!!existing,ref};
    } catch(error){this.db.exec('ROLLBACK');throw error;}
  }
  holding(id:string){
    const row=this.db.prepare('SELECT h.*,b.relative FROM holdings h JOIN blobs b ON b.id=h.blob WHERE h.id=?').get(id);
    if(!row) throw new Error('Копия не найдена');
    return {...row,id:String(row.id),blob:String(row.blob),metadata:JSON.parse(String(row.metadata)),path:privatePath(join(this.root,String(row.relative)))};
  }
  search(filters:{localities?:string[];refs?:string[];dgs?:string;sha256?:string;from?:number;to?:number}={}){
    const places=new Set((filters.localities??[]).map(formatPlace));
    const refs=new Set(filters.refs??[]);
    return this.db.prepare('SELECT id,blob,ref,locality,metadata,imported FROM holdings ORDER BY imported DESC').all().flatMap(row=>{
      const m=JSON.parse(String(row.metadata));
      if(places.size&&!places.has(String(row.locality))||refs.size&&!refs.has(String(row.ref))||
        filters.dgs&&filters.dgs!==m.dgs||filters.sha256&&filters.sha256!==row.blob||
        filters.from&&m.year&&Number(m.year)<filters.from||filters.to&&m.year&&Number(m.year)>filters.to) return [];
      return [{id:String(row.id),sha256:String(row.blob),ref:String(row.ref),metadata:m,imported:String(row.imported)}];
    }).slice(0,250);
  }
  access(source:string,status:string,note:string){
    if(!['viewer_open','download_allowed','download_denied','view_denied','signin_required','unverified'].includes(status)||!clean(note)) throw new Error('Укажите наблюдавшийся статус и примечание');
    const result=this.db.prepare('INSERT INTO access_log(source,status,note,created) VALUES(?,?,?,?)')
      .run(httpsLink(source,['www.familysearch.org','familysearch.org']),status,clean(note),iso());
    return {id:Number(result.lastInsertRowid),status};
  }
  coverage(id:string){
    const h=this.holding(id);
    const pages=this.db.prepare('SELECT page,engine,created FROM transcripts WHERE blob=? ORDER BY page').all(h.blob);
    const jobs=this.db.prepare('SELECT id,settings,paused,created FROM jobs WHERE holding=? ORDER BY created DESC').all(id).map(row=>this.progress(String(row.id)));
    return {id,sha256:h.blob,metadata:h.metadata,pages,jobs};
  }
  addTranscript(id:string,page:number,engine:string,text:string,analysis?:{facts:unknown[];status:string}){
    if(!Number.isInteger(page)||page<1||page>100000||!engine.trim()||engine.length>150||text.length>150000) throw new Error('Проверьте страницу, движок и текст');
    const h=this.holding(id);
    if(h.metadata.rights==='restricted_manual') throw new Error('Для копии разрешён только ручной просмотр');
    return Number(this.db.prepare('INSERT OR IGNORE INTO transcripts VALUES(?,?,?,?,?)')
      .run(h.blob,page,engine,JSON.stringify({text,normalized:normalizeTranscript(text),...analysis}),iso()).changes);
  }
  async queue(id:string,options:{from?:number;to?:number;pages?:number[];priorityPages?:number[];year?:number;mode?:'ocr'|'vision';language?:string;model?:string;force?:boolean}){
    const holding=this.holding(id);
    if(holding.metadata.rights==='restricted_manual') throw new Error('Для копии разрешён только ручной просмотр');
    const mode=options.mode??'ocr';
    if(!['ocr','vision'].includes(mode)) throw new Error('Неизвестный движок');
    let total=1;
    if(extname(holding.path)==='.pdf'){
      const {stdout}=await exec(process.env.FSRA_PDFINFO||'pdfinfo',[holding.path],{windowsHide:true,timeout:20000})
        .catch(()=>{throw new Error('Для очереди PDF нужен локальный pdfinfo');});
      total=Number(/^Pages:\s+(\d+)\s*$/m.exec(stdout)?.[1]);
    }
    const from=options.from??1,to=options.to??total;
    if(!Number.isSafeInteger(total)||total<1||total>100000||!Number.isInteger(from)||!Number.isInteger(to)||from<1||to>total||to<from)
      throw new Error('Некорректный диапазон страниц');
    const pages=options.pages??Array.from({length:to-from+1},(_,i)=>i+from);
    if(!Array.isArray(pages)||!pages.length||pages.length>10000||pages.some(p=>!Number.isInteger(p)||p<1||p>total))
      throw new Error('Некорректный список страниц');
    const year=options.year;
    if(year!==undefined&&(!Number.isInteger(year)||year<1400||year>2100)) throw new Error('Некорректный год приоритета');
    const settings={mode,language:options.language??'rus',model:options.model,force:!!options.force,total};
    const idJob=randomUUID();
    const priority=new Set(options.priorityPages??[]);
    if(year) for(const r of this.db.prepare('SELECT page,payload FROM transcripts WHERE blob=?').all(holding.blob)){
      if(new RegExp('\\b'+year+'\\b').test(String(JSON.parse(String(r.payload)).text))) priority.add(Number(r.page));
    }
    this.db.exec('BEGIN IMMEDIATE');
    try{
      this.db.prepare('INSERT INTO jobs(id,holding,settings,created) VALUES(?,?,?,?)').run(idJob,id,JSON.stringify(settings),iso());
      const insert=this.db.prepare("INSERT INTO job_pages(job,page,priority,state) VALUES(?,?,?,'pending')");
      for(const page of new Set(pages)) insert.run(idJob,page,priority.has(page)?1:0);
      this.db.exec('COMMIT');
    }catch(error){this.db.exec('ROLLBACK');throw error;}
    return this.progress(idJob);
  }
  progress(job:string){
    const r=this.db.prepare('SELECT * FROM jobs WHERE id=?').get(job);
    if(!r) throw new Error('Очередь не найдена');
    const settings=JSON.parse(String(r.settings));
    const pages=this.db.prepare('SELECT page,state,attempts,error FROM job_pages WHERE job=? ORDER BY page').all(job);
    const done=new Set(pages.filter(p=>p.state==='done').map(p=>Number(p.page)));
    return {id:job,holding:String(r.holding),paused:!!r.paused,settings,queued:pages.length,
      completed:done.size,remaining:pages.filter(p=>p.state==='pending').length,
      running:pages.filter(p=>p.state==='running').length,failed:pages.filter(p=>p.state==='failed'),
      processedRanges:ranges(done,settings.total,true),unprocessedRanges:ranges(done,settings.total,false)};
  }
  async work(job:string,action='continue',limit=1) {
    if(!['continue','pause','retry'].includes(action)||!Number.isInteger(limit)||limit<1||limit>10) throw new Error('Укажите действие и лимит от 1 до 10');
    const initial=this.progress(job); const h=this.holding(initial.holding);
    this.db.prepare('UPDATE jobs SET paused=? WHERE id=?').run(action==='pause'?1:0,job);
    if(action==='pause') return this.progress(job);
    if(action==='retry') this.db.prepare("UPDATE job_pages SET state='pending',error=NULL WHERE job=? AND state='failed'").run(job);
    this.db.prepare("UPDATE job_pages SET state='pending',lease=NULL WHERE job=? AND state='running' AND lease<?")
      .run(job,new Date(Date.now()-20*60*1000).toISOString());
    const cfg=initial.settings;
    const engine=cfg.mode==='ocr'?(process.env.FSRA_TESSERACT_MODULE?'Tesseract-WASM/':'Tesseract/')+cfg.language:'Ollama/'+cfg.model+'/text';
    const claim=this.db.prepare("UPDATE job_pages SET state='running',lease=?,attempts=attempts+1 WHERE (job,page)=(SELECT p.job,p.page FROM job_pages p JOIN jobs j ON j.id=p.job WHERE p.job=? AND p.state='pending' AND j.paused=0 ORDER BY p.priority DESC,p.page LIMIT 1) RETURNING page");
    const finish=this.db.prepare('UPDATE job_pages SET state=?,error=?,lease=NULL WHERE job=? AND page=? AND lease=?');
    for(let i=0;i<limit;i++){
      const lease=iso();
      const claimed=claim.get(lease,job); if(!claimed) break;
      const page=Number(claimed.page);
      try{
        if(cfg.force||!this.db.prepare('SELECT 1 FROM transcripts WHERE blob=? AND page=? AND engine=?').get(h.blob,page,engine)){
          const result=await analyze(h.path,cfg.mode,{from:page,to:page,language:cfg.language,model:cfg.model,textOnly:true});
          const output=result.pages[0].text;
          const engineId=cfg.force?engine+'/retry/'+lease:engine;
          this.addTranscript(h.id,page,engineId,output,{facts:result.pages[0].facts,status:result.pages[0].status});
        }
        finish.run('done',null,job,page,lease);
      }catch(error){finish.run('failed',clean((error as Error).message),job,page,lease);}
    }
    return this.progress(job);
  }
  candidates(query:any){
    const p=plan(query);
    const names=[['имя',p.given],['фамилия',p.surname],['отчество',[p.input.patronymic]],
      ['отец',[p.input.father]],['мать',[p.input.mother]]].map(([label,parts])=>({label:String(label),values:(parts as string[]).filter(Boolean).map(words)}));
    if(!p.given.length&&!p.surname.length) return [];
    const holdings=this.search({localities:p.place,from:p.input.from,to:p.input.to});
    const result=[];
    for(const holding of holdings){
      if(holding.metadata.rights==='restricted_manual') continue;
      for(const row of this.db.prepare('SELECT page,engine,payload FROM transcripts WHERE blob=?').all(holding.sha256)){
        const lines=String(JSON.parse(String(row.payload)).text).split(/\r?\n/);
        for(const line of lines){
          const normalized=words(line);
          const matched=names.filter(f=>f.values.some(v=>normalized.includes(v))).map(f=>f.label);
          if(!matched.includes('имя')&&!matched.includes('фамилия')) continue;
          const evidence=line.trim().slice(0,400); const page=Number(row.page);const engine=String(row.engine);
          const id=hash(JSON.stringify([holding.id,page,engine,evidence]));
          const review=this.db.prepare('SELECT state FROM verifications WHERE id=?').get(id);
          result.push({id,holding:holding.id,ref:holding.ref,page,engine,evidence,matched,
            score:matched.length+(matched.includes('фамилия')?2:0), status:review?.state??'needs_manual_verification',source:holding.metadata.url??null});
        }
      }
    }
    return result.sort((a,b)=>b.score-a.score||a.page-b.page).slice(0,100);
  }
  verify(args:{holding:string;page:number;engine:string;evidence:string;status:'confirmed'|'rejected'|'uncertain';note:string}){
    if(!['confirmed','rejected','uncertain'].includes(args.status)||!clean(args.note)||!args.evidence?.trim()) throw new Error('Укажите мотивированное решение и фрагмент');
    const h=this.holding(args.holding);
    const row=this.db.prepare('SELECT payload FROM transcripts WHERE blob=? AND page=? AND engine=?').get(h.blob,args.page,args.engine);
    if(!row||!String(JSON.parse(String(row.payload)).text).includes(args.evidence)) throw new Error('Фрагмент отсутствует на выбранной странице');
    const id=hash(JSON.stringify([h.id,args.page,args.engine,args.evidence]));
    this.db.prepare('INSERT INTO verifications VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET state=excluded.state,note=excluded.note,created=excluded.created')
      .run(id,h.id,args.page,args.engine,args.evidence,args.status,clean(args.note),iso());
    return {id,status:args.status};
  }
  backup(out:string) {
    const file=privatePath(out);
    if(existsSync(file)) throw new Error('Укажите новый файл резервной копии');
    this.db.prepare('VACUUM INTO ?').run(file);
    return {file,sha256:hash(readFileSync(file))};
  }
}
