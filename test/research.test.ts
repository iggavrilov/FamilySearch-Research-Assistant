import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { citation, plan, score } from '../src/research.ts';
import { Store } from '../src/store.ts';
import { analyze, ocrFacts, visionResult } from '../src/analyze.ts';
import { examinePage, normalizeTranscript, scanBook } from '../src/book.ts';
import { privatePath } from '../src/local-path.ts';

const criteria = { given: 'Иван', surname: 'Петров', place: 'Кишинёв', birthYear: 1884,
  from: 1883, to: 1885, mother: 'Мария Петрова', religion: 'православие' };
const record = { title: 'Запись о крещении', url: 'https://www.familysearch.org/ark:/61903/1:1:TEST',
  citation: 'Приходская книга', collection: 'Коллекция 10', film: '123', dgs: '000456', page: '12 об.', image: '27',
  given: 'Ion', surname: 'Петровъ', birthYear: 1884, eventYear: 1884, place: 'Chișinău', mother: 'Мария Петрова' };

test('варианты, типы поисковых полей и противоречия', () => {
  const result = plan(criteria);
  assert.ok(result.given.includes('Іоаннъ'));
  assert.ok(result.surname.includes('petrov'));
  assert.ok(result.place.includes('Chișinău'));
  assert.equal(Object.keys(result.routes).length, 5);
  assert.throws(() => plan({ ...criteria, from: 1900 }), /позже/);
  assert.equal(score(criteria, citation(record)).level, 'сильный кандидат');
  assert.ok(score(criteria, citation({ ...record, birthYear: 1900 })).points < 70);
  assert.equal(score(criteria, citation({ title: 'Книга', dgs: '0001' })).points, 0);
  assert.throws(() => citation({ title: 'X', url: 'https://example.org/?access_token=secret' }), /авторизации/);
  assert.equal(plan({ ...criteria, religion: 'иудейское' }).collections[0].id, '771676');
  assert.equal(plan({ ...criteria, place: 'Бельцы', religion: 'иудейское' }).collections.some(item => item.id === '771676'), false);
  assert.equal(plan({ ...criteria, event: 'ревизские сказки' }).collections[0].id, '1985804');
  assert.throws(() => privatePath(join(tmpdir(), 'OneDrive - Jakala SpA', 'private')), /вне OneDrive/);
  const page = examinePage('1884 года. О родившихся\nІоаннъ Петровъ,\nПетровъ [неразборчиво]', criteria);
  assert.deepEqual(page.years, ['1884']);
  assert.equal(page.types[0].kind, 'рождение');
  assert.deepEqual(page.candidates.map(item => item.matched), [['фамилия', 'имя']]);
  assert.equal(normalizeTranscript('Іоаннъ Петровъ,\r\nвѣра и подъём'), 'Иоанн Петров,\nвера и подъём');
});

