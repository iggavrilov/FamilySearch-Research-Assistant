import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { data } from './store.ts';
import { privatePath } from './local-path.ts';
import { normalize } from './research.ts';

export const archiveSources = {
  metric: { site: 'https://index-moldova-parish-registers.github.io', fond: '211', collection: '1943763' },
  revision: { site: 'https://index-moldova-revision-lists.github.io', fond: '134', collection: '1985804' },
} as const;
type Kind = keyof typeof archiveSources;
type Row = Record<string, string>;
const names = ['index.jsonl', 'lignes.csv', 'dossiers.csv'] as const;
const adapterVersion = '2';
const placeGroups = [
  { forms: ['Bălți', 'Бельцы', 'Бельц', 'Бельцах', 'Бэлць', 'Beltsy', 'Бѣльцы', 'Belți'], district: 'municipiul Bălți', counties:['Bălți','Iași'] },
  { forms: ['Chișinău', 'Кишинев', 'Кишинёве', 'Кишинева', 'Kishinev', 'Kishinew'], district: 'municipiul Chișinău', counties:['Chișinău'] },
  { forms: ['Bender', 'Бендеры', 'Бендер', 'Tighina'], district: 'municipiul Bender', counties:['Bender','Tighina'] },
  { forms: ['Lipcani', 'Липканы', 'Липканах', 'Липкан', 'Lipkani'], district: 'Briceni', counties:['Hotin'] },
  { forms: ['Briceni', 'Бричаны', 'Бричанах', 'Бричан', 'Brichany'], district: 'Briceni', counties:['Hotin'] },
  { forms: ['Orhei', 'Оргеев', 'Оргееве', 'Оргѣевъ', 'Orgeyev', 'Орхей', 'Orgeev'], district: 'Orhei', counties:['Orhei'] },
];
const typeRules = {
  birth: /родив|рожд|крещ|birth|bapt|naster|nascut|botez/u,
  marriage: /брак|венча|marri|casator|cunun/u,
  death: /смерт|умерш|погреб|death|burial|deces|deced/u,
  revision: /ревиз|catagraf|revision|poll tax/u,
};
const officialInventory = [
  { aliases:['Briceni','Бричаны','Бричан','Brichany'], locality:'Briceni', county:'Hotin', ref:'R-211-34/141',
    yearFrom:1919,yearTo:1921,religion:'православие',folios:null,parish:null,
    source:'https://arhiva.gov.md/wp-content/uploads/2025/02/F.-211-inv.-34-anii-1911-1923-Hotin.pdf#page=17',
    note:'Cerc 3. В официальном PDF строка 141, 197 листов. Номер DGS и адрес кадра не опубликованы в этой строке.' },
  { aliases:['Slobozia Dumeni','Слободзия Думены'], locality:'Slobozia Dumeni', county:null, ref:'211-1/66',
    yearFrom:1836,yearTo:1836,religion:'православие',folios:'573-580',parish:'Sf. I. Nicolai, Șărbana',
    source:'https://arhiva.gov.md/wp-content/uploads/2022/05/Fond-211-Inventarul-1-Balti.pdf#page=128',
    note:'В описи оба села прямо перечислены в одной строке и одном диапазоне листов. Связь ограничена этим делом и годом.' },
];
const year = (value: string | undefined) => /^\d{4}$/.test(value ?? '') ? Number(value) : null;
const text = (value: string | undefined) => value?.trim() || null;
const pieces = (value: string | undefined) => value?.split(/\s*·\s*/).filter(Boolean) ?? [];
function place(s: string) {
  return normalize(s.replace(/^(?:(?:s|t|or|col|tg|t[îâ]rg|v)\.\s*|(?:satul|ora[șş]ul|t[âî]rgul|c[ăa]tunul|город|село)\s+)+/iu, ''));
}
function spellings(s: string) {
  return [s, s.replace(/\s*\([^)]*\)/gu, ''), ...Array.from(s.matchAll(/\(([^()]+)\)/gu), m => m[1])].map(place).filter(Boolean);
}
function safeUrl(raw: string) {
  const url = new URL(raw);
  if (url.protocol !== 'https:' || !['www.familysearch.org', 'familysearch.org'].includes(url.hostname) ||
      url.username || url.password || url.port || !/^\/(?:ark:\/61903\/|(?:en\/)?search\/(?:film|catalog)\/|(?:en\/)?records\/images\/)/.test(url.pathname)) {
    throw new Error('Неожиданная ссылка FamilySearch в указателе');
  }
  return url.href;
}
function urls(raw?: string) { return pieces(raw).map(safeUrl); }

