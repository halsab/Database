import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { bookFromVault, dictionaryFromTsv } from './content.mjs';

const original = async (name) =>
  JSON.parse(await readFile(new URL('../' + name + '.json', import.meta.url), 'utf8'));

test('migrated chapters preserve every nested entry, optional field, Unicode string and order', async () => {
  const decoded = await bookFromVault(new URL('../source/book/', import.meta.url));
  assert.deepEqual(decoded, (await original('book')).content);
});

test('dictionary preserves every variant, duplicate, space and original Unicode form', async () => {
  const tsv = await readFile(new URL('../source/dictionary.tsv', import.meta.url), 'utf8');
  assert.deepEqual(dictionaryFromTsv(tsv), (await original('dictionary')).content);
  const input = 'tatar\toldTatar\nигълан\t\\sا\\s\\t\\n\\\\\nигълан\tا\n';
  assert.deepEqual(dictionaryFromTsv(input), [
    { tatar: 'игълан', oldTatar: ' ا \t\n\\' },
    { tatar: 'игълан', oldTatar: 'ا' },
  ]);
});

test('bad TSV is rejected instead of trimming or ignoring changed fields', () => {
  for (const row of ['word\t ', 'word\ta\tb', 'word\t\\x', 'word\ta\\']) {
    assert.throws(() => dictionaryFromTsv('tatar\toldTatar\n' + row + '\n'), /dictionary\.tsv:2/);
  }
});

test('a joined block keeps heading without invented empty arrays or fields', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'tatarbook-markdown-'));
  t.after(() => import('node:fs/promises').then(({ rm }) => rm(dir, { recursive: true, force: true })));
  await writeFile(join(dir, 'index.md'), '# Оглавление\n- [Глава](chapter.md)\n');
  await writeFile(join(dir, 'chapter.md'), '# Глава\n<!-- tatarbook:id l1 -->\n\n<!-- tatarbook:entry b1 -->\n<!-- tatarbook:text -->\n## Заголовок\n<!-- tatarbook:hTable -->\n~~~tsv\nا\nب\tБ\n~~~\n');
  assert.deepEqual(await bookFromVault(dir), [
    { id: 'l1', kind: 'chapter', title: 'Глава', contents: [{ id: 'b1', kind: 'block', text: { title: 'Заголовок' }, hTable: [{ head: 'ا' }, { head: 'ب', rows: ['Б'] }] }] },
  ]);
  await writeFile(join(dir, 'chapter.md'), '# Глава\n<!-- tatarbook:id l1 -->\n\n<!-- tatarbook:entry b1 -->\n<!-- tatarbook:unknown -->\nПока не поддерживается\n');
  await assert.rejects(() => bookFromVault(dir), /блок должен начинаться/);
  await writeFile(join(dir, 'index.md'), '# Оглавление\n- [Глава](../chapter.md)\n');
  await assert.rejects(() => bookFromVault(dir), /локальная ссылка/);
});

test('generator preview emits the same data but never updates active distribution files', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'tatarbook-preview-'));
  t.after(() => import('node:fs/promises').then(({ rm }) => rm(dir, { recursive: true, force: true })));
  const out = join(dir, 'preview');
  const cli = new URL('./generate.mjs', import.meta.url);
  const liveNames = ['book', 'dictionary', 'manifest', 'test'];
  const live = (name) => readFile(new URL('../' + name + '.json', import.meta.url));
  const before = await Promise.all(liveNames.map(live));
  execFileSync(process.execPath, [fileURLToPath(cli), '--out', out]);
  for (const [i, name] of liveNames.entries()) assert.deepEqual(await live(name), before[i]);
  for (const name of ['book', 'dictionary', 'test', 'manifest']) {
    assert.deepEqual(JSON.parse(await readFile(join(out, name + '.json'), 'utf8')), await original(name));
  }
  assert.throws(() => execFileSync(process.execPath, [fileURLToPath(cli), '--out', out], { stdio: 'pipe' }));
});

test('dictionary accepts optional Russian glosses without changing existing wire fields', () => {
  const input = 'tatar\toldTatar\tru\r\nигълан\t\\sاِعلان\t["объявление","извещение"]\r\nкүңел\tكوڭل\tnull\r\nигълан\tاِعلان\t["объявление"]\r\n';
  assert.deepEqual(dictionaryFromTsv(input), [
    {tatar: 'игълан', oldTatar: ' اِعلان', ru: ['объявление', 'извещение']},
    {tatar: 'күңел', oldTatar: 'كوڭل'},
    {tatar: 'игълан', oldTatar: 'اِعلان', ru: ['объявление']},
  ]);
  assert.equal(Object.hasOwn(dictionaryFromTsv(input)[1], 'ru'), false);
});

