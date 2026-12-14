import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { extname } from 'node:path';
import { analyze, VisionOutputError } from './analyze.ts';
import type { VisionZone } from './analyze.ts';
import { normalize, plan } from './research.ts';
import type { Store } from './store.ts';

const exec = promisify(execFile);
const labels = {
  'рождение': /(?:рожден|родил|родивш|nascut|naster)/u,
  'крещение': /(?:крещ|крестил|botez)/u,
  'брак': /(?:брако|брак|венчан|венчал|бракосочет|casator|cunun)/u,
  'смерть': /(?:умерш|умер|смерт|погреб|deces|decedat)/u,
  'ревизия': /(?:ревизск|ревизия|перепис|recens)/u,
};
const spelling: Record<string, string> = { 'ѣ': 'е', 'Ѣ': 'Е', 'і': 'и', 'І': 'И', 'ѳ': 'ф', 'Ѳ': 'Ф' };
export function normalizeTranscript(text: string) {
  return text.normalize('NFC').replace(/\r\n?/g, '\n').replace(/[ѣѢіІѳѲ]/gu, letter => spelling[letter])
    .replace(/(\p{L})[ъЪ](?!\p{L})/gu, '$1');
}

export function examinePage(text: string, input: unknown) {
  const query = plan(input);
  const terms = [
    { label: 'фамилия', values: query.surname },
    { label: 'имя', values: query.given },
    { label: 'отчество', values: [query.input.patronymic] },
    { label: 'отец', values: [query.input.father] },
    { label: 'мать', values: [query.input.mother] },
  ].map(item => ({ ...item, values: item.values.map(normalize).filter(Boolean) }));
  const lines = text.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  const types = new Map<string, string>();
  const candidates = [];
  for (const evidence of lines) {
    const normalized = normalize(evidence);
    for (const [kind, regex] of Object.entries(labels)) {
      if (!types.has(kind) && regex.test(normalized)) types.set(kind, evidence.slice(0, 350));
    }
    const matched = terms.filter(term => term.values.some(value => (' ' + normalized + ' ').includes(' ' + value + ' ')))
      .map(term => term.label);
    if (matched.length && candidates.length < 100 && !/[[\]?]/.test(evidence)) candidates.push({ matched, evidence: evidence.slice(0, 350) });
  }
  const heading = normalize(lines.slice(0, 12).join(' '));
  const section = /часть\s+(?:первая|1)|о родивш|nascuti/.test(heading) ? 'рождения' :
    /часть\s+(?:вторая|2)|о бракосоч|casatoriti/.test(heading) ? 'браки' :
    /часть\s+(?:третья|3)|об умерш|decedati/.test(heading) ? 'смерти' : null;
  return {
    section,
    years: [...new Set(text.match(/\b(?:1[5-9]\d{2}|20\d{2})\b/g) ?? [])].slice(0, 30),
    types: Array.from(types, ([kind, evidence]) => ({ kind, evidence })), candidates,
  };
}
export function ranges(present: Set<number>, total: number, wanted: boolean) {
  const result: [number,number][] = [];
  for (let i=1;i<=total;i++) {
    if (present.has(i)!==wanted) continue;
    const last=result.at(-1);
    if (last && last[1]===i-1) last[1]=i;
    else result.push([i,i]);
  }
  return result;
}

async function pageCount(file: string) {
  if (extname(file).toLowerCase() !== '.pdf') return 1;
  try {
    const { stdout } = await exec(process.env.FSRA_PDFINFO || 'pdfinfo', [file], { windowsHide: true, timeout: 15000 });
    const count = Number(/^Pages:\s+(\d+)\s*$/m.exec(stdout)?.[1]);
    if (Number.isSafeInteger(count) && count > 0 && count <= 100000) return count;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw new Error('Для книг PDF нужен pdfinfo из Poppler');
  }
  throw new Error('Не удалось определить количество страниц PDF');
}

export async function scanBook(store: Store, id: string, docId: string, options: {
  mode: 'ocr' | 'vision'; from?: number; limit?: number; language?: string; model?: string; firstImage?: number; textOnly?: boolean; zone?:VisionZone;
}) {
  const path = String(store.document(id, docId).path);
  const input = store.get(id).input;
  const { mode, from = 1, limit = 5, language = 'rus', model, firstImage } = options;
  if (!['ocr', 'vision'].includes(mode) || !Number.isSafeInteger(from) || from < 1 ||
    !Number.isSafeInteger(limit) || limit < 1 || limit > 20 ||
    (firstImage !== undefined && (!Number.isSafeInteger(firstImage) || firstImage < 0 || firstImage > 100000000))) {
    throw new Error('Проверьте движок, первую страницу, лимит (1–20) и номер первого изображения');
  }
  if (/\.tiff?$/i.test(path)) throw new Error('Для последовательного анализа TIFF преобразуйте книгу в PDF');
  const count = await pageCount(path);
  if (from > count) throw new Error('Первая страница находится за пределами документа');
  const settings = JSON.stringify({
    mode, ...(mode === 'ocr' ? { language } : { model, ...(options.textOnly ? { textOnly: true } : {}), zone:options.zone }), firstImage,
  });
  const list = store.db.prepare('SELECT page, payload FROM book_pages WHERE doc_id=? AND settings=? AND page>=? ORDER BY page');
  const existing = new Map(list.all(docId, settings, from).map(row => [Number(row.page), JSON.parse(String(row.payload))]));
  const insert = store.db.prepare('INSERT OR IGNORE INTO book_pages VALUES(?,?,?,?,?)');
  let processed = 0;
  let pageNumber = from;
  while (pageNumber <= count && processed < limit) {
    if (!existing.has(pageNumber)) {
      try {
        const { pages: [result] } = await analyze(path, mode, { from: pageNumber, to: pageNumber, language, model, textOnly: options.textOnly,zone:options.zone });
        const page = { ...result, totalPages:count, normalizedText: normalizeTranscript(result.text), ...examinePage(result.text, input),
          image: firstImage === undefined ? undefined : firstImage + pageNumber - 1 };
        insert.run(docId, settings, pageNumber, JSON.stringify(page), new Date().toISOString());
        processed++;
      } catch (error) {
        if (error instanceof VisionOutputError) {
          store.add(id, 'analysis_error', { doc: docId, page: pageNumber, model, rawOutput: error.rawOutput });
        }
        throw new Error('Страница ' + pageNumber + '. ' + (error as Error).message + '. Ранее обработанные страницы сохранены');
      }
    }
    pageNumber++;
  }
  const rows = list.all(docId, settings, from);
  const present = new Set(rows.map(row => Number(row.page)));
  while (pageNumber <= count && present.has(pageNumber)) pageNumber++;
  const allPages=new Set(list.all(docId,settings,1).map(row=>Number(row.page)));
  return { totalPages: count, processed, savedPages: rows.length, nextPage: pageNumber <= count ? pageNumber : null,
    reviewedRanges:ranges(allPages,count,true), pendingRanges:ranges(allPages,count,false) };
}
