import { createInterface } from 'node:readline';
import { plan, routes } from './research.ts';
import { Store, outcomes } from './store.ts';
import { scanBook } from './book.ts';
import { privatePath } from './local-path.ts';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { Archive } from './archive.ts';
import { Library } from './library.ts';
import { importOfficial, findOfficialPages } from './official.ts';
import { openEdge } from './browser.ts';
import { Downloads } from './download.ts';
import { auditMetric, clientReport, personInput, searchPerson } from './person.ts';

const str = { type: 'string' };
const yr = { type: 'integer', minimum: 1, maximum: 9999 };
const strings = { type: 'array', items: str };
const properties = {
  query: str, given: str, surname: str, patronymic: str, place: str, religion: str, event: str,
  father: str, mother: str, relatives: strings, birthYear: yr, from: yr, to: yr,
  givenAliases: strings, surnameAliases: strings, placeAliases: strings,
};
const schema = (properties: Record<string, unknown>, required: string[] = []) =>
  ({ type: 'object', properties, required, additionalProperties: false });
const definition = (name: string, description: string, inputSchema: ReturnType<typeof schema>, readOnlyHint = true) =>
  ({ name, description, inputSchema, annotations: { readOnlyHint, destructiveHint: false, openWorldHint: false, idempotentHint: readOnlyHint } });
const planning = definition('plan_search', 'Преобразуйте естественный запрос пользователя в известные поля. Сохраните исходный текст в query, не додумывайте неизвестные данные. Возвращает варианты и инструкции по ручному поиску.', schema(properties));
const plannerOnly = process.argv.includes('--planner-only');
const archiveKind = { type: 'string', enum: ['metric','revision'] };
const archiveInput = schema({ query:str, locality:str, county:str, district:str, parish:str, religion:str, fond:str,
  inventory:str, file:str, film:str, dgs:str, from:yr, to:yr, kind:archiveKind,
  event:{type:'string',enum:['birth','marriage','death','revision']}, strict:{type:'boolean'},
  offset:{type:'integer',minimum:0}, limit:{type:'integer',minimum:1,maximum:100} });
const bool={type:'boolean'};
const pageNo={type:'integer',minimum:1,maximum:100000};
const pageList={type:'array',items:pageNo};
const personFields={...properties,locality:str,notes:str,recordType:{type:'string',enum:['birth','marriage','death']}};
const sourceFields=schema({archive:str,fond:str,inventory:str,file:str,locality:str,year:yr,url:str,officialUrl:str,dgs:str,image:str,folios:str,
  parish:str,film:str,collection:str,ark:str,downloadedAt:str,reviewStatus:str,
  source:str,rights:{type:'string',enum:['public_domain','authorized_local','restricted_manual']},restrictions:str},['source','rights']);