test('dictionary rejects malformed, ambiguous or control-bearing Russian cells', () => {
  for (const cell of ['[]', '"мир"', '[23]', '[""]', '["мир "]', '["world"]',
    '["мир","Мир"]', '["мир\\tозеро"]', '["мир\\u202e"]', '["мир\\ud800"]', '{not json}']) {
    assert.throws(() => dictionaryFromTsv('tatar\toldTatar\tru\nсүз\tسوز\t' + cell + '\n'), /dictionary\.tsv:2.*ru/);
  }
  assert.throws(() => dictionaryFromTsv('tatar\toldTatar\tru\nсүз\tسوز\n'), /dictionary\.tsv:2/);
});

test('optional explanationRu adds a separate property and preserves legacy and ordinary rows', () => {
  const header = 'tatar\toldTatar\tru\texplanationRu\r\n';
  const row = 'сүз\tسوز\t["слово","речь"]';
  const ordinary = 'көн\tكون\tnull';
  const explanation = 'Значение зависит от контекста.';
  assert.deepEqual(dictionaryFromTsv(header + row + '\t' + explanation + '\r\n' + ordinary + '\t\r\n' + row), [
    {tatar: 'сүз', oldTatar: 'سوز', ru: ['слово','речь'], explanationRu: explanation},
    {tatar: 'көн', oldTatar: 'كون'},
    {tatar: 'сүз', oldTatar: 'سوز', ru: ['слово','речь']},
  ]);
  assert.equal(dictionaryFromTsv(header + row + '\t' + 'я'.repeat(420))[0].explanationRu.length, 420);
});

test('explanationRu rejects missing glosses, invalid text and unexpected columns', () => {
  const header = 'tatar\toldTatar\tru\texplanationRu\n';
  for (const [gloss, explanation] of [
    ['null', 'Пояснение'], ['', 'Пояснение'], ['["слово"]', 'null'],
    ['["слово"]', 'new'], ['["слово"]', ' Текст'], ['["слово"]', 'Текст '],
    ['["слово"]', 'Т\u200bекст'], ['["слово"]', 'Т\u0000екст'],
    ['["слово"]', 'Текст\u2028строка'], ['["слово"]', 'я'.repeat(421)],
  ]) {
    assert.throws(() => dictionaryFromTsv(header + 'сүз\tسوز\t' + gloss + '\t' + explanation), /dictionary\.tsv:2.*explanationRu/);
  }
  for (const wrong of [
    header + 'сүз\tسوز',
    header + 'сүз\tسوز\tnull\t\t',
    'tatar\toldTatar\tru\nсүз\tسوز\t["слово"]\tТекст',
  ]) assert.throws(() => dictionaryFromTsv(wrong), /dictionary\.tsv:2/);
});

test('Tatar explanations are optional and independent of Russian translations', () => {
  const h = 'tatar\toldTatar\tru\texplanationTt\n';
  const tt = 'Сөйләүдә затны яки әйберне күрсәтә.';
  assert.deepEqual(dictionaryFromTsv(h + 'сүз\tسوز\t["слово"]\t' + tt + '\nбаш\tباش\tnull\t' + tt + '\nисем\tاسم\tnull\n'), [
    {tatar: 'сүз', oldTatar: 'سوز', ru: ['слово'], explanationTt: tt},
    {tatar: 'баш', oldTatar: 'باش', explanationTt: tt},
    {tatar: 'исем', oldTatar: 'اسم'},
  ]);
  assert.throws(() => dictionaryFromTsv(h + 'сүз\tسوز\tnull\t ' + tt), /explanationTt/);
  assert.throws(() => dictionaryFromTsv(h + 'сүз\tسوز\tnull\tLatin only'), /explanationTt/);
  assert.throws(() => dictionaryFromTsv(h + 'сүз\tسوز\tnull\t' + 'җ'.repeat(421)), /explanationTt/);
});

test('optional readingTt under the historical spelling preserves every legacy field and row shape', () => {
  const h = 'tatar\toldTatar\tru\texplanationTt\treadingTt\n';
  const explanation = 'Кеше туплаган мәгълүмат.';
  assert.deepEqual(dictionaryFromTsv(h +
    'белем\tعِلْم\t["знание"]\t' + explanation + '\tгыйлем\n' +
    'тереклек суы\tآب حيات\tnull\t\tаб-и хәят\n' +
    'мәчет\tمسجد\t["мечеть"]\n' +
    'сүз\tسوز\tnull\t' + explanation + '\n' +
    'исем\tاسم\tnull\t\t\n'), [
      {tatar: 'белем', oldTatar: 'عِلْم', ru: ['знание'], explanationTt: explanation, readingTt: 'гыйлем'},
      {tatar: 'тереклек суы', oldTatar: 'آب حيات', readingTt: 'аб-и хәят'},
      {tatar: 'мәчет', oldTatar: 'مسجد', ru: ['мечеть']},
      {tatar: 'сүз', oldTatar: 'سوز', explanationTt: explanation},
      {tatar: 'исем', oldTatar: 'اسم'},
  ]);
});

