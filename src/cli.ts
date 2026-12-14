import { readFileSync, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { Store, data, outcomes, routeUrl } from './store.ts';
import { plan } from './research.ts';
import { browser,openEdge } from './browser.ts';
import { analyze } from './analyze.ts';
import type { VisionZone } from './analyze.ts';
import { scanBook } from './book.ts';
import { privatePath } from './local-path.ts';
import { Archive } from './archive.ts';
import { layoutBook } from './layout.ts';
import { Library } from './library.ts';
import { importOfficial } from './official.ts';
import { auditMetric,clientReport,personInput,searchPerson } from './person.ts';

const help = `FamilySearch Research Assistant

node src/cli.ts new criteria.json
node src/cli.ts new --query "Текст запроса"
node src/cli.ts list
node src/cli.ts show ID
node src/cli.ts plan ID
node src/cli.ts browser [records|catalog|images|fulltext|tree|church|jewish|revision] [--playwright]
node src/cli.ts log ID SECTION "ИТОГ" "Что проверено"
node src/cli.ts source ID citation.json
node src/cli.ts import ID "FILE" [--source N]
node src/cli.ts ocr ID DOC [--from N --to N --lang rus+ron+eng]
node src/cli.ts vision ID DOC --model MODEL [--from N --to N]
node src/cli.ts scan ID DOC [--mode ocr|vision --model MODEL --text-only --from N --limit N --first-image N --lang rus]
node src/cli.ts scan-results ID DOC [--out FILE]
node src/cli.ts book-layout ID DOC --out НОВАЯ_ПАПКА [--from N --to N --crop-bands]
node src/cli.ts report ID [--out FILE]
node src/cli.ts location
node src/cli.ts archive-update metric|revision [папка с тремя файлами]
node src/cli.ts archive-rollback metric|revision
node src/cli.ts archive-coverage
node src/cli.ts archive-search --query "Метрические книги Бельц 1890–1895, рождения"
node src/cli.ts archive-search criteria.json [--out FILE]
node src/cli.ts archive-plan criteria.json
node src/cli.ts archive-link ID
node src/cli.ts archive-audit criteria.json [--out FILE]
node src/cli.ts person-search criteria.json [--out FILE]
node src/cli.ts person-report criteria.json
node src/cli.ts official-import settings.json
node src/cli.ts library-import FILE metadata.json
node src/cli.ts library-search [filters.json]
node src/cli.ts library-coverage ID
node src/cli.ts library-queue ID [settings.json]
node src/cli.ts library-work JOB [continue|pause|retry] [--limit N]
node src/cli.ts library-candidates criteria.json [--out FILE]
node src/cli.ts library-verify review.json
node src/cli.ts library-backup FILE
node src/cli.ts browser-frame FAMILYSEARCH_URL

Итоги поиска: ${outcomes.join(' / ')}
`;
const print = (value: unknown) => console.log(JSON.stringify(value, null, 2));
function json(path: string) {
  if (!path) throw new Error('Укажите путь к JSON-файлу UTF-8');
  return JSON.parse(readFileSync(path, 'utf8').replace(/^\uFEFF/, ''));
}
let store: Store | undefined;
try {
  const { positionals: [command, id, arg, outcome, note, ...extra], values } = parseArgs({
    allowPositionals: true,
    options: {
      query: { type: 'string' }, out: { type: 'string' }, source: { type: 'string' },
      from: { type: 'string' }, to: { type: 'string' }, lang: { type: 'string' },
      model: { type: 'string' }, playwright: { type: 'boolean' }, help: { type: 'boolean' },
      mode: { type: 'string' }, limit: { type: 'string' }, 'first-image': { type: 'string' },
      'text-only': { type: 'boolean' },
      zone: { type: 'string' }, 'crop-bands': {type:'boolean'},
    },
  });
  if (extra.length) throw new Error('Лишние аргументы. См. --help');
  if (values.help || !command || command === 'help') console.log(help);
  else if (command === 'location') print({ data });
  else if (command === 'browser') {
    console.log(routeUrl(id ?? 'records'));
    await browser(id, values.playwright);
  } else if(command==='browser-frame'){
    await openEdge(id);
    print({opened:true,url:id});
  } else {
    if (command.startsWith('library-')||command.startsWith('person-')||command==='official-import') {
      const library=new Library();
      try{
        let result;
        switch(command){
          case 'official-import': result=await importOfficial(library.db,json(id)); break;
          case 'library-import': result=library.importFile(id,json(arg)); break;
          case 'library-search': result=library.search(id?json(id):{}); break;
          case 'library-coverage': result=library.coverage(id); break;
          case 'library-queue': result=await library.queue(id,arg?json(arg):{}); break;
          case 'library-work': result=await library.work(id,arg,Number(values.limit??1)); break;
          case 'library-candidates': result=library.candidates(personInput(json(id)).input); break;
          case 'library-verify': result=library.verify(json(id)); break;
          case 'library-backup': result=library.backup(id); break;
          case 'library-access': result=library.access(id,arg,outcome); break;
          case 'person-search':
          case 'person-report': {
            const archive=new Archive();
            try{result=command==='person-search'?searchPerson(archive,library,json(id)):clientReport(archive,library,json(id));}
            finally{archive.close();}
            break;
          }
          default: throw new Error('Неизвестная команда библиотеки');
        }
        if(values.out) writeFileSync(privatePath(values.out),JSON.stringify(result,null,2)+'\n',{flag:'wx',encoding:'utf8'});
        else print(result);
      } finally{library.close();}
    } else if (command.startsWith('archive-')) {
      const archive = new Archive();
      try {
        let result;
        switch (command) {
          case 'archive-update': result = await archive.update(id as 'metric'|'revision',arg); break;
          case 'archive-rollback': result = archive.rollback(id as 'metric'|'revision'); break;
          case 'archive-coverage': result = archive.coverage(); break;
          case 'archive-search': result = archive.search(values.query ? {query:values.query} : json(id)); break;
          case 'archive-plan': result = archive.researchPlan(values.query ? {query:values.query} : json(id)); break;
          case 'archive-link': result = archive.link(id); break;
          case 'archive-audit': result = auditMetric(archive,json(id)); break;
          default: throw new Error('Неизвестная архивная команда');
        }
        if (values.out) writeFileSync(privatePath(values.out),JSON.stringify(result,null,2)+'\n',{flag:'wx',encoding:'utf8'});
        else print(result);
      } finally { archive.close(); }
    } else {
    store = new Store();
    switch (command) {
      case 'new':
        print(store.create(values.query ? { query: values.query } : json(id)));
        break;
      case 'list':
        print(store.list());
        break;
      case 'show':
        print({ ...store.get(id), documents: store.documents(id), history: store.entries(id) });
        break;
      case 'plan':
        print(plan(store.get(id).input));
        break;
      case 'log':
        print({ seq: store.search(id, arg, outcome, note) });
        break;
      case 'source':
        print(store.source(id, json(arg)));
        break;
      case 'import':
        print(await store.import(id, arg, values.source === undefined ? undefined : Number(values.source)));
        break;
      case 'ocr':
      case 'vision': {
        const doc = store.document(id, arg);
        const from = Number(values.from ?? 1);
        const result = await analyze(String(doc.path), command, {
          from, to: Number(values.to ?? from), language: values.lang ?? 'rus+ron+eng', model: values.model, textOnly: values['text-only'],zone:values.zone as VisionZone|undefined,
        });
        store.add(id, 'analysis', { doc: doc.id, ...result });
        print(result);
        break;
      }
      case 'scan':
        print(await scanBook(store, id, arg, {
          mode: (values.mode ?? 'ocr') as 'ocr' | 'vision', from: Number(values.from ?? 1),
          limit: Number(values.limit ?? 5), language: values.lang, model: values.model, textOnly: values['text-only'],zone:values.zone as VisionZone|undefined,
          firstImage: values['first-image'] === undefined ? undefined : Number(values['first-image']),
        }));
        break;
      case 'scan-results': {
        const results = store.scans(id, arg);
        if (values.out) writeFileSync(privatePath(values.out), JSON.stringify(results, null, 2) + '\n', { encoding: 'utf8', flag: 'wx', mode: 0o600 });
        else print(results);
        break;
      }
      case 'book-layout':
        if (!values.out) throw new Error('Укажите новую локальную папку --out');
        print(await layoutBook(store,id,arg,{from:Number(values.from??1),to:Number(values.to??values.from??1),out:values.out,cropBands:values['crop-bands']}));
        break;
      case 'report': {
        const report = store.report(id);
        if (values.out) writeFileSync(privatePath(values.out), report, { encoding: 'utf8', flag: 'wx', mode: 0o600 });
        else console.log(report);
        break;
      }
      default:
        throw new Error('Неизвестная команда. См. --help');
    }
    }
  }
} catch (error) {
  console.error('[FamilySearch Research Assistant] ' + (error as Error).message);
  process.exitCode = 1;
} finally {
  store?.db.close();
}