export function csv(input: string) {
  const parsed: string[][] = [];
  let row: string[] = [];
  let value = '';
  let quoted = false;
  let closed = false;
  for (let i = input.charCodeAt(0) === 0xfeff ? 1 : 0; i < input.length; i++) {
    const ch = input[i];
    if (quoted) {
      if (ch !== '"') value += ch;
      else if (input[i + 1] === '"') { value += '"'; i++; }
      else { quoted = false; closed = true; }
    } else if (ch === ',' || ch === '\r' || ch === '\n') {
      row.push(value);
      value = '';
      closed = false;
      if (ch !== ',') {
        if (ch === '\r' && input[i + 1] === '\n') i++;
        parsed.push(row);
        row = [];
      }
    } else if (ch === '"' && !value && !closed) quoted = true;
    else {
      if (closed || ch === '"') throw new Error('Некорректная CSV-кавычка');
      value += ch;
    }
  }
  if (quoted) throw new Error('Незакрытая CSV-кавычка');
  if (row.length || value || closed) parsed.push([...row, value]);
  const header = parsed.shift() ?? [];
  if (!header.length || new Set(header).size !== header.length) throw new Error('Некорректный заголовок CSV');
  return { header, rows: parsed.map((fields, i): Row => {
    if (fields.length !== header.length) throw new Error('Некорректная длина CSV-строки ' + (i + 2));
    return Object.fromEntries(header.map((key, j) => [key, fields[j]]));
  }) };
}

function validated(kind: Kind, documents: string[]) {
  const [json, lines, cases] = documents;
  const metric = kind === 'metric';
  const id = metric ? 'cote' : 'dosar';
  const village = metric ? 'village_inventory' : 'village';
  const caseCsv = csv(cases);
  const lineCsv = csv(lines);
  const neededCase = metric ? ['inventory', 'file', 'uezd', 'file_start_url', 'film_url'] : ['title_ro', 'county', 'familysearch_url'];
  const neededLine = metric ? ['church', 'view', 'image_url', 'other_spellings'] : ['village_ru', 'county', 'image', 'familysearch_url'];
  if (![id, 'year_from', 'year_to', 'microfilm', ...neededCase].every(k => caseCsv.header.includes(k)) ||
      ![id, village, 'folios', ...neededLine].every(k => lineCsv.header.includes(k))) throw new Error('Изменилась схема ' + kind);
  const map = new Map(caseCsv.rows.map(row => [row[id], row]));
  if (map.size !== caseCsv.rows.length || !map.size) throw new Error('Неполный или дублированный список дел');
  const jsonRows = json.replace(/^\uFEFF/, '').split(/\r?\n/).filter(Boolean).map(line => JSON.parse(line));
  const jsonKeys = new Set(jsonRows.map(row => String(row[id])));
  if (jsonRows.length !== map.size || jsonKeys.size !== map.size || jsonRows.some(row =>
    !map.has(String(row[id])) || !Array.isArray(row.villages) || (metric && !Array.isArray(row.films)))) {
    throw new Error('JSONL и dossiers.csv не согласованы');
  }
  const counts = new Map<string, number>();
  for (const row of lineCsv.rows) {
    if (!map.has(row[id])) throw new Error('Строка с неизвестным делом');
    counts.set(row[id], (counts.get(row[id]) ?? 0) + 1);
  }
  if (!lineCsv.rows.length || jsonRows.some(row => row.villages.length !== (counts.get(String(row[id])) ?? 0))) {
    throw new Error('JSONL и lignes.csv не согласованы по числу строк');
  }
  const columns=metric?['village_inventory','village_film','folios','view','image_url']:
    ['village','village_ru','folios','image','familysearch_url'];
  const rowKey=(key:string,row:Record<string,unknown>)=>JSON.stringify([key,...columns.map(c=>String(row[c]??''))]);
  const rowsByKey=new Map<string,number>();
  for(const row of lineCsv.rows){
    const key=rowKey(row[id],row);
    rowsByKey.set(key,(rowsByKey.get(key)??0)+1);
  }
  for(const item of jsonRows) for(const row of item.villages){
    const key=rowKey(String(item[id]),row);
    const count=rowsByKey.get(key)??0;
    if(!count) throw new Error('JSONL и lignes.csv различаются по топониму, листу или ссылке');
    if(count===1) rowsByKey.delete(key);
    else rowsByKey.set(key,count-1);
  }
  return { cases: map, rows: lineCsv.rows };
}