test('SQLite хранит историю, источники, импорт и отчёт между запусками', async () => {
  const root = await mkdtemp(join(tmpdir(), 'fsra-test-'));
  let store = new Store(root);
  try {
    const { id } = store.create(criteria);
    const other = store.create({ surname: 'Иванов' });
    store.search(id, 'catalog', 'доступ ограничен', 'Проверены листы 1–12');
    assert.throws(() => store.search(id, 'unknown', 'проверено', 'тест'), /раздел/);
    const { seq } = store.source(id, record);
    const file = join(root, 'образец.pdf');
    await writeFile(file, '%PDF-1.4\n');
    await assert.rejects(store.import(other.id, file, seq), /принадлежать/);
    const doc = await store.import(id, file, seq);
    assert.deepEqual(await store.import(id, file, seq), { id: doc.id, existing: true });
    await writeFile(file, 'несовместимый файл');
    await assert.rejects(store.import(id, file), /заголовком/);
    store.add(id, 'analysis', { doc: doc.id, engine: 'Тест', pages: [
      { page: 1, facts: ocrFacts('Имя: Иван\n1884') },
    ] });
    store.db.close();
    store = new Store(root);
    assert.equal(store.documents(id).length, 1);
    const report = store.report(id);
    for (const text of ['История поиска', 'доступ ограничен', '000456', '12 об.', 'источник ' + seq, 'Иван', '1884']) {
      assert.ok(report.includes(text), text);
    }
    assert.doesNotMatch(store.report(other.id), /000456/);
  } finally {
    store.db.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('распознавание сохраняет цитату и отбрасывает непроверяемые извлечения', () => {
  const facts = ocrFacts('Имя: Иван\nДата: 12.03.1884\nМать: [неразборчиво]\nМесто: Бельцы');
  assert.deepEqual(facts.map(fact => fact.value).sort(), ['12.03.1884', 'Бельцы', 'Иван']);
  const result = visionResult({ transcription: 'Отец Иван. Мать [неразборчиво].', facts: [
    { kind: 'родство', value: 'Отец Иван', evidence: 'Отец Иван' },
    { kind: 'имя', value: 'Мария', evidence: 'Мать Мария' },
    { kind: 'имя', value: 'Мать', evidence: 'Мать [неразборчиво]' },
  ] });
  assert.equal(result.facts.length, 1);
  assert.match(result.status, /требуется сверка/);
});

test('Poppler преобразует синтетический PDF, Vision получает PNG и сохраняет страницу', async t => {
  const poppler = process.env.FSRA_PDFTOPPM || 'pdftoppm';
  if (spawnSync(poppler, ['-v']).status !== 0 || spawnSync(process.env.FSRA_PDFINFO || 'pdfinfo', ['-v']).status !== 0) {
    t.skip('pdftoppm или pdfinfo недоступен');
    return;
  }
  const root = await mkdtemp(join(tmpdir(), 'fsra-pdf-test-'));
  try {
    const pdf = join(root, 'sample.pdf');
    const objects = [
      '<< /Type /Catalog /Pages 2 0 R >>',
      '<< /Type /Pages /Count 2 /Kids [3 0 R 5 0 R] >>',
      '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Contents 4 0 R >>',
      '<< /Length 0 >>\nstream\nendstream',
      '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Contents 4 0 R >>',
    ];
    let content = '%PDF-1.4\n';
    const offsets = ['0000000000 65535 f \n'];
    for (const [i, object] of objects.entries()) {
      offsets.push(String(content.length).padStart(10, '0') + ' 00000 n \n');
      content += (i + 1) + ' 0 obj\n' + object + '\nendobj\n';
    }
    const xref = content.length;
    const size = objects.length + 1;
    content += 'xref\n0 ' + size + '\n' + offsets.join('') + 'trailer\n<< /Size ' + size + ' /Root 1 0 R >>\nstartxref\n' + xref + '\n%%EOF\n';
    await writeFile(pdf, content);
    let renderCalls = 0;
    let malformed = false;
    const server = createServer(async (request, response) => {
      response.setHeader('content-type', 'application/json');
      if (request.url === '/api/tags') {
        response.end(JSON.stringify({ models: [{ name: 'fixture:latest', digest: 'a'.repeat(64), size: 1 }] }));
        return;
      }
      assert.equal(request.url, '/api/generate');
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(chunk);
      const body = JSON.parse(Buffer.concat(chunks).toString());
      assert.equal(Buffer.from(body.images[0], 'base64').subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
      if (body.format === undefined) {
        response.end(JSON.stringify({ response: '1884. Крещенъ Іоаннъ Петровъ' }));
        return;
      }
      assert.deepEqual(body.format.required, ['transcription', 'facts']);
      renderCalls++;
      if (renderCalls === 3) {
        response.writeHead(500).end();
        return;
      }
      response.end(JSON.stringify({
        response: malformed ? '{"transcription":"оборванный ответ' : JSON.stringify({ transcription: '1884. Крещенъ Іоаннъ Петровъ', facts: [] }),
      }));
    });
    const listening = once(server, 'listening');
    server.listen(0, '127.0.0.1');
    await listening;
    const originalPort = process.env.FSRA_OLLAMA_PORT;
    process.env.FSRA_OLLAMA_PORT = String((server.address() as { port: number }).port);
    t.after(() => {
      if (originalPort === undefined) delete process.env.FSRA_OLLAMA_PORT;
      else process.env.FSRA_OLLAMA_PORT = originalPort;
      server.close();
    });
    const result = await analyze(pdf, 'vision', { from: 1, to: 1, language: 'eng', model: 'fixture' });
    assert.equal(result.pages[0].page, 1);
    assert.deepEqual(result.pages[0].facts, []);
    assert.equal(renderCalls, 1);
    let store = new Store(root);
    try {
      const { id } = store.create(criteria);
      const document = await store.import(id, pdf);
      const options = { mode: 'vision' as const, model: 'fixture', firstImage: 15 };
      await assert.rejects(scanBook(store, id, document.id, options), /Страница 2/);
      store.db.close();
      store = new Store(root);
      const resumed = await scanBook(store, id, document.id, options);
      assert.deepEqual(resumed, { totalPages: 2, processed: 1, savedPages: 2, nextPage: null, reviewedRanges:[[1,2]], pendingRanges:[] });
      assert.equal(renderCalls, 4);
      assert.match(store.report(id), /изображение 16/);
      assert.match(store.report(id), /Кандидат · фамилия, имя/);
    malformed = true;
    await assert.rejects(scanBook(store, id, document.id, { ...options, from: 2, firstImage: 30 }), /некорректный JSON/);
    const failure = store.entries(id).find(row => row.kind === 'analysis_error');
    assert.equal(failure?.payload.page, 2);
    assert.match(failure?.payload.rawOutput, /оборванный ответ/);
    assert.equal(store.scans(id, document.id).length, 2);
    const plain = await scanBook(store, id, document.id, { ...options, from: 2, textOnly: true });
    assert.deepEqual(plain, { totalPages: 2, processed: 1, savedPages: 1, nextPage: null, reviewedRanges:[[2,2]], pendingRanges:[[1,1]] });
    const transcript = store.scans(id, document.id).find(row => row.settings.textOnly)?.result;
    assert.match(transcript.text, /Іоаннъ Петровъ/);
    assert.match(transcript.normalizedText, /Иоанн Петров/);
    } finally {
      store.db.close();
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('MCP stdio поддерживает инициализацию, уведомление, каталог и вызовы', async () => {
  const root = await mkdtemp(join(tmpdir(), 'fsra-mcp-test-'));
  try {
    const requests = [
      { id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25' } },
      { method: 'notifications/initialized' },
      { id: 2, method: 'tools/list' },
      { id: 3, method: 'tools/call', params: { name: 'plan_search', arguments: criteria } },
      { id: 4, method: 'tools/call', params: { name: 'create_case', arguments: { query: 'Ищу Ивана Петрова', ...criteria } } },
    ];
    const input = requests.map(request => JSON.stringify({ jsonrpc: '2.0', ...request })).join('\n') + '\n';
    const run = (flags: string[]) => {
      const child = spawnSync(process.execPath, [fileURLToPath(new URL('../src/mcp.ts', import.meta.url)), ...flags], {
        input, encoding: 'utf8', env: { ...process.env, FSRA_DATA_DIR: root }, timeout: 10000,
      });
      assert.equal(child.status, 0, child.stderr);
      const responses = child.stdout.trim().split('\n').map(line => JSON.parse(line));
      assert.deepEqual(responses.map(item => item.id), [1, 2, 3, 4]);
      return responses;
    };
    const local = run([]);
    assert.equal(local[0].result.protocolVersion, '2025-11-25');
    for (const name of ['create_case', 'import_document', 'scan_document', 'export_report']) {
      assert.ok(local[1].result.tools.some(tool => tool.name === name));
    }
    assert.match(local[2].result.content[0].text, /Chișinău/);
    assert.ok(JSON.parse(local[3].result.content[0].text).id);
    const remote = run(['--planner-only']);
    assert.equal(remote[1].result.tools.length, 1);
    assert.equal(remote[3].result.isError, true);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
