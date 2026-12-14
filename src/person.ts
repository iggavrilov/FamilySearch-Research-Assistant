import { Archive } from './archive.ts';
import { Library } from './library.ts';
import { formatPlace, findOfficial } from './official.ts';
import { plan, normalize } from './research.ts';
import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { privatePath } from './local-path.ts';

const variantNames=[
  ['Chava','Hava','Khava','Хава','Хавва','Хава́','Hawa','חוה'],
  ['Goihman','Goichman','Goykhman','Goikhman','Goychman','Goyhman','Hoihman','Гойхман','Гоихман','Гойхманъ','Гоихманъ','Гойхманн','גויכמן'],
];
const places=[
  ['Lipcani','Lipkani','Lipkany','Lipcany','Липканы','Липкани','Липканъ','Lipcani-Targ'],
  ['Briceni','Brichany','Brichani','Бричаны','Бричанъ'],
  ['Chișinău','Chisinau','Kishinev','Kishinew','Кишинев','Кишинёв'],
];
function aliases(value:unknown,groups:string[][]){
  if(typeof value!=='string') return [];
  return groups.find(g=>g.some(v=>normalize(v)===normalize(value)))??[];
}
export function personInput(value:any){
  const mapped={...value,place:value.place??value.locality,
    givenAliases:[...new Set([...(value.givenAliases??[]),...aliases(value.given,variantNames)])].slice(0,20),
    surnameAliases:[...new Set([...(value.surnameAliases??[]),...aliases(value.surname,variantNames)])].slice(0,20),
    placeAliases:[...new Set([...(value.placeAliases??[]),...aliases(value.place??value.locality,places)])].slice(0,20)};
  return plan(mapped);
}
const patterns={
  birth:/рожден|родив|крещ|nascut|naster|botez|birth/u,
  marriage:/брак|венча|casator|cunun|marri/u,
  death:/умерш|смерт|deces|deced|death/u,
  divorce:/развод|divort/u,
};
const count=(rows:any[])=>new Set(rows.map(r=>r.ref)).size;
function normalizeRef(s:unknown){return String(s??'').replace(/^R-?/, '');}
export function auditMetric(archive:Archive,criteria:{locality:string;from:number;to:number;event:'birth'|'marriage'|'death';aliases?:string[]}){
  const keys=new Set([criteria.locality,...(criteria.aliases??[]),...aliases(criteria.locality,places)].map(formatPlace));
  const query={locality:criteria.locality,from:criteria.from,to:criteria.to,kind:'metric',event:criteria.event,limit:100};
  const rows=[];
  let off:number|null=0;
  do {const p=archive.search({...query,offset:off});rows.push(...p.results);off=p.nextOffset;} while(off!==null);
  const explicit=[],sectionReview=[],excluded=[];
  for(const r of rows){
    const [primary,...qualifiers]=String(r.locality??'').split(',');
    const normalizedQualifier=normalize(qualifiers.join(' '));
    const isCity=keys.has(formatPlace(primary))&&!/^(sub|suburb|mahala)\b/.test(normalizedQualifier);
    const types=Object.entries(patterns).filter(([,expr])=>expr.test(normalize([r.title??'',...qualifiers].join(' ')))).map(([event])=>event);
    const evidence={...r,eventEvidence:types,eventStatus:types.includes(criteria.event)?'explicit':types.length?'different_section':'section_requires_verification'};
    if(!isCity||types.length&&!types.includes(criteria.event)){
      excluded.push({...evidence,reason:isCity?'different_section':'locality_or_suburb_mismatch'});
    } else if(types.includes(criteria.event)) explicit.push(evidence);
    else sectionReview.push(evidence);
  }
  return {criteria,previous:{cases:count(rows),rows:rows.length},
    explicit:{cases:count(explicit),rows:explicit.length,results:explicit},
    pending:{cases:count(sectionReview),rows:sectionReview.length,results:sectionReview},
    excluded:{cases:count(excluded),fullyExcludedCases:count(excluded.filter(x=>![...explicit,...sectionReview].some(y=>y.ref===x.ref))),rows:excluded.length,results:excluded}};
}