function fold(filter?: string) { return normalize(filter ?? ''); }
function kindOf(input: unknown): Kind {
  if (input === 'metric' || input === 'revision') return input;
  throw new Error('Укажите metric или revision');
}
function filters(raw: any) {
  const keys = ['locality', 'county', 'district', 'parish', 'religion', 'fond', 'inventory', 'file', 'film', 'dgs'] as const;
  for (const key of keys) if (raw[key] !== undefined && (typeof raw[key] !== 'string' || raw[key].length > 240)) throw new Error('Некорректное поле ' + key);
  for (const key of ['from', 'to', 'limit', 'offset'] as const) {
    if (raw[key] !== undefined && (!Number.isInteger(raw[key]) || raw[key] < (key === 'offset' ? 0 : 1) || raw[key] > 100000 ||
      (['from','to'].includes(key) && raw[key] > 9999))) throw new Error('Некорректное поле ' + key);
  }
  if (raw.from && raw.to && raw.from > raw.to) throw new Error('Некорректный диапазон лет');
  if (raw.event && !Object.hasOwn(typeRules, raw.event)) throw new Error('Укажите birth, marriage, death или revision');
  if (raw.kind !== undefined) kindOf(raw.kind);
  return raw as Partial<Record<typeof keys[number], string>> & { from?: number; to?: number; limit?: number; offset?: number; kind?: Kind; event?: keyof typeof typeRules };
}
export function archiveQuery(raw: any, forced?: Kind) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('Ожидаются критерии поиска');
  if (raw.query !== undefined && (typeof raw.query !== 'string' || raw.query.length > 2000)) throw new Error('Проверьте текст запроса');
  const query = normalize(raw.query ?? '');
  const detected = placeGroups.flatMap(group => group.forms).sort((a, b) => b.length - a.length)
    .find(form => (' ' + query + ' ').includes(' ' + place(form) + ' '));
  const years = Array.from(query.matchAll(/\b(?:1[5-9]\d{2}|20\d{2})\b/g), m => Number(m[0]));
  const event = Object.entries(typeRules).find(([, expr]) => expr.test(query))?.[0];
  const explicit = /(?:^|\s)(?:в|село|села|город|города|in|din|pentru)\s+([\p{L}][\p{L} -]{0,70}?)(?=\s+(?:за|с\s+\d|from|between|intre|in anii)\b|\s+(?:1[5-9]\d{2}|20\d{2})\b|$)/u.exec(query)?.[1];
  if (query && !raw.locality && !detected && !explicit && !raw.county && !raw.district && !raw.file && !raw.dgs && !raw.film) {
    throw new Error('Уточните название в поле locality');
  }
  return filters({ locality: detected ?? explicit, from: years[0], to: years[1] ?? years[0], event,
    ...raw, ...(forced ? { kind: forced } : event === 'revision' && !raw.kind ? {kind:'revision'} : {}) });
}