const viewerBook=schema({url:str,title:str,dgs:str,total:pageNo,frames:pageList,from:pageNo,to:pageNo,whole:bool,source:sourceFields},['url','title','dgs','source']);
const downloadSettings={ocr:bool,model:str,limit:{type:'integer',minimum:1,maximum:20},enqueueOnly:bool};
const tools = [planning, ...(plannerOnly ? [] : [
  ...[
    ['familysearch_login','Проверить вход для книги в сохранённой очереди. credentialsCorrected=true только после явного подтверждения, что пользователь исправил данные в локальном .env',schema({job:str,credentialsCorrected:bool},['job'])],
    ['familysearch_auth_status','Показать наблюдаемый статус входа без данных аккаунта',schema({})],
    ['familysearch_start_browser','Открыть или повторно использовать выбранный браузер с включённой песочницей',schema({})],
    ['familysearch_browser_status','Показать состояние локального браузера',schema({})],
    ['familysearch_open_book','Открыть разрешённую книгу в локальном профиле Chrome или Edge',schema({book:viewerBook},['book'])],
    ['familysearch_get_book_info','Проверить кадр, число кадров и доступ к просмотрщику',schema({book:viewerBook},['book'])],
    ['familysearch_download_image','Скачать кадр штатной кнопкой в пределах локального разрешения',schema({book:viewerBook,frame:pageNo,...downloadSettings},['book','frame'])],
    ['familysearch_download_range','Выполнить очередь диапазона или выбранных кадров из book',schema({book:viewerBook,...downloadSettings},['book'])],
    ['familysearch_download_book','Выполнить очередь одной или нескольких книг. Для полной книги явно задайте whole и разрешите этот режим локально',schema({books:{type:'array',items:viewerBook},...downloadSettings},['books'])],
    ['familysearch_download_status','Показать прогресс и причину остановки',schema({job:str},['job'])],
    ['familysearch_pause_download','Поставить очередь на паузу между кадрами',schema({job:str},['job'])],
    ['familysearch_resume_download','Продолжить очередь после входа или сбоя. securityRestored=true только после явного сообщения пользователя о восстановлении доступа FamilySearch',schema({job:str,limit:downloadSettings.limit,securityRestored:bool},['job'])],
    ['familysearch_get_local_documents','Найти уже имеющиеся локальные копии FamilySearch',schema({dgs:str,refs:strings,localities:strings})],
    ['familysearch_search_person','Поиск человека по описям, указателям и локальному OCR',schema(personFields)],
    ['familysearch_run_research','Сохранить поисковое дело и отчёт. При явно указанных книгах и кадрах запустить разрешённую очередь',schema({...personFields,books:{type:'array',items:viewerBook},...downloadSettings})],
  ].map(([name,description,input])=>({...definition(name as string,description as string,input as ReturnType<typeof schema>,false),
    annotations:{readOnlyHint:['familysearch_download_status','familysearch_get_local_documents','familysearch_browser_status'].includes(String(name)),destructiveHint:false,openWorldHint:true}})),
  definition('archive_search_person','Офлайн-поиск человека по официальным описям, CC0 и уже распознанным локальным страницам. Разберите обычную фразу в известные поля. Сообщите отдельно книги и персональные совпадения.',schema(personFields),false),
  definition('archive_import_official_inventory','Импорт разрешённой локальной описи ANRM. Для PDF можно приложить вручную сверенные строки CSV с номерами страниц.',schema({
    path:str,url:str,authorization:bool,verifiedCsv:str,fond:str,inventory:str,
  },['path','url','authorization']),false),
  definition('archive_find_available_documents','Возвращает кандидатные дела и копии. По явной просьбе open=true открывает указанный кадр в имеющемся Edge. Сообщённый пользователем статус можно записать.',schema({
    ...personFields,id:str,url:str,open:bool,accessStatus:{type:'string',enum:['viewer_open','download_allowed','download_denied','view_denied','signin_required','unverified']},note:str,
  }),false),
  definition('archive_get_document_coverage','Покрытие локального документа, готовые страницы и очередь.',schema({id:str},['id'])),
  definition('archive_search_local_library','Найти локальные документы по месту, архивному шифру или DGS. inventoryText ищет по извлечённому тексту официальных описей. backup сохраняет снимок SQLite.',schema({
    localities:strings,refs:strings,dgs:str,sha256:str,from:yr,to:yr,backup:str,inventoryText:str,
  }),false),
  definition('archive_process_book','Импортирует указанную разрешённую копию либо использует библиотечный ID. Создаёт постоянную очередь и при необходимости обрабатывает несколько страниц.',schema({
    id:str,path:str,source:sourceFields,from:pageNo,to:pageNo,pages:pageList,priorityPages:pageList,year:yr,force:bool,
    mode:{type:'string',enum:['ocr','vision']},language:str,model:str,limit:{type:'integer',minimum:0,maximum:10},
  }),false),
  definition('archive_resume_book_processing','Продолжает, ставит на паузу или повторяет страницы с ошибками.',schema({
    job:str,action:{type:'string',enum:['continue','pause','retry']},limit:{type:'integer',minimum:1,maximum:10},
  },['job']),false),
  definition('archive_find_name_candidates','Находит имена и фамилии по существующим локальным транскрипциям. Совпадение требует просмотра оригинала.',schema(personFields)),
  definition('archive_verify_candidate','Только после явного решения пользователя, лично сверившего оригинал, записывает его решение.',schema({
    holding:str,page:pageNo,engine:str,evidence:str,status:{type:'string',enum:['confirmed','rejected','uncertain']},note:str,reviewedOriginal:bool,
  },['holding','page','engine','evidence','status','note','reviewedOriginal']),false),
  definition('archive_generate_client_report','Сохраняет локальный отчёт о книгах, персональных гипотезах и дальнейших шагах.',schema(personFields),false),
  definition('archive_search_locality', 'Поиск дел в локальных указателях. Из запроса на любом языке передайте исходный текст, locality и известные фильтры. Ссылки требуют ручной проверки доступа.', archiveInput),
  definition('archive_find_metric_books', 'Подобрать метрические книги. При strict=true укажите место, годы и тип записи. Результат классифицирует явные совпадения, разделы для проверки и исключения.', archiveInput),
  definition('archive_find_revision_lists', 'Подобрать ревизские материалы по населённому пункту, уезду и годам.', archiveInput),
  definition('archive_search_historical_places', 'Показывает варианты названий и раздельные строки описи, включая уезд и храм.', archiveInput),
  definition('archive_get_document_link', 'Возвращает опубликованную ссылку по ID из поиска, её охват и статус доступа.', schema({id:str},['id'])),
  definition('archive_get_collection_coverage', 'Показывает версии, контрольные суммы и число дел локальных указателей.', schema({kind:archiveKind})),
  definition('archive_create_research_plan', 'Подбирает книги и даёт план проверки приходов и пробелов.', archiveInput),
  definition('archive_update_indexes', 'По явному запросу загружает опубликованные данные CC0 и атомарно обновляет выбранный указатель. rollback возвращает предыдущую версию.', schema({
    kind:archiveKind, action:{type:'string',enum:['update','rollback']},
  },['kind']), false),
  definition('create_case', 'Создаёт локальное исследовательское дело. Разберите запрос пользователя на известные поля и сохраните исходный текст в query.', schema(properties), false),
  definition('list_cases', 'Показывает идентификаторы и даты последних локальных дел.', schema({})),
  definition('log_search', 'Записывает фактически выполненный пользователем поиск.', schema({
    id: str, section: { enum: Object.keys(routes) }, outcome: { enum: outcomes }, note: str,
  }, ['id', 'section', 'outcome', 'note']), false),
  definition('save_source', 'Добавляет источник, вручную подтверждённые сведения и оценку совпадения.', schema({
    id: str, record: schema({
      ...properties, eventYear: yr, title: str, url: str, originalUrl: str, collection: str,
      film: str, dgs: str, page: str, image: str, citation: str, note: str,
    }, ['title']),
  }, ['id', 'record']), false),
  definition('import_document', 'Импортирует явно указанный пользователем локальный архивный файл вне OneDrive. Возвращает только ID.', schema({
    id: str, file: str, source: { type: 'integer', minimum: 1 },
  }, ['id', 'file']), false),
  definition('scan_document', 'Последовательно анализирует импортированный документ локально и сохраняет страницы. Возвращает счётчики без содержимого документа. Для Vision укажите установленную локальную модель.', schema({
    id: str, document: str, mode: { type: 'string', enum: ['ocr', 'vision'] },
    model: str, language: str, from: { type: 'integer', minimum: 1 }, limit: { type: 'integer', minimum: 1, maximum: 20 },
    firstImage: { type: 'integer', minimum: 0 }, textOnly: { type: 'boolean' },
    zone: {type:'string',enum:['dates-name','parents','heading']},
  }, ['id', 'document', 'mode']), false),
  definition('export_report', 'Создаёт локальный отчёт Markdown и возвращает путь. Содержимое отчёта доступно в локальном файле.', schema({
    id: str,
  }, ['id']), false),
])];
let store: Store | undefined;
let archive: Archive | undefined;
let library: Library | undefined;
let downloads: Downloads | undefined;
async function call(name: string, args: any) {
  if (!tools.some(tool => tool.name === name)) throw new Error('Неизвестный инструмент');
  if (name === 'plan_search') return plan(args);
  if(name.startsWith('familysearch_')){
    const lib=library??=new Library();
    const dl=downloads??=new Downloads(lib);
    switch(name){
      case 'familysearch_login': return dl.login(args.job,args.credentialsCorrected);
      case 'familysearch_auth_status': return dl.authStatus();
      case 'familysearch_start_browser': return dl.startBrowser();
      case 'familysearch_browser_status': return dl.browserStatus();
      case 'familysearch_open_book':
      case 'familysearch_get_book_info': return dl.open(args.book);
      case 'familysearch_download_status': return dl.status(args.job);
      case 'familysearch_pause_download': return dl.pause(args.job);
      case 'familysearch_resume_download':
        if(args.securityRestored===true) dl.clearSecurity();
        return dl.run(args.job,args.limit);
      case 'familysearch_get_local_documents': return lib.search(args).filter(h=>h.metadata.url&&/https:\/\/(?:www\.)?familysearch\.org\//i.test(h.metadata.url));
      case 'familysearch_download_image':
      case 'familysearch_download_range':
      case 'familysearch_download_book': {
        const books=args.books??[name==='familysearch_download_image'?{...args.book,whole:false,frames:[args.frame]}:args.book];
        const job=dl.create(books,{ocr:args.ocr,model:args.model});
        return args.enqueueOnly?job:dl.run(job.id,args.limit);
      }
      case 'familysearch_search_person':
      case 'familysearch_run_research': {
        archive??=new Archive();
        let download, limitation;
        let result=searchPerson(archive,lib,args);
        if(name==='familysearch_run_research'){
          try{
            const books=args.books?.length?args.books:dl.researchBooks(result.archives.candidates);
            if(books.length){
              const job=dl.create(books,{ocr:args.ocr,model:args.model});
              download=args.enqueueOnly?job:await dl.run(job.id,args.limit);
              if(!args.enqueueOnly) result=searchPerson(archive,lib,args);
              if(download.paused) limitation=download.frames.find(f=>f.detail)?.detail;
            }else limitation='Для подходящих книг пока нет подтверждённых разрешённых номеров кадров';
          }catch(error){limitation=(error as Error).message;}
        }
        const report=name==='familysearch_run_research'?clientReport(archive,lib,args,{download,limitation}):undefined;
        return {...result,download,limitation,report,
          localLibrary:{...result.localLibrary,candidates:result.localLibrary.candidates.map(({evidence,...candidate})=>candidate)}};
      }
    }
  }
  if (name.startsWith('archive_')) {
    archive ??= new Archive();
    const lib=()=>library??=new Library();
    switch (name) {
      case 'archive_search_person': {
        const report=searchPerson(archive,lib(),args);
        return {...report,localLibrary:{...report.localLibrary,candidates:report.localLibrary.candidates.map(({evidence,...candidate})=>candidate)}};
      }
      case 'archive_import_official_inventory': return importOfficial(lib().db,args);
      case 'archive_find_available_documents': {
        if(args.id||args.url){
          const doc=args.id?archive.link(args.id):{links:[args.url],access:'requires_manual_verification'};
          const url=doc.links[0];
          if(!url) return doc;
          if(args.open===true) await openEdge(url);
          const observed=args.accessStatus?lib().access(url,args.accessStatus,args.note):null;
          return {...doc,opened:args.open===true,observed,instructions:'Сверьте шифр и листы. Скачайте вручную штатной кнопкой, если разрешено, затем укажите локальный путь.'};
        }
        const r=searchPerson(archive,lib(),args);
        return {archives:r.archives,holdings:r.localLibrary.holdings,steps:r.steps};
      }
      case 'archive_get_document_coverage': return lib().coverage(args.id);
      case 'archive_search_local_library':
        if(args.backup) return lib().backup(args.backup);
        if(args.inventoryText) return findOfficialPages(lib().db,args.inventoryText);
        return lib().search(args);
      case 'archive_process_book': {
        if(!!args.id===!!args.path) throw new Error('Укажите ровно одно из полей id или path');
        const holding=args.id??lib().importFile(args.path,args.source).id;
        const job=await lib().queue(holding,args);
        return args.limit===0?job:lib().work(job.id,'continue',args.limit??1);
      }
      case 'archive_resume_book_processing': return lib().work(args.job,args.action,args.limit);
      case 'archive_find_name_candidates': return lib().candidates(personInput(args).input).map(({evidence,...candidate})=>candidate);
      case 'archive_verify_candidate':
        if(args.reviewedOriginal!==true) throw new Error('Нужно явное подтверждение ручной сверки с оригиналом');
        return lib().verify(args);
      case 'archive_generate_client_report': return clientReport(archive,lib(),args);
      case 'archive_search_locality': return archive.search(args);
      case 'archive_find_metric_books': {
        if(args.strict!==true) return archive.search(args,'metric');
        if(!args.locality||!args.from||!args.to||!['birth','marriage','death'].includes(args.event))
          throw new Error('Укажите место, диапазон лет и тип записи для строгого отбора');
        const result=auditMetric(archive,args);
        const trim=({results,...counts}:typeof result.explicit)=>({...counts,results:results.slice(args.offset??0,(args.offset??0)+(args.limit??10))});
        return {...result,explicit:trim(result.explicit),pending:trim(result.pending),excluded:trim(result.excluded)};
      }
      case 'archive_find_revision_lists': return archive.search(args,'revision');
      case 'archive_search_historical_places': return archive.places(args);
      case 'archive_get_document_link': return archive.link(args.id);
      case 'archive_get_collection_coverage': return archive.coverage(args.kind);
      case 'archive_create_research_plan': return archive.researchPlan(args);
      case 'archive_update_indexes': return args.action === 'rollback' ? archive.rollback(args.kind) : archive.update(args.kind);
    }
  }
  store ??= new Store();
  switch (name) {
    case 'create_case': return store.create(args);
    case 'list_cases': return store.list();
    case 'log_search': return { seq: store.search(args.id, args.section, args.outcome, args.note) };
    case 'save_source': return store.source(args.id, args.record);
    case 'import_document': return store.import(args.id, args.file, args.source);
    case 'scan_document': return scanBook(store, args.id, args.document, {
      mode: args.mode, model: args.model, language: args.language, from: args.from, limit: args.limit ?? 1,
      firstImage: args.firstImage, textOnly: args.textOnly === true, zone: args.zone,
    });
    case 'export_report': {
      const report = store.report(args.id);
      const dir = privatePath(join(store.root, 'reports'));
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      const path = join(dir, args.id + '-' + randomUUID() + '.md');
      writeFileSync(path, report, { flag: 'wx', encoding: 'utf8', mode: 0o600 });
      return { path };
    }
  }
}
async function handle(message: any) {
  const id = message?.id ?? null;
  const envelope = { jsonrpc: '2.0', id };
  if (message?.jsonrpc !== '2.0' || typeof message.method !== 'string' ||
    (id !== null && typeof id !== 'string' && typeof id !== 'number')) {
    return { ...envelope, id: null, error: { code: -32600, message: 'Invalid Request' } };
  }
  if (!Object.hasOwn(message, 'id')) return undefined;
  const ok = (result: unknown) => ({ ...envelope, result });
  switch (message.method) {
    case 'initialize': {
      const versions = ['2024-11-05', '2025-03-26', '2025-06-18', '2025-11-25'];
      const requested = message.params?.protocolVersion;
      return ok({
        protocolVersion: versions.includes(requested) ? requested : versions.at(-1),
        capabilities: { tools: {} }, serverInfo: { name: 'familysearch-research-assistant', version: '1.0.0' },
      });
    }
    case 'ping': return ok({});
    case 'tools/list': return ok({ tools });
    case 'tools/call':
      try {
        const result = await call(message.params?.name, message.params?.arguments ?? {});
        return ok({ content: [{ type: 'text', text: JSON.stringify(result) }] });
      } catch (error) {
        const message = (error as Error).message;
        console.error('[mcp] Ошибка выполнения инструмента');
        return ok({ isError: true, content: [{ type: 'text', text: message }] });
      }
    default:
      return { ...envelope, error: { code: -32601, message: 'Method not found' } };
  }
}
for await (const line of createInterface({ input: process.stdin, crlfDelay: Infinity })) {
  let result;
  try { result = await handle(JSON.parse(line)); }
  catch { result = { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }; }
  if (result) process.stdout.write(JSON.stringify(result) + '\n');
}
store?.db.close();
archive?.close();
library?.close();
