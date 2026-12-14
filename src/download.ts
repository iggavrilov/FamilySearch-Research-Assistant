import { readFileSync, mkdirSync, existsSync, rmSync, statSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { browserProfile } from './browser.ts';
import { Library, type LibrarySource } from './library.ts';
import { privatePath } from './local-path.ts';
import { httpsLink } from './official.ts';
import { authenticationSettings,isFamilySearchLogin } from './auth.ts';

const hosts=['www.familysearch.org','familysearch.org'];
const ark=/^\/ark:\/61903\/3:1:([A-Z0-9-]+)$/i;
type Book={url:string;title:string;dgs:string;total?:number;frames?:number[];from?:number;to?:number;whole?:boolean;source:LibrarySource};
type Settings={ocr?:boolean;model?:string};
type Scope={url:string;title:string;dgs:string;from:number;to:number;whole?:boolean;total?:number;source?:LibrarySource};
type Permission={method:'viewer_download';reference:string;expires?:string;maxAttempts:number;intervalMs:number;autoLogin?:boolean;books:Scope[]};

function viewerUrl(value:string) {
  const url=new URL(httpsLink(value,hosts));
  if(!ark.test(url.pathname)||!/^\d+$/.test(url.searchParams.get('groupId')??'')) throw new Error('Нужна ссылка ARK на снимок с groupId');
  return url;
}
function permission():Permission {
  if(!process.env.FSRA_DOWNLOAD_PERMISSION) throw new Error('Укажите локальный FSRA_DOWNLOAD_PERMISSION с пределами разрешения FamilySearch');
  const file=privatePath(process.env.FSRA_DOWNLOAD_PERMISSION);
  if(statSync(file).size>64000) throw new Error('Слишком большой файл конфигурации разрешения');
  const p=JSON.parse(readFileSync(file,'utf8')) as Permission;
  if(p.method!=='viewer_download'||typeof p.reference!=='string'||!p.reference.trim()||
      !Number.isSafeInteger(p.maxAttempts)||p.maxAttempts<1||!Number.isSafeInteger(p.intervalMs)||p.intervalMs<0||
      !Array.isArray(p.books)||!p.books.length||
      (p.expires&&!(Date.parse(p.expires)>Date.now()))) throw new Error('Проверьте метод, срок и лимиты разрешения');
  return p;
}
function allow(p:Permission,b:Book,frames:number[]=[]){
  const key=viewerUrl(b.url);
  const rule=p.books.find(s=>{const u=viewerUrl(s.url);return u.pathname===key.pathname&&
    u.searchParams.get('groupId')===key.searchParams.get('groupId')&&s.title===b.title&&s.dgs===b.dgs;});
  if(!rule||!Number.isSafeInteger(rule.from)||!Number.isSafeInteger(rule.to)||rule.from<1||rule.to<rule.from||
    b.whole&&!rule.whole||frames.some(n=>n<rule.from||n>rule.to)) throw new Error('Книга или кадры за пределами локальной конфигурации разрешения');
}
export function bookFrames(b:Book){
  if(!Number.isSafeInteger(b.total)||b.total!<1||b.total!>100000) throw new Error('Укажите подтверждённое число кадров');
  if(b.whole&&(b.frames||b.from!==undefined||b.to!==undefined)) throw new Error('Для полной книги не указывайте отдельные кадры');
  const from=b.whole?1:b.from, to=b.whole?b.total:b.to;
  if(!b.frames&&(!Number.isSafeInteger(from)||!Number.isSafeInteger(to)||from!<1||to!>b.total!||from!>to!))
    throw new Error('Некорректный диапазон кадров');
  const numbers=b.frames??Array.from({length:to!-from!+1},(_,i)=>i+from!);
  if(!Array.isArray(numbers)||!numbers.length||numbers.some(n=>!Number.isSafeInteger(n)||n<1||n>b.total!))
    throw new Error('Некорректный список кадров');
  return [...new Set(numbers)].sort((a,b)=>a-b);
}

class Stop extends Error {}
class SecurityStop extends Stop {}
class BrowserClosed extends Stop {}
class LoginRequired extends Stop {}
class IdentityChallenge extends Stop {}
class Viewer {
  context:any;
  page:any;
  blocking='';
  readonly browser=browserProfile();
  async start(){
    if(!this.context){
      const name='playwright';
      const {chromium}=await import(name);
      const {profile,channel,label}=this.browser;
      mkdirSync(profile,{recursive:true,mode:0o700});
      try{
        this.context=await chromium.launchPersistentContext(profile,{channel,headless:authenticationSettings().headless,chromiumSandbox:true,acceptDownloads:true});
      }catch(error){
        if(/existing browser session|profile is already in use|ProcessSingleton/i.test(String(error)))
          throw new Stop('Профиль '+label+' занят. Закройте только окна этого профиля перед передачей его Playwright');
        throw error;
      }
      this.context.on('close',()=>{this.context=undefined;this.page=undefined;});
    }
    if(this.page&&!this.page.isClosed()) return;
    this.page=this.context.pages().find((page:any)=>page.url()==='about:blank')??await this.context.newPage();
    this.page.on('response',(r:any)=>{
      if(![...hosts,'ident.familysearch.org'].includes(new URL(r.url()).hostname)) return;
      if(r.status()===429||([403,503].includes(r.status())&&r.request().isNavigationRequest())) this.blocking='HTTP '+r.status();
    });
  }
  async guard(){
    const page=this.page;
    if(!page||page.isClosed()){
      if(this.blocking) throw new SecurityStop(this.blocking);
      throw new BrowserClosed(this.browser.label+' закрыт. Очередь сохранена');
    }
    const heading=await page.getByText(/^(?:access denied|error\s*15|доступ запрещён)$/i).first().isVisible();
    if(heading||this.blocking){
      const body=heading?await page.locator('body').innerText({timeout:2000}).catch(()=>''):'';
      const incident=/\bIncident\s+ID\s*:?\s*([a-z0-9-]{6,120})/i.exec(body)?.[1];
      const reason=heading?'FamilySearch Access Denied'+(/\bError\s*15\b/i.test(body)?' / Error 15':''):'FamilySearch';
      throw new SecurityStop([reason,this.blocking,incident?'Incident ID '+incident:'',this.browser.label].filter(Boolean).join(' · '));
    }
    const u=new URL(this.page.url());
    if(await page.locator('iframe[src*="recaptcha"]:visible,iframe[src*="hcaptcha"]:visible').count()) throw new SecurityStop('FamilySearch CAPTCHA');
    if([...hosts,'ident.familysearch.org'].includes(u.hostname)&&
      (await page.locator('input[autocomplete="one-time-code"]:visible').count()||
      await page.getByText(/^(?:verify your identity|two.step verification|enter (?:the|your) verification code|подтвердите личность|двухэтапная проверка|введите код подтверждения)$/i).first().isVisible()))
      throw new IdentityChallenge('FamilySearch запросил дополнительное подтверждение личности. Завершите его в браузере');
    if(/(^|\/)(login|signin|sign-in|oauth)(\/|$)/i.test(u.pathname)||
      u.hostname==='ident.familysearch.org'||
      (await this.page.locator('input[type=password]:visible').count())) throw new LoginRequired('Требуется вход в открытом '+this.browser.label);
    if(!hosts.includes(u.hostname)) throw new Stop('Просмотрщик перенаправил за пределы FamilySearch. Проверьте вход в открытом '+this.browser.label);
    if(await this.page.getByText(/due to contract restrictions|too many requests|download limit|image unavailable|image restricted|ограничени[яй] договора|лимит скачиван|снимок недоступен|captcha/i).first().isVisible())
      throw new SecurityStop('FamilySearch сообщил об ограничении доступа или скачивания');
  }
  async login(beforeAttempt:()=>void,formSubmitted:()=>void){
    const config=authenticationSettings(), page=this.page;
    if(!config.enabled||!config.username||!config.password) throw new LoginRequired('Для входа заполните локальный .env или войдите в браузере');
    if(process.env.PWDEBUG||process.env.DEBUG) throw new Stop('Перед автовходом отключите отладку Playwright');
    if(!page||!isFamilySearchLogin(page.url())) throw new Stop('Адрес формы входа FamilySearch не подтверждён');
    const form=page.locator('form:visible').filter({has:page.locator('input[type=password]:visible')});
    const username=form.locator('input#userName:visible,input[autocomplete="username"]:visible,input[name="username"]:visible');
    const password=form.locator('input[type=password]:visible');
    const submit=form.locator('button[type=submit]:visible,input[type=submit]:visible');
    const origin=new URL(page.url()).origin;
    try{
      if(await form.count()!==1||await username.count()!==1||await password.count()!==1||await submit.count()!==1||
        !await form.evaluate((element:HTMLFormElement,expectedOrigin:string)=>{
          const action=new URL(element.action);
          return element.method.toLowerCase()==='post'&&action.origin===expectedOrigin&&!action.username&&!action.password;
        },origin)||
        !await submit.evaluate((element:HTMLButtonElement,expectedOrigin:string)=>{
          if(element.hasAttribute('formmethod')&&element.formMethod.toLowerCase()!=='post') return false;
          return !element.hasAttribute('formaction')||new URL(element.formAction).origin===expectedOrigin;
        },origin)||
        !isFamilySearchLogin(page.url())) throw new Stop('Штатная форма входа FamilySearch не распознана');
      beforeAttempt();
      await username.fill(config.username,{timeout:5000});
      if(!isFamilySearchLogin(page.url())||new URL(page.url()).origin!==origin) throw new Error();
      await password.fill(config.password,{timeout:5000});
      if(!isFamilySearchLogin(page.url())||new URL(page.url()).origin!==origin) throw new Error();
      await submit.click({timeout:6000});
      formSubmitted();
    }catch(error){
      if(error instanceof Stop) throw error;
      // Playwright errors can include the arguments of a failed locator call.
      throw new Stop('Не удалось безопасно завершить отправку формы. Проверьте окно браузера');
    }
    let last:unknown;
    for(let i=0;i<30;i++){
      await delay(400);
      try{await this.guard();return;}
      catch(error){
        if(!(error instanceof LoginRequired)) throw error;
        last=error;
      }
      if(await form.getByText(/incorrect password|invalid username|invalid password|неверн(?:ый|ое)|неправильн(?:ый|ое)/i).first().isVisible())
        throw new Stop('FamilySearch отклонил данные входа. Автоповтор остановлен');
    }
    if(last) throw new Stop('Вход не подтверждён. Автоповтор остановлен');
  }
  async info(book:Book){
    await this.guard();
    const u=viewerUrl(this.page.url());
    if(u.searchParams.get('groupId')!==viewerUrl(book.url).searchParams.get('groupId')) throw new Stop('Не совпала коллекция');
    const caption=this.page.getByText(book.title,{exact:false});
    if(!(await caption.first().isVisible())) throw new Stop('Не подтверждён заголовок книги');
    const inputs=this.page.locator('input:visible');
    const candidates=await inputs.evaluateAll((els:HTMLInputElement[])=>els.flatMap((el,i)=>{
      if(!/^\d+$/.test(el.value)) return [];
      let scope=el.parentElement;
      for(let level=0;scope&&level<5;level++,scope=scope.parentElement){
        const text=scope.innerText??'';
        if(text.length>450) break;
        const total=/(?:\bof|из)\s+([\d,.\u00a0]+)/i.exec(text);
        const hint=[text,el.ariaLabel,el.name,el.id,el.title,...Array.from(el.labels??[],label=>label.innerText)].join(' ');
        if(total&&/(?:image|снимок|кадр)/i.test(hint)) return [{i,total:Number(total[1].replace(/\D/g,''))}];
      }
      return [];
    }));
    const total=candidates[0]?.total;
    if(candidates.length!==1||!Number.isSafeInteger(total)||total<1) throw new Stop('Не удалось однозначно прочитать счётчик кадров');
    const input=inputs.nth(candidates[0].i);
    const current=Number(await input.inputValue());
    if(Number(u.searchParams.get('i')??'0')!==current-1||current<1||current>total) throw new Stop('Номер кадра не совпал с адресом просмотрщика');
    return {current,total,input,url:u.href,ark:u.pathname.split('/').at(-1)!};
  }
  async open(book:Book){
    await this.start();
    const loaded=new URL(this.page.url());
    if(ark.test(loaded.pathname)&&loaded.searchParams.get('groupId')===viewerUrl(book.url).searchParams.get('groupId')&&
      await this.page.getByText(book.title,{exact:false}).first().isVisible()) return this.info(book);
    this.blocking='';
    try {await this.page.goto(viewerUrl(book.url).href,{waitUntil:'domcontentloaded',timeout:30000});}
    catch(error){await this.guard();throw error;}
    await this.guard();
    await this.page.getByText(book.title,{exact:false}).first().waitFor({state:'visible',timeout:20000}).catch(async()=>{await this.guard();throw new Stop('Просмотрщик книги не готов или требует входа');});
    return this.info(book);
  }
  async move(book:Book,frame:number){
    const before=await this.info(book);
    if(before.current===frame) return before;
    if(frame>before.total) throw new Stop('Кадр за пределами книги');
    await before.input.fill(String(frame));
    await before.input.press('Enter');
    await this.page.waitForURL((u:URL)=>u.pathname!==new URL(before.url).pathname&&Number(u.searchParams.get('i'))===frame-1,{timeout:15000})
      .catch(async()=>{await this.guard();throw new Stop('Просмотрщик не подтвердил переход по ARK');});
    const after=await this.info(book);
    if(after.current!==frame||after.total!==before.total) throw new Stop('Просмотрщик изменил книгу или номер кадра');
    return after;
  }
  async download(file:string, beforeClick:()=>void, expectedArk:string){
    await this.guard();
    const button=this.page.getByRole('button',{name:/^(download(?: image)?|скачать(?: (?:снимок|изображение))?|загрузить)$/i});
    if(await button.count()!==1||!(await button.isEnabled())||!(await button.isVisible())) throw new Stop('Штатная кнопка Download недоступна или не опознана');
    beforeClick();
    const [download]=await Promise.all([this.page.waitForEvent('download',{timeout:30000}),button.click({timeout:15000})]);
    await this.guard();
    if(download.suggestedFilename().toUpperCase().replace(/\.(JPE?G|PNG)$/,'')!==expectedArk.toUpperCase())
      throw new Stop('Имя полученного файла не совпало с ARK кадра');
    await download.saveAs(file);
    if(await download.failure()) throw new Stop(this.browser.label+' не подтвердил завершение скачивания');
  }
}

export class Downloads {
  viewer=new Viewer();
  lib:Library;
  constructor(lib:Library){
    this.lib=lib;
    lib.db.exec(`
      CREATE TABLE IF NOT EXISTS download_jobs(id TEXT PRIMARY KEY, settings TEXT NOT NULL, paused INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE IF NOT EXISTS download_frames(job TEXT REFERENCES download_jobs, book INTEGER, frame INTEGER, state TEXT NOT NULL DEFAULT 'pending',
        holding TEXT, url TEXT, detail TEXT, PRIMARY KEY(job,book,frame));
      CREATE TABLE IF NOT EXISTS download_log(id INTEGER PRIMARY KEY, job TEXT, book INTEGER, frame INTEGER, state TEXT, ts INTEGER, detail TEXT);
      CREATE TABLE IF NOT EXISTS download_lock(id INTEGER PRIMARY KEY CHECK(id=1), pid INTEGER);
      CREATE TABLE IF NOT EXISTS download_security(id INTEGER PRIMARY KEY CHECK(id=1), reason TEXT NOT NULL, ts INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS download_auth_attempt(id INTEGER PRIMARY KEY CHECK(id=1), ts INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS download_auth_events(id INTEGER PRIMARY KEY, phase TEXT NOT NULL, ts INTEGER NOT NULL);
    `);
  }
  async open(book:Book){
    allow(permission(),book);
    this.checkSecurity();
    try{
      const result=this.publicInfo(await this.openViewer(book));
      if(!authenticationSettings().keepOpen) await this.viewer.context?.close();
      return result;
    }
    catch(error){
      if(error instanceof SecurityStop) this.block(error.message);
      throw error;
    }
  }
  async openViewer(book:Book){
    let result;
    const event=this.lib.db.prepare('INSERT INTO download_auth_events(phase,ts) VALUES(?,?)');
    try {result=await this.viewer.open(book);}
    catch(error){
      if(!(error instanceof LoginRequired)||!authenticationSettings().enabled||permission().autoLogin!==true) throw error;
      await this.viewer.login(()=>{
        if(!this.lib.db.prepare('INSERT OR IGNORE INTO download_auth_attempt VALUES(1,?)').run(Date.now()).changes)
          throw new Stop('Предыдущая попытка входа не подтверждена. Войдите вручную или явно подтвердите исправление данных');
        event.run('form_attempt_started',Date.now());
      },()=>{event.run('form_submitted',Date.now());});
      result=await this.viewer.open(book);
      event.run('viewer_verified_after_login',Date.now());
    }
    this.lib.db.exec('DELETE FROM download_auth_attempt');
    return result;
  }
  browserStatus(){
    return {browser:this.viewer.browser.label,running:!!this.viewer.context,
      onViewer:!!this.viewer.page&&!this.viewer.page.isClosed()&&ark.test(new URL(this.viewer.page.url()).pathname),
      awaitingReview:!!this.lib.db.prepare('SELECT id FROM download_auth_attempt WHERE id=1').get()};
  }
  async authStatus(){
    const current=this.browserStatus();
    if(!current.running) return {...current,authentication:'browser_closed'};
    try{await this.viewer.guard();return {...current,authentication:current.onViewer?'viewer_accessible':'unverified'};}
    catch(error){
      if(error instanceof SecurityStop) this.block(error.message);
      return {...current,authentication:error instanceof SecurityStop?'blocked':error instanceof IdentityChallenge?'challenge':error instanceof LoginRequired?'sign_in_required':'unverified'};
    }
  }
  async startBrowser(){
    this.checkSecurity();
    await this.viewer.start();
    return this.browserStatus();
  }
  async login(job:string,credentialsCorrected=false){
    this.checkSecurity();
    const row=this.lib.db.prepare('SELECT settings FROM download_jobs WHERE id=?').get(job);
    if(!row) throw new Error('Очередь скачивания не найдена');
    const book=(JSON.parse(String(row.settings)) as {books:Book[]}).books[0];
    allow(permission(),book);
    if(credentialsCorrected) this.lib.db.exec('DELETE FROM download_auth_attempt');
    return this.open(book);
  }
  publicInfo(value:Awaited<ReturnType<Viewer['info']>>){
    const {input,...info}=value;
    return {...info,session:'viewer_accessible'};
  }
  create(books:Book[],settings:Settings={}){
    const p=permission();
    if(!books.length||books.length>100) throw new Error('Укажите от 1 до 100 книг');
    const frames=books.map(b=>{
      if(!b.source?.archive||!b.source.fond||!b.source.inventory||!b.source.file||!b.source.locality||!b.source.source)
        throw new Error('Укажите архив, фонд, опись, дело, населённый пункт и название источника');
      const f=bookFrames(b);allow(p,b,f);return f;
    });
    const id=randomUUID(), db=this.lib.db;
    db.exec('BEGIN IMMEDIATE');
    try{
      db.prepare('INSERT INTO download_jobs(id,settings) VALUES(?,?)').run(id,JSON.stringify({books,ocr:settings.ocr,model:settings.model??'qwen2.5vl:3b'}));
      const add=db.prepare('INSERT INTO download_frames(job,book,frame) VALUES(?,?,?)');
      frames.forEach((list,i)=>list.forEach(n=>add.run(id,i,n)));
      db.exec('COMMIT');
    }catch(error){db.exec('ROLLBACK');throw error;}
    return this.status(id);
  }
  status(id:string){
    const db=this.lib.db;
    const job=db.prepare('SELECT paused FROM download_jobs WHERE id=?').get(id);
    if(!job) throw new Error('Очередь скачивания не найдена');
    const frames=db.prepare('SELECT book,frame,state,holding,url,detail FROM download_frames WHERE job=? ORDER BY book,frame LIMIT 100').all(id);
    const security=db.prepare('SELECT reason,ts FROM download_security WHERE id=1').get();
    return {id,paused:!!job.paused,counts:Object.fromEntries(db.prepare('SELECT state,count(*) AS total FROM download_frames WHERE job=? GROUP BY state').all(id).map(r=>[r.state,r.total])),frames,security:security??null};
  }
  pause(id:string){this.lib.db.prepare('UPDATE download_jobs SET paused=1 WHERE id=?').run(id);return this.status(id);}
  block(reason:string){
    this.lib.db.prepare('INSERT OR REPLACE INTO download_security VALUES(1,?,?)').run(reason,Date.now());
    this.lib.db.exec('UPDATE download_jobs SET paused=1');
  }
  checkSecurity(){
    const stop=this.lib.db.prepare('SELECT reason FROM download_security WHERE id=1').get();
    if(stop) throw new SecurityStop(String(stop.reason)+' · очередь остановлена до восстановления доступа FamilySearch');
  }
  clearSecurity(){this.lib.db.exec('DELETE FROM download_security');}
  researchBooks(candidates:{ref:string;image:number|null;links:string[];dgs:string[]}[]){
    const p=permission();
    const books:Book[]=[];
    for(const scope of p.books){
      const source=scope.source;
      if(!source||!scope.total) continue;
      const ref=`${source.fond}-${source.inventory}/${source.file}`;
      const authorized=viewerUrl(scope.url);
      const frames=candidates.flatMap(candidate=>{
        if(candidate.ref!==ref||!candidate.image||!candidate.dgs.includes(scope.dgs)||
          candidate.image<scope.from||candidate.image>scope.to) return [];
        // Use only a locator with the exact ARK and number mapped to the configured viewer.
        const exact=candidate.links.some(link=>{
          try{
            const u=viewerUrl(link);
            return authorized.pathname===u.pathname&&authorized.searchParams.get('groupId')===u.searchParams.get('groupId')&&
              Number(u.searchParams.get('i')??'0')+1===candidate.image;
          }catch{return false;}
        });
        return exact?[candidate.image]:[];
      });
      if(frames.length) books.push({...scope,source,frames:[...new Set(frames)],whole:false});
    }
    return books;
  }
  local(book:Book,frame:number){
    const ref=[book.source.archive,book.source.fond,book.source.inventory,book.source.file].join('/');
    const group=viewerUrl(book.url).searchParams.get('groupId');
    const rows=this.lib.db.prepare("SELECT id,metadata FROM holdings WHERE ref=? AND json_extract(metadata,'$.dgs')=? AND CAST(json_extract(metadata,'$.image') AS INTEGER)=?").all(ref,book.dgs,frame);
    for(const row of rows){
      const metadata=JSON.parse(String(row.metadata));
      try{if(viewerUrl(metadata.url).searchParams.get('groupId')!==group) continue;}
      catch{continue;}
      const id=String(row.id);
      if(!existsSync(this.lib.holding(id).path)) throw new Stop('Кадр зарегистрирован, но локальная копия отсутствует');
      return {id,metadata};
    }
  }
  async run(id:string,limit=1){
    if(!Number.isSafeInteger(limit)||limit<1||limit>20) throw new Error('Лимит запуска от 1 до 20 кадров');
    const db=this.lib.db;
    const row=db.prepare('SELECT settings FROM download_jobs WHERE id=?').get(id);
    if(!row) throw new Error('Очередь скачивания не найдена');
    const settings=JSON.parse(String(row.settings)) as {books:Book[]}&Settings;
    const p=permission();
    this.checkSecurity();
    settings.books.forEach(b=>allow(p,b,bookFrames(b)));
    const lock=db.prepare('INSERT OR IGNORE INTO download_lock VALUES(1,?)');
    if(!lock.run(process.pid).changes){
      const owner=Number(db.prepare('SELECT pid FROM download_lock WHERE id=1').get()?.pid);
      try{process.kill(owner,0);throw new Stop('Другая загрузка ещё выполняется');}
      catch(error){if((error as NodeJS.ErrnoException).code!=='ESRCH')throw error;}
      db.prepare('DELETE FROM download_lock WHERE id=1 AND pid=?').run(owner);
      if(!lock.run(process.pid).changes) throw new Stop('Другая загрузка уже началась');
    }
    const log=db.prepare('INSERT INTO download_log(job,book,frame,state,ts,detail) VALUES(?,?,?,?,?,?)');
    const update=db.prepare('UPDATE download_frames SET state=?,holding=?,url=?,detail=? WHERE job=? AND book=? AND frame=?');
    try{
      db.prepare('UPDATE download_jobs SET paused=0 WHERE id=?').run(id);
      let opened=-1;
      for(let step=0;step<limit;step++){
        if(db.prepare('SELECT paused FROM download_jobs WHERE id=?').get(id)?.paused) break;
        const item=db.prepare("SELECT book,frame,state,url FROM download_frames WHERE job=? AND state IN ('pending','clicking') ORDER BY book,frame LIMIT 1").get(id);
        if(!item) break;
        const i=Number(item.book), n=Number(item.frame), b=settings.books[i];
        let path='', url=String(item.url??''), clicked=item.state==='clicking';
        try{
          const existing=this.local(b,n);
          if(existing){update.run('exists',existing.id,existing.metadata.url,null,id,i,n);log.run(id,i,n,'exists',Date.now(),null);continue;}
          const staging=privatePath(join(this.lib.root,'download-staging',id));
          mkdirSync(staging,{recursive:true});
          const committed=join(staging,`${i}-${n}.jpg`);
          if(clicked&&!existsSync(committed)) throw new Stop('Исход предыдущего нажатия неизвестен. Повтор автоматически остановлен');
          if(!clicked){
            if(opened!==i){
              const seen=await this.openViewer(b);
              if(seen.total!==b.total) throw new Stop('Не совпало число кадров книги');
              opened=i;
            }
            const last=db.prepare("SELECT max(ts) AS ts,count(*) AS count FROM download_log WHERE state='clicking'").get();
            if(Number(last?.count)>=p.maxAttempts) throw new Stop('Исчерпан общий лимит попыток скачивания');
            await delay(Math.max(0,Number(last?.ts??0)+p.intervalMs-Date.now()));
            if(db.prepare('SELECT paused FROM download_jobs WHERE id=?').get(id)?.paused) break;
            allow(permission(),b,[n]);
            let seen;
            try{seen=await this.viewer.move(b,n);}
            catch(error){
              if(!(error instanceof LoginRequired)) throw error;
              await this.openViewer(b);
              seen=await this.viewer.move(b,n);
            }
            url=seen.url;
            path=join(staging,`${i}-${n}.part`);
            await this.viewer.download(path,()=>{
              log.run(id,i,n,'clicking',Date.now(),url);
              update.run('clicking',null,url,null,id,i,n);
              clicked=true;
            },seen.ark);
            if(statSync(path).size>64*1024*1024) throw new Stop('Кадр превышает локальный предел декодирования');
            const name='sharp';
            const {default:decode}=await import(name);
            const image=decode(path,{failOn:'warning',limitInputPixels:100000000});
            if((await image.metadata()).format!=='jpeg') throw new Stop('Viewer вернул файл другого формата вместо JPEG');
            await image.stats();
            renameSync(path,committed);
          }
          const u=viewerUrl(url);
          const imported=this.lib.importFile(committed,{...b.source,url,dgs:b.dgs,ark:u.pathname.split('/').at(-1),
            collection:u.searchParams.get('groupId')!,image:String(n),downloadedAt:new Date().toISOString(),reviewStatus:'unverified',rights:'authorized_local'});
          update.run('downloaded',imported.id,url,null,id,i,n);
          log.run(id,i,n,'downloaded',Date.now(),imported.sha256);
          rmSync(committed,{force:true});
          if(settings.ocr!==false){
            const queue=await this.lib.queue(imported.id,{});
            const result=await this.lib.work(queue.id);
            if(result.failed.length) log.run(id,i,n,'ocr_pending',Date.now(),queue.id);
            if(settings.model){
              const vision=await this.lib.queue(imported.id,{mode:'vision',model:settings.model});
              const result=await this.lib.work(vision.id);
              if(result.failed.length) log.run(id,i,n,'vision_pending',Date.now(),vision.id);
            }
          }
        }catch(error){
          const raw=(error as Error).message.split('\n')[0];
          const closed=error instanceof BrowserClosed||/target (?:page|closed)|has been closed|browser closed/i.test(raw);
          const message=(closed?(this.viewer.browser.label+' закрыт. '+(clicked?'Проверка исхода скачивания требуется перед повтором':'Очередь сохранена до возобновления')):raw).slice(0,300);
          const current=db.prepare('SELECT state FROM download_frames WHERE job=? AND book=? AND frame=?').get(id,i,n)?.state;
          if(current!=='downloaded') update.run(clicked?'clicking':'pending',null,url||null,message,id,i,n);
          log.run(id,i,n,'paused',Date.now(),message);
          if(error instanceof SecurityStop) this.block(message);
          this.pause(id);
          break;
        }finally{if(path&&existsSync(path)) rmSync(path,{force:true});}
      }
      return this.status(id);
    }finally{db.prepare('DELETE FROM download_lock WHERE id=1 AND pid=?').run(process.pid);}
  }
}