export class Archive {
  db: DatabaseSync;
  constructor(root = process.env.FSRA_ARCHIVE_DIR || data) {
    const dir = privatePath(root);
    mkdirSync(dir, { recursive: true });
    this.db = new DatabaseSync(privatePath(join(dir, 'archive.sqlite')));
    this.db.exec('PRAGMA busy_timeout=8000; PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON');
    this.db.exec(
      "CREATE TABLE IF NOT EXISTS snapshots(id INTEGER PRIMARY KEY, kind TEXT, version TEXT, imported TEXT, counts TEXT, urls TEXT, UNIQUE(kind,version));" +
      "CREATE TABLE IF NOT EXISTS active(kind TEXT PRIMARY KEY, current INTEGER REFERENCES snapshots, previous INTEGER REFERENCES snapshots);" +
      "CREATE TABLE IF NOT EXISTS archive_docs(id TEXT NOT NULL, snapshot INTEGER NOT NULL REFERENCES snapshots, ref TEXT NOT NULL, kind TEXT NOT NULL, start INTEGER, end INTEGER, doc TEXT NOT NULL, PRIMARY KEY(snapshot,id));" +
      "CREATE TABLE IF NOT EXISTS place_keys(snapshot INTEGER NOT NULL, id TEXT NOT NULL, term TEXT NOT NULL, PRIMARY KEY(snapshot,term,id), FOREIGN KEY(snapshot,id) REFERENCES archive_docs(snapshot,id));" +
      "CREATE INDEX IF NOT EXISTS archive_ref ON archive_docs(snapshot,ref); CREATE INDEX IF NOT EXISTS archive_term ON place_keys(term,snapshot);"
    );
  }
  close() { this.db.close(); }
  import(kind: Kind, input: Buffer[]) {
    const src = archiveSources[kindOf(kind)];
    if (input.length !== 3 || input.some(file => !file.length || file.length > 64 * 1024 * 1024)) throw new Error('Некорректный размер набора');
    const hashes = input.map(file => createHash('sha256').update(file).digest('hex'));
    const version = createHash('sha256').update(adapterVersion+'\n'+hashes.join('\n')).digest('hex');
    const parsed = validated(kind, input.map(file => new TextDecoder('utf-8', {fatal:true}).decode(file)));
    const insert = this.db.prepare('INSERT OR IGNORE INTO archive_docs VALUES(?,?,?,?,?,?,?)');
    const addKey = this.db.prepare('INSERT OR IGNORE INTO place_keys VALUES(?,?,?)');
    const set = this.db.prepare('INSERT INTO active VALUES(?,?,NULL) ON CONFLICT(kind) DO UPDATE SET previous=active.current,current=excluded.current WHERE active.current<>excluded.current');
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const existing = this.db.prepare('SELECT id FROM snapshots WHERE kind=? AND version=?').get(kind, version);
      if (existing) {
        set.run(kind, existing.id);
      } else {
        const id = Number(this.db.prepare('INSERT INTO snapshots(kind,version,imported,counts,urls) VALUES(?,?,?,?,?)')
          .run(kind, version, new Date().toISOString(), '{}', JSON.stringify(names.map((name,i) => ({ url: src.site+'/data/'+name, sha256:hashes[i] })))).lastInsertRowid);
        const metric = kind === 'metric';
        const seen = new Set<string>();
        let count = 0;
        for (const r of parsed.rows) {
          const key = metric ? r.cote : r.dosar;
          seen.add(key);
          const c = parsed.cases.get(key)!;
          const locality = text(metric ? r.village_inventory || r.village_film : r.village || r.village_ru);
          const historical = metric ? r.village_film : r.village_ru;
          const aliases = [locality, historical, ...(r.other_spellings?.split(/\s*\|\s*/) ?? [])].filter(Boolean);
          const county = text(metric ? r.uezd || c.uezd : r.county || c.county);
          const countyScope = metric ? 'inventory' : r.county ? 'locality_line' : county ? 'archival_file' : null;
          const direct = urls(metric ? r.image_url : r.familysearch_url);
          const start = urls(metric ? c.file_start_url : c.familysearch_url);
          const reels = urls(metric ? r.film_url || c.film_url : undefined);
          const number = metric ? r.view : r.image;
          const dgs = metric ? reels.flatMap(u => /\/search\/film\/(\d+)$/.exec(new URL(u).pathname)?.[1] ?? []) : pieces(r.microfilm || c.microfilm);
          const from = year(r.year_from || c.year_from);
          const to = year(r.year_to || c.year_to);
          if (from && to && from > to) throw new Error('Обратный интервал в деле ' + key);
          const doc = { archive:'ANRM', ref: metric ? key : '134-2/' + key,
            fond:src.fond, inventory:metric ? r.inventory : '2', file:metric ? r.file : r.dosar,
            locality, historical:text(historical), county, countyScope, parish:text(r.church), title:text(c.title_ro),
            religion: /rabinat/i.test(r.church ?? '') ? 'иудаизм' : null, docType:metric ? 'Метрическая книга' : 'Ревизские материалы',
            yearFrom:from, yearTo:to, folios:text(r.folios), image:/^\d+$/.test(number ?? '') ? Number(number) : null,
            inventoryPage:text(c.inventory_page), volume:text(r.volume), imageRange:text(r.image_range || c.image_range),
            film:metric ? pieces(r.microfilm || c.microfilm) : [], dgs:[...new Set(dgs)], links: direct.length ? direct : start.length ? start : reels,
            linkScope: direct.length ? 'locality_image' : start.length ? 'file_or_reel_start' : reels.length ? 'reel' : 'missing',
            access: direct.length || start.length || reels.length ? 'requires_manual_verification' : 'link_not_indexed',
            source:src.site+'/ru.html', aliases, sourceConfidence:text(r.confidence || c.confidence) };
          const identity = createHash('sha256').update(JSON.stringify(doc)).digest('hex').slice(0,24);
          count += Number(insert.run(identity,id,doc.ref,kind,from,to,JSON.stringify(doc)).changes);
          for (const term of new Set(aliases.flatMap(spellings))) addKey.run(id,identity,term);
        }
        for (const [key, c] of parsed.cases) {
          if (seen.has(key)) continue;
          const ref = metric ? key : '134-2/' + key;
          const links = urls(metric ? c.file_start_url || c.film_url : c.familysearch_url);
          const doc = { archive:'ANRM', ref, fond:src.fond, inventory:metric ? c.inventory : '2', file:metric ? c.file : key,
            locality:null,historical:null,county:text(c.uezd || c.county),parish:null,religion:null,title:text(c.title_ro),
            docType:metric ? 'Метрическая книга' : 'Ревизские материалы', yearFrom:year(c.year_from),yearTo:year(c.year_to),
            folios:null,image:null,film:metric ? pieces(c.microfilm) : [],dgs:metric ? [] : pieces(c.microfilm),links,
            linkScope:links.length?'file_or_reel_start':'missing',access:links.length?'requires_manual_verification':'link_not_indexed',source:src.site+'/ru.html',aliases:[] };
          insert.run('case:'+ref,id,ref,kind,doc.yearFrom,doc.yearTo,JSON.stringify(doc));
        }
        this.db.prepare('UPDATE snapshots SET counts=? WHERE id=?').run(JSON.stringify({
          cases:parsed.cases.size, inventoryRows:parsed.rows.length, storedLocalityRows:count, fileOnlyRows:parsed.cases.size-seen.size,
        }),id);
        set.run(kind,id);
      }
      this.db.exec('COMMIT');
    } catch(error) { this.db.exec('ROLLBACK'); throw error; }
    return this.coverage(kind);
  }
  async update(kind: Kind, folder?: string) {
    kindOf(kind);
    const files = folder ? names.map(name => readFileSync(privatePath(join(folder,name)))) :
      await Promise.all(names.map(async name => {
        const response = await fetch(archiveSources[kind].site+'/data/'+name,{ redirect:'error', signal:AbortSignal.timeout(120000) });
        if (!response.ok || !response.body) throw new Error('Ошибка загрузки '+name+' HTTP '+response.status);
        const chunks: Buffer[] = [];
        let bytes = 0;
        for await (const chunk of response.body) {
          bytes += chunk.length;
          if (bytes > 64 * 1024 * 1024) throw new Error('Превышен размер '+name);
          chunks.push(Buffer.from(chunk));
        }
        return Buffer.concat(chunks);
      }));
    return this.import(kind,files);
  }
  rollback(kind: Kind) {
    if (!this.db.prepare('UPDATE active SET current=previous,previous=current WHERE kind=? AND previous IS NOT NULL').run(kindOf(kind)).changes) {
      throw new Error('Предыдущая версия отсутствует');
    }
    return this.coverage(kind);
  }
  coverage(kind?: Kind) {
    if (kind !== undefined) kindOf(kind);
    return this.db.prepare('SELECT s.*, p.version AS previousVersion FROM active a JOIN snapshots s ON s.id=a.current LEFT JOIN snapshots p ON p.id=a.previous WHERE (? IS NULL OR a.kind=?) ORDER BY a.kind')
      .all(kind ?? null,kind ?? null).map(r => ({ ...r, counts:JSON.parse(String(r.counts)), urls:JSON.parse(String(r.urls)), license:'CC0-1.0' }));
  }
  search(raw: unknown, forced?: Kind) {
    const f = archiveQuery(raw,forced);
    const group = placeGroups.find(g => g.forms.some(form => place(form) === place(f.locality ?? '')));
    const districtGroups = placeGroups.filter(g=>f.district && fold(g.district)===fold(f.district));
    const keys = f.locality ? [...new Set((group?.forms ?? [f.locality]).map(place).filter(Boolean))] :
      [...new Set(districtGroups.flatMap(g=>g.forms.map(place)))];
    if (f.locality && !keys.length) throw new Error('Укажите название населённого пункта');
    if (f.district && !districtGroups.length) throw new Error('Современный район отсутствует в локальном словаре');
    if (!f.locality && !f.fond && !f.inventory && !f.file && !f.film && !f.dgs && !f.county && !f.parish && !f.religion &&
        !(f.from || f.to) && (raw as any)?.query) throw new Error('Уточните населённый пункт в поле locality или укажите годы');
    const conditions = ['(? IS NULL OR d.kind=?)'];
    const params: (string|number|null)[] = [f.kind ?? null,f.kind ?? null];
    if (keys.length) {
      conditions.push('EXISTS (SELECT 1 FROM place_keys k WHERE k.snapshot=d.snapshot AND k.id=d.id AND k.term IN ('+keys.map(()=>'?').join(',')+'))');
      params.push(...keys);
    }
    const rows = this.db.prepare('SELECT d.id,d.kind,d.doc,s.version FROM archive_docs d JOIN active a ON a.current=d.snapshot JOIN snapshots s ON s.id=d.snapshot WHERE '+conditions.join(' AND ')+' ORDER BY d.ref,d.id').all(...params);
    const available = this.coverage(f.kind);
    const matches = rows.flatMap(r => {
      const doc = JSON.parse(String(r.doc));
      const mapped = (group ? [group] : districtGroups).find(g =>
        g.forms.some(n=>(doc.aliases as string[]).flatMap(spellings).includes(place(n))) &&
        g.counties.some(n=>fold(n)===fold(doc.county)));
      if (f.district && fold(mapped?.district) !== fold(f.district)) return [];
      if (f.county && fold(doc.county) !== fold(f.county) && !placeGroups.some(g => g.forms.some(n => place(n) === place(f.county!)) && g.forms.some(n => place(n) === place(doc.county ?? '')))) return [];
      if (f.parish && !fold(doc.parish).includes(fold(f.parish))) return [];
      if (f.religion && !fold(doc.religion).includes(fold(f.religion))) return [];
      if (f.fond && f.fond !== doc.fond || f.inventory && f.inventory !== doc.inventory || f.file && f.file !== doc.file) return [];
      if (f.film && !doc.film.includes(f.film) || f.dgs && !doc.dgs.some((n:string) => n.replace(/^0+/,'') === f.dgs!.replace(/^0+/,''))) return [];
      if (f.from && (doc.yearTo === null || doc.yearTo < f.from) || f.to && (doc.yearFrom === null || doc.yearFrom > f.to)) return [];
      const knownYear = doc.yearFrom !== null && doc.yearTo !== null;
      const knownEvent = f.event === 'revision' && r.kind === 'revision' ||
        r.kind === 'metric' && f.event && f.event !== 'revision' && typeRules[f.event].test(fold(doc.title));
      if (f.event && (f.event === 'revision') !== (r.kind === 'revision')) return [];
      const eventStatus = f.event ? knownEvent ? 'indicated_by_index' : 'check_book_section' : 'not_requested';
      const localityStatus = f.locality && spellings(doc.locality ?? '').includes(place(f.locality)) ? 'exact_inventory_spelling'
        : f.locality ? 'variant' : 'not_requested';
      const score = (localityStatus === 'exact_inventory_spelling' ? 50 : f.locality ? 42 : 0) + (knownYear && (f.from || f.to) ? 25 : 0) +
        (knownEvent ? 15 : 0) + (doc.linkScope === 'locality_image' ? 10 : 0);
      return [{id:r.id,kind:r.kind,version:r.version,...doc,modernDistrict:mapped?.district ?? null,eventStatus,localityStatus,score}];
    }).sort((a,b) => b.score-a.score || a.ref.localeCompare(b.ref,'en',{numeric:true}));
    const offset = f.offset ?? 0;
    const limit = Math.min(f.limit ?? 15,100);
    return { criteria:f, cases:new Set(matches.map(r=>r.ref)).size, rows:matches.length,
      status:available.length === 0 ? 'index_not_imported' : matches.length ? 'found_in_index' : 'no_matching_index_rows',
      nextOffset:offset+limit<matches.length?offset+limit:null, results:matches.slice(offset,offset+limit) };
  }
  link(id: string) {
    if (typeof id !== 'string' || !/^(?:[a-f0-9]{24}|case:\d+-[\w/.-]+)$/.test(id)) throw new Error('Укажите ID из результата поиска');
    const r = this.db.prepare('SELECT d.doc,s.version FROM archive_docs d JOIN active a ON a.current=d.snapshot JOIN snapshots s ON s.id=d.snapshot WHERE d.id=?').get(id);
    if (!r) throw new Error('Дело не найдено в активном указателе');
    const {ref, links, linkScope, access, source} = JSON.parse(String(r.doc));
    return {ref,links,linkScope,access,source,version:r.version};
  }
  places(query: unknown) {
    const result = this.search({ ...(query as object), limit:100 });
    const combinations = new Map<string, unknown>();
    for (const row of result.results.filter(r => r.locality)) {
      const key = JSON.stringify([row.locality,row.historical,row.county,row.parish]);
      combinations.set(key,{locality:row.locality,historical:row.historical,county:row.county,parish:row.parish,modernDistrict:row.modernDistrict,aliases:row.aliases});
    }
    return {status:result.status,places:[...combinations.values()],nextOffset:result.nextOffset};
  }
  researchPlan(raw: unknown) {
    const search = this.search(raw);
    const f = search.criteria;
    const relationship = search.results.filter(r => r.parish).map(r => ({ locality:r.locality, county:r.county, parish:r.parish,
      ref:r.ref, source:r.source, status:'parish_label_in_inventory' }));
    const anyPeriod = !search.rows && f.locality ? this.search({ locality:f.locality,kind:'metric',county:f.county,limit:10 }) : null;
    const county = f.county ?? anyPeriod?.results.find(r => r.county)?.county;
    const official = f.kind !== 'revision' && f.locality ? officialInventory.filter(entry =>
      entry.aliases.some(alias=>place(alias)===place(f.locality!)) &&
      (!f.county || !entry.county || fold(f.county)===fold(entry.county)) &&
      (!f.from||entry.yearTo>=f.from) && (!f.to||entry.yearFrom<=f.to)).map(({aliases,...entry})=>({
        archive:'ANRM', ...entry, links:[], access:'official_inventory_only', status:entry.parish?'shared_parish_in_documented_file':'official_inventory_match',
      })) : [];
    const hypotheses = !search.rows && county && f.kind !== 'revision' ? this.search({ county,from:f.from,to:f.to,
      kind:'metric',limit:30 }).results.filter(r => r.parish && !spellings(r.locality ?? '').includes(place(f.locality ?? '')))
      .filter((r,i,all) => all.findIndex(x => x.locality === r.locality && x.parish === r.parish) === i).slice(0,8)
      .map(r => ({ locality:r.locality,county:r.county,parish:r.parish,ref:r.ref,links:r.links,status:'same_county_only_unverified' })) : [];
    return { search, officialInventory:official, supportedParishLabels:relationship, otherYears:anyPeriod?.results ?? [], parishHypotheses:hypotheses,
      instructions:['Различайте одноимённые места по уезду, написанию в описи и храму.',
        'Графа прихода в описи относится к указанной строке дела. Связь с соседним селом сверяйте по датированному клировому списку.',
        'Проверьте доступ и часть книги в FamilySearch вручную. Лист оригинала и кадр просмотрщика имеют разную нумерацию.',
        'Отсутствие строки в указателе оставляет открытым вопрос о существовании дела. Записи о людях требуют чтения оригинала.'] };
  }
}
