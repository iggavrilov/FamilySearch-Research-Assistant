import { Archive } from '../src/archive.ts';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { privatePath } from '../src/local-path.ts';

const destination=privatePath(process.argv[2]);
mkdirSync(destination,{recursive:true});
const scenarios: [string,Record<string,unknown>][] = [
  ['1. Бельцы, 1890–1895, рождения',{query:'Найди метрические книги Бельц за 1890–1895 годы, рождения',kind:'metric'}],
  ['2. Липканы, 1905–1915, рождения',{query:'Find birth records in Lipcani 1905–1915',kind:'metric'}],
  ['3. Бричаны, 1920–1925, рождения',{query:'Registre de naștere din Briceni 1920–1925',kind:'metric'}],
  ['4. Кишинёв, 1880–1900, браки',{locality:'Кишинёв',from:1880,to:1900,event:'marriage',kind:'metric'}],
  ['5. Оргеев, 1850–1859, ревизские сказки',{locality:'Оргеев',from:1850,to:1859,event:'revision'}],
  ['6a. Бельцы',{locality:'Бельцы',from:1890,to:1895,kind:'metric'}],
  ['6b. Bălți',{locality:'Bălți',from:1890,to:1895,kind:'metric'}],
  ['6c. Бѣльцы',{locality:'Бѣльцы',from:1890,to:1895,kind:'metric'}],
  ['7. Несуществующее место',{locality:'Несуществовка-Тестовая',kind:'metric'}],
  ['8. Бельцы, 1500',{locality:'Бельцы',from:1500,to:1500,kind:'metric'}],
];
const a=new Archive();
try {
  const coverage=a.coverage();
  if(coverage.length!==2) throw new Error('Сначала импортируйте оба реальных указателя');
  const results=scenarios.map(([label,params])=>{
    const first=a.search({...params,limit:100});
    const documents=[...first.results];
    for(let offset=first.nextOffset; offset!==null;){
      const page=a.search({...params,limit:100,offset});
      documents.push(...page.results);
      offset=page.nextOffset;
    }
    return {label,params,cases:first.cases,rows:first.rows,status:first.status,documents};
  });
  const keys=(x:typeof results[number])=>x.documents.map(r=>r.id).sort().join(',');
  const equivalent=keys(results[5])===keys(results[6])&&keys(results[5])===keys(results[7]);
  const briceni=a.researchPlan({locality:'Бричаны',from:1920,to:1925,kind:'metric',event:'birth'});
  const linkedParish=a.researchPlan({locality:'Slobozia Dumeni',from:1836,to:1836,kind:'metric'});
  writeFileSync(join(destination,'archive-search-results.json'),JSON.stringify({coverage,results,equivalent,briceni,linkedParish},null,2));
  const examples=results.flatMap(r=>{
    const seen=new Set();
    return r.documents.filter(d=>!seen.has(d.ref)&&seen.add(d.ref)).slice(0,2).map(d=>'- '+r.label+' · ANRM '+d.ref+' · '+d.locality+' · '+
      (d.county??'уезд неизвестен')+' · '+d.yearFrom+'–'+d.yearTo+' · '+(d.parish??'приход не указан')+' · '+
      (d.links[0]?'[FamilySearch]('+d.links[0]+')':'ссылка отсутствует')+
      (d.film?.length?' · плёнка '+d.film.join(', '):'')+(d.dgs?.length?' · DGS '+d.dgs.join(', '):'')+
      (d.folios?' · листы '+d.folios:'')+(d.image?' · кадр '+d.image:''));
  });
  writeFileSync(join(destination,'ARCHIVE_SEARCH_RESULTS.md'),[
    '# Проверка поиска по опубликованным указателям CC0','',
    ...coverage.map(s=>'- '+s.kind+' · '+s.counts.cases+' дел · '+s.counts.inventoryRows+' строк источника · '+s.counts.storedLocalityRows+' строк после дедупликации · '+s.counts.fileOnlyRows+' дел без строк · снимок '+String(s.version).slice(0,12)),
    '', '| Тест | Уникальных дел | Строк |','| --- | ---: | ---: |',
    ...results.map(r=>'| '+r.label+' | '+r.cases+' | '+r.rows+' |'),
    '',equivalent?'Тесты 6a, 6b и 6c вернули одинаковый набор строк.':'Тесты 6a, 6b и 6c вернули разные наборы строк.',
    'Метрические записи конкретного типа проверяются по части книги. Ссылки ведут на кадр, начало дела или плёнку. Доступ и наличие записи о человеке не проверялись.',
    '', 'В тесте 3 официальная опись ANRM указывает R-211, оп. 34, строка 141, 1919–1921. Для этой строки адрес FamilySearch не подтверждён. [Опись Хотинского уезда](' + briceni.officialInventory[0]?.source + ')',
    '','## Примеры архивных шифров','',...examples,'',
    'Полная выдача с архивными реквизитами и ссылками сохранена в archive-search-results.json.',
  ].join('\n'));
  console.log(JSON.stringify({counts:results.map(r=>[r.label,r.cases,r.rows]),equivalent,official:briceni.officialInventory,parish:linkedParish.officialInventory}));
  if (!equivalent || results.some((r,i)=>i===2||i>=8 ? r.cases!==0 : r.cases<=0)) process.exitCode=1;
} finally {a.close();}