test('readingTt rejects brackets, non-Cyrillic text, controls and unexpected columns', () => {
  const h = 'tatar\toldTatar\tru\texplanationTt\treadingTt\n';
  const row = 'белем\tعلم\tnull\t\t';
  for (const cell of ['[гыйлем]', 'ilm', 'علم', 'гыйлем2', 'гыйлемَ', ' гыйлем', 'гыйлем ',
    'гый\u202eлем', 'гый\u200bлем', 'гый\u0000лем', 'гыйлем\u2028сүз', 'я'.repeat(181)]) {
    assert.throws(() => dictionaryFromTsv(h + row + cell), /dictionary\.tsv:2.*readingTt/);
  }
  assert.throws(() => dictionaryFromTsv(h + row + 'гыйлем\t'), /dictionary\.tsv:2/);
  assert.throws(() => dictionaryFromTsv('tatar\toldTatar\tru\texplanationTt\n' + row + 'гыйлем'), /dictionary\.tsv:2/);
  assert.throws(() => dictionaryFromTsv('tatar\toldTatar\tru\treadingTt\n' + row + 'гыйлем'), /Словарь/);
});

test('reading roles survive compilation and reject typos or empty lessons', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'tatarbook-role-'));
  t.after(() => import('node:fs/promises').then(({rm}) => rm(dir, {recursive:true, force:true})));
  await writeFile(join(dir,'index.md'), '# Index\n- [A](a.md)\n');
  const chapter = '# A\n<!-- tatarbook:id l1 -->\n';
  const block = '<!-- tatarbook:entry b1 -->\n<!-- tatarbook:text -->\nExample\n';
  for (const role of ['answer','section','lesson','practice','reading','reference','invalid']) {
    await writeFile(join(dir,'a.md'), chapter + '<!-- tatarbook:role '+role+' -->\n' + block);
    if (role === 'invalid') await assert.rejects(bookFromVault(dir));
    else assert.equal((await bookFromVault(dir))[0].role, role);
  }
  await writeFile(join(dir,'a.md'), chapter + '<!-- tatarbook:role lesson -->\n<!-- tatarbook:entry -->\n<!-- tatarbook:child -->\n- [B](b.md)\n');
  await writeFile(join(dir,'b.md'), '# B\n<!-- tatarbook:id l2 -->\n' + block);
  await assert.rejects(bookFromVault(dir), /нет материала/);
});

test('reveal metadata is explicit, typed, and preserves all authored block payloads', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'tatarbook-reveal-'));
  t.after(() => import('node:fs/promises').then(({ rm }) => rm(dir, { recursive: true, force: true })));
  await writeFile(join(dir, 'index.md'), '# Оглавление\n- [Глава](chapter.md)\n');
  const chapter = '# Глава\n<!-- tatarbook:id l1 -->\n<!-- tatarbook:role reading -->\n\n<!-- tatarbook:entry b1 -->\n<!-- tatarbook:text -->\n## Иске имля\n\n<!-- tatarbook:style-arabic -->\n\nا\n\n';
  const helpers = ['answer', 'translation', 'hint'];
  const tail = helpers.map((kind, i) => '<!-- tatarbook:entry b' + (i + 2) + ' -->\n<!-- tatarbook:reveal ' + kind + ' -->\n<!-- tatarbook:text -->\n## Заголовок\n\nТекст\n').join('\n');
  await writeFile(join(dir, 'chapter.md'), chapter + tail);
  const [book] = await bookFromVault(dir);
  assert.deepEqual(book.contents.slice(1).map(block => [block.reveal, block.text]), helpers.map(kind => [kind, { title: 'Заголовок', texts: ['Текст'] }]));
  for (const bad of [tail.replace('reveal answer', 'reveal typo'), tail.replace('reveal answer -->', 'reveal answer -->\n<!-- tatarbook:reveal hint -->')]) {
    await writeFile(join(dir, 'chapter.md'), chapter + bad);
    await assert.rejects(() => bookFromVault(dir), /reveal/);
  }
  const real = await original('book');
  const marks = [];
  function visit(nodes) {
    for (const node of nodes) {
      if (node.reveal) marks.push(node.id);
      if (node.contents) visit(node.contents);
    }
  }
  visit(real.content);
  assert.deepEqual(marks, Array.from({ length: 22 }, (_, i) => 'b' + String(201 + 2 * i).padStart(4, '0')));
});