export function searchPerson(archive:Archive,library:Library,input:any) {
  const p=personInput(input);
  const place=p.input.place;
  if(!place) throw new Error('Укажите населённый пункт для сопоставления источников');
  const from=p.input.from??(p.input.birthYear?p.input.birthYear-2:undefined);
  const to=p.input.to??(p.input.birthYear?p.input.birthYear+2:undefined);
  if(!from||!to||from>to) throw new Error('Укажите диапазон лет или примерный год рождения');
  const event=input.recordType??'birth';
  if(!['birth','marriage','death'].includes(event)) throw new Error('Неизвестный тип записи');
  const index=auditMetric(archive,{locality:place,aliases:p.place,from,to,event});
  const inputReligion=normalize(p.input.religion);
  const applies=(value:string|null)=>!inputReligion||!value||normalize(value)===inputReligion;
  const matches=[...index.explicit.results,...index.pending.results].filter(r=>applies(r.religion));
  const official=findOfficial(library.db,{places:p.place,from,to,event}).filter(r=>applies(r.religion)).map(r=>{
    const joined=r.file?matches.filter(m=>m.fond===normalizeRef(r.fond)&&m.inventory===r.inventory&&m.file===r.file):[];
    return {...r, crossReferences:joined.map(x=>x.ref), familysearch:r.familysearch||joined.find(x=>x.links.length)?.links[0]||null};
  });
  const candidates=library.candidates({...p.input,from,to});
  const available=library.search({localities:p.place,from,to});
  const counts=library.db.prepare("SELECT (SELECT count(*) FROM official_sources) AS sources,(SELECT count(*) FROM official_rows WHERE idkind='record') AS rows").get();
  const result={criteria:{...p.input,from,to,recordType:event,notes:String(input.notes??'').slice(0,2000)},
    spelling:{given:p.given,surname:p.surname,place:p.place,status:'search_variants_not_identity_assertions'},
    archives:{official,counts,explicitIndexCases:index.explicit.cases,pendingSectionCases:index.pending.cases,
      candidates:matches.sort((a,b)=>(a.eventStatus==='explicit'?0:1)-(b.eventStatus==='explicit'?0:1)||
        Math.abs((a.yearFrom??from)-(p.input.birthYear??from))-Math.abs((b.yearFrom??from)-(p.input.birthYear??from))).slice(0,35)},
    localLibrary:{holdings:available,candidates},personStatus:'primary_record_not_confirmed',
    steps:['Сверьте документы, покрывающие предполагаемый год рождения, с официальной описью.',
      'Проверяйте конфессии отдельно. Имя само по себе не устанавливает вероисповедание.',
      'Откройте опубликованный кадр вручную и сверяйте часть книги и листы. Импортируйте только разрешённые локальные копии.',
      'Используйте поиск по транскрипциям и подтвердите личность по оригиналу и сведениям о семье.']};
  const caseId=randomUUID();
  library.db.prepare('INSERT INTO person_cases VALUES(?,?,?,?)')
    .run(caseId,new Date().toISOString(),JSON.stringify(result.criteria),JSON.stringify(result));
  return {caseId,...result};
}
export function clientReport(archive:Archive,library:Library,input:any,acquisition?:{download?:{id:string;frames:any[]};limitation?:unknown}){
  const r=searchPerson(archive,library,input);
  const target=privatePath(join(library.root,'reports'));
  mkdirSync(target,{recursive:true});
  const path=join(target,r.caseId+'.md');
  const rows=['# Отчёт о генеалогическом поиске','',
    'Запрос · '+[r.criteria.given,r.criteria.patronymic,r.criteria.surname,r.criteria.place,r.criteria.from+'–'+r.criteria.to].filter(Boolean).join(' · '),
    '', 'Персональная запись по итогам автоматического подбора не подтверждена.', '', '## Официальные описи','',
    ...r.archives.official.map(x=>'- ANRM '+[x.fond,x.inventory,x.file||'№ строки '+x.entry].join(' / ')+' · '+x.from+'–'+x.to+' · '+x.title+' · '+x.source),
    '', '## Книги в цифровом указателе','',
    ...r.archives.candidates.map(x=>'- '+x.ref+' · '+x.locality+' · '+x.yearFrom+'–'+x.yearTo+' · '+x.eventStatus+
      ' · '+(x.links[0]??'адрес кадра отсутствует')),
    '', '## Локальные копии и кандидаты','',
    '- Копий по месту и годам · '+r.localLibrary.holdings.length,
    ...r.localLibrary.candidates.map(c=>'- '+c.ref+' · страница '+c.page+' · '+c.matched.join(', ')+' · '+c.status+
      ' · '+c.engine+' · «'+c.evidence+'»'),
    ...(acquisition?['','## Получение кадров','',
      ...(acquisition.download?[('Очередь '+acquisition.download.id),...acquisition.download.frames.map(f=>
        '- Кадр '+f.frame+' · '+f.state+' · '+(f.url??'')+' · '+(f.detail??''))]:[]),
      ...(acquisition.limitation?[String(acquisition.limitation)]:[])]:[]),
    '','## Следующие шаги','',...r.steps.map(s=>'- '+s),''];
  writeFileSync(path,rows.join('\n'),{flag:'wx',encoding:'utf8'});
  return {path,caseId:r.caseId,personStatus:r.personStatus};
}
