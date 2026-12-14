import { DatabaseSync } from 'node:sqlite';
import { createHash, randomUUID } from 'node:crypto';
import { copyFileSync, mkdirSync, openSync, readSync, closeSync, statSync, createReadStream } from 'node:fs';
import { basename, extname, join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { citation, plan, score, routes } from './research.ts';
import type { Route } from './research.ts';
import { privatePath } from './local-path.ts';
import { ranges } from './book.ts';

export const data = resolve(process.env.FSRA_DATA_DIR || join(process.env.LOCALAPPDATA || homedir(), 'FamilySearch-Research-Assistant'));
const routeNames = Object.keys(routes);
export const outcomes = ['проверено', 'есть кандидаты', 'не найдено', 'доступ ограничен'] as const;

export class Store {
  db: DatabaseSync;
  root: string;
  constructor(root = data) {
    this.root = privatePath(root);
    mkdirSync(this.root, { recursive: true, mode: 0o700 });
    this.db = new DatabaseSync(privatePath(join(this.root, 'research.sqlite')));
    this.db.exec(`
      PRAGMA busy_timeout=5000;
      PRAGMA journal_mode=WAL;
      PRAGMA foreign_keys=ON;
      CREATE TABLE IF NOT EXISTS cases(id TEXT PRIMARY KEY, created TEXT NOT NULL, input TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS entries (
        seq INTEGER PRIMARY KEY, case_id TEXT NOT NULL REFERENCES cases(id), created TEXT NOT NULL,
        kind TEXT NOT NULL, payload TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS entries_case ON entries(case_id, seq);
      CREATE TABLE IF NOT EXISTS documents(
        id TEXT PRIMARY KEY, case_id TEXT NOT NULL REFERENCES cases(id), filename TEXT NOT NULL,
        path TEXT NOT NULL, hash TEXT NOT NULL, source_seq INTEGER REFERENCES entries(seq),
        created TEXT NOT NULL, UNIQUE(case_id, hash, source_seq)
      );
      CREATE TABLE IF NOT EXISTS book_pages(
        doc_id TEXT NOT NULL REFERENCES documents(id), settings TEXT NOT NULL, page INTEGER NOT NULL,
        payload TEXT NOT NULL, created TEXT NOT NULL, PRIMARY KEY(doc_id, settings, page)
      );
    `);
  }
  create(value: unknown) {
    const search = plan(value);
    const id = randomUUID();
    this.db.prepare('INSERT INTO cases VALUES(?,?,?)').run(id, new Date().toISOString(), JSON.stringify(search.input));
    return { id, ...search };
  }
  get(id: string) {
    const row = this.db.prepare('SELECT * FROM cases WHERE id=?').get(id);
    if (!row) throw new Error('Исследовательское дело не найдено');
    return { id, created: String(row.created), input: JSON.parse(String(row.input)) };
  }
  list() {
    return this.db.prepare('SELECT id, created FROM cases ORDER BY created DESC LIMIT 100').all();
  }
  add(id: string, kind: string, value: unknown) {
    this.get(id);
    return Number(this.db.prepare('INSERT INTO entries(case_id,created,kind,payload) VALUES(?,?,?,?)')
      .run(id, new Date().toISOString(), kind, JSON.stringify(value)).lastInsertRowid);
  }
  search(id: string, route: string, outcome: string, note: string) {
    if (!routeNames.includes(route) || !outcomes.some(item => item === outcome) || !note?.trim() || note.length > 4000) {
      throw new Error('Укажите раздел, допустимый итог и какие критерии, книги или страницы проверены');
    }
    return this.add(id, 'search', { route, outcome, note });
  }
  source(id: string, value: unknown) {
    const record = citation(value);
    const assessment = score(this.get(id).input, record);
    return { seq: this.add(id, 'source', { record, assessment }), assessment };
  }
  entries(id: string) {
    return this.db.prepare('SELECT seq,created,kind,payload FROM entries WHERE case_id=? ORDER BY seq')
      .all(id).map(row => ({ ...row, payload: JSON.parse(String(row.payload)) }));
  }
  documents(id: string) {
    return this.db.prepare('SELECT id,filename,source_seq,created FROM documents WHERE case_id=? ORDER BY created').all(id);
  }
  document(id: string, doc: string) {
    const row = this.db.prepare('SELECT * FROM documents WHERE case_id=? AND id=?').get(id, doc);
    if (!row) throw new Error('Документ в этом деле не найден');
    return row;
  }
  scans(id: string, doc: string) {
    this.document(id, doc);
    return this.db.prepare('SELECT settings, payload, created FROM book_pages WHERE doc_id=? ORDER BY settings,page')
      .all(doc).map(row => ({ settings: JSON.parse(String(row.settings)), result: JSON.parse(String(row.payload)), created: row.created }));
  }
  async import(id: string, file: string, source?: number) {
    this.get(id);
    file = privatePath(file);
    if (source !== undefined && !this.db.prepare("SELECT 1 FROM entries WHERE seq=? AND case_id=? AND kind='source'").get(source, id)) {
      throw new Error('Источник должен принадлежать этому делу');
    }
    const filename = basename(file);
    const ext = extname(filename).toLowerCase();
    const stat = statSync(file);
    if (!stat.isFile() || stat.size > 250 * 1024 * 1024) throw new Error('Нужен файл размером до 250 МиБ');
    const buffer = Buffer.alloc(8);
    const fd = openSync(file, 'r');
    try { readSync(fd, buffer, 0, buffer.length, 0); } finally { closeSync(fd); }
    const magic = buffer.toString('hex');
    const signatures: Record<string, RegExp> = {
      '.pdf': /^255044462d/, '.png': /^89504e470d0a1a0a/, '.jpg': /^ffd8ff/, '.jpeg': /^ffd8ff/,
      '.tif': /^(49492a00|4d4d002a)/, '.tiff': /^(49492a00|4d4d002a)/,
    };
    if (!signatures[ext]?.test(magic)) throw new Error('Поддерживаются PDF, PNG, JPEG и TIFF с корректным заголовком');
    const hash = createHash('sha256');
    for await (const chunk of createReadStream(file)) hash.update(chunk);
    const digest = hash.digest('hex');
    const folder = privatePath(join(this.root, 'documents'));
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    const path = join(folder, digest + ext);
    const doc = randomUUID();
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const existing = this.db.prepare('SELECT id FROM documents WHERE case_id=? AND hash=? AND source_seq IS ?').get(id, digest, source ?? null);
      if (existing) {
        this.db.exec('COMMIT');
        return { id: String(existing.id), existing: true };
      }
      copyFileSync(file, path);
      this.db.prepare('INSERT INTO documents VALUES(?,?,?,?,?,?,?)').run(doc, id, filename, path, digest, source ?? null, new Date().toISOString());
      this.db.exec('COMMIT');
      return { id: doc, existing: false };
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }
  report(id: string) {
    const { input, created } = this.get(id);
    const p = plan(input);
    const lines = [
      '# Генеалогическое исследование', '', 'Дело ' + id + ' · ' + created, '',
      '## Критерии и варианты', '',
      ...Object.entries({ 'Запрос': input.query, 'Имя': p.given.join(', '), 'Фамилия': p.surname.join(', '),
        'Отчество': input.patronymic, 'Место': p.place.join(', '), 'Год рождения': input.birthYear,
        'Период события': [input.from ?? '…', input.to ?? '…'].join('–'), 'Событие': input.event,
        'Вероисповедание': input.religion, 'Отец': input.father, 'Мать': input.mother, 'Родственники': input.relatives.join(', ') })
        .filter(([, value]) => value).map(([label, value]) => '- ' + label + ' — ' + value),
    ];
    const history = this.entries(id);
    lines.push('', '## История поиска', '');
    for (const row of history.filter(row => row.kind === 'search')) {
      lines.push('- ' + row.created + ' · ' + row.payload.route + ' · ' + row.payload.outcome + ' · ' + row.payload.note);
    }
    const unsearched = routeNames.filter(route => !history.some(row => row.kind === 'search' && row.payload.route === route));
    if (unsearched.length) lines.push('- Без отметки о проверке — ' + unsearched.join(', '));
    lines.push('', '## Записи и источники', '');
    const sources = history.filter(row => row.kind === 'source');
    if (!sources.length) lines.push('Источники пока не внесены.');
    for (const row of sources) {
      const { record, assessment } = row.payload;
      lines.push('### ' + row.seq + '. ' + record.title, '', assessment.level + ' · ' + assessment.points + '/100',
        ...assessment.reasons.map(reason => '- ' + reason.field + ' · ' + (reason.match ? 'совпадение' : 'расхождение')));
      const labels = { url: 'Ссылка', originalUrl: 'Оригинал', collection: 'Коллекция', film: 'Плёнка', dgs: 'DGS', page: 'Страница',
        image: 'Изображение', citation: 'Архивная ссылка', given: 'Имя', surname: 'Фамилия', patronymic: 'Отчество',
        birthYear: 'Год рождения', eventYear: 'Год события', place: 'Место', event: 'Событие',
        religion: 'Вероисповедание', father: 'Отец', mother: 'Мать', note: 'Примечание' };
      for (const [key, label] of Object.entries(labels)) {
        if (record[key]) lines.push('- ' + label + ' — ' + record[key]);
      }
      if (record.relatives.length) lines.push('- Родственники — ' + record.relatives.join(', '));
      lines.push('');
    }
    lines.push('## Локальные документы и анализ', '');
    const docs = this.documents(id);
    for (const doc of docs) lines.push('- ' + doc.filename + ' · ' + doc.id + (doc.source_seq ? ' · источник ' + doc.source_seq : ''));
    if (!docs.length) lines.push('Документы пока не импортированы.');
    for (const row of history.filter(row => row.kind === 'analysis')) {
      const { doc, pages, engine } = row.payload;
      lines.push('', '### ' + doc + ' · ' + engine, '');
      for (const page of pages) {
        lines.push('- Страница ' + page.page + ' · ' + (page.status ?? 'требует сверки'));
        for (const fact of page.facts) lines.push('  - ' + fact.kind + ' · ' + fact.value + ' · «' + fact.evidence + '»');
      }
    }
    const pages = this.db.prepare(`SELECT b.doc_id, b.settings, b.payload FROM book_pages b
      JOIN documents d ON d.id=b.doc_id WHERE d.case_id=? ORDER BY b.doc_id,b.settings,b.page`).all(id);
    const coverage = new Map<string,{total:number; pages:Set<number>}>();
    for (const row of pages) {
      const page = JSON.parse(String(row.payload));
      const cfg = JSON.parse(String(row.settings));
      if (page.totalPages) {
        const key = row.doc_id + ' · ' + cfg.mode + (cfg.model ? ' · '+cfg.model : '');
        const entry = coverage.get(key + row.settings) ?? {total:page.totalPages,pages:new Set<number>()};
        entry.pages.add(page.page);
        coverage.set(key + row.settings,entry);
      }
      lines.push('- Документ ' + row.doc_id + ' · ' + cfg.mode + ' · страница ' + page.page +
        (page.image !== undefined ? ' · изображение ' + page.image : '') + ' · ' + page.status);
      if (page.section) lines.push('  - Возможный раздел · ' + page.section);
      for (const year of page.years) lines.push('  - Возможный год · «' + year + '»');
      for (const type of page.types) lines.push('  - Возможный тип · ' + type.kind + ' · «' + type.evidence + '»');
      for (const candidate of page.candidates) lines.push('  - Кандидат · ' + candidate.matched.join(', ') + ' · «' + candidate.evidence + '»');
      for (const fact of page.facts.filter(fact => fact.kind === 'родство')) {
        lines.push('  - Возможное родство · ' + fact.value + ' · «' + fact.evidence + '»');
      }
    }
    for (const [key, value] of coverage) {
      const toText = (items:[number,number][]) => items.map(([a,b])=>a===b?String(a):a+'–'+b).join(', ') || '—';
      lines.push('- Покрытие ' + key + ' · обработано ' + toText(ranges(value.pages,value.total,true)) +
        ' · в очереди ' + toText(ranges(value.pages,value.total,false)) + '. Страницы требуют ручной сверки.');
    }
    lines.push('', '## Ограничения и дальнейшие шаги', '',
      '- Баллы отражают совпадения по описанным полям. Сверьте кандидатов по оригиналу, приходским границам и независимым источникам.',
      '- Проверьте конфессию, соседние приходы и варианты юрисдикции. Для книг без индекса отмечайте просмотренные листы.',
      '- При договорном ограничении уточните условия просмотра у FamilySearch или архива.',
      '- Сверьте распознавание, имена, даты и связи с изображением. Учитывайте календарный стиль и пропуски страниц.', '');
    return lines.join('\n');
  }
}

export function routeUrl(route: string) {
  const collectionRoutes: Record<string, string> = {
    church: 'https://www.familysearch.org/en/search/collection/1943763',
    jewish: 'https://www.familysearch.org/en/search/catalog/771676',
    revision: 'https://www.familysearch.org/en/search/collection/1985804',
  };
  if (Object.hasOwn(collectionRoutes, route)) return collectionRoutes[route];
  if (!routeNames.includes(route)) throw new Error('Неизвестный раздел поиска');
  return routes[route as Route].url;
}
