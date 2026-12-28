import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { bookFromVault, dictionaryFromTsv, dictionaryHeader, testsFromVault } from './content.mjs';

import { readPublished, publishedPath } from './publication.mjs';
const publishedRoot = fileURLToPath(new URL('../', import.meta.url));
const original = async (name) => JSON.parse(await readPublished(publishedRoot, name));

test('migrated chapters preserve every nested entry, optional field, Unicode string and order', async () => {
  const decoded = await bookFromVault(new URL('../source/book/', import.meta.url));
  assert.deepEqual(decoded, (await original('book')).content);
});

test('dictionary preserves every variant, duplicate, space and original Unicode form', async () => {
  const tsv = await readFile(new URL('../source/dictionary.tsv', import.meta.url), 'utf8');
  assert.deepEqual(dictionaryFromTsv(tsv), (await original('dictionary')).content);
  const input = dictionaryHeader + '\nw1\tигълан\t\\sا\\s\\t\\n\\\\\tnull\nw2\tигълан\tا\tnull\n';
  assert.deepEqual(dictionaryFromTsv(input), [
    { id: 'w1', tatar: 'игълан', oldTatar: ' ا \t\n\\' },
    { id: 'w2', tatar: 'игълан', oldTatar: 'ا' },
  ]);
});

test('bad TSV is rejected instead of trimming or ignoring changed fields', () => {
  for (const row of ['w1\tword\t \tnull', 'w1\tword\ta', 'w1\tword\t\\x\tnull', 'w1\tword\ta\\\tnull', '-id\tword\ta\tnull']) {
    assert.throws(() => dictionaryFromTsv(dictionaryHeader + '\n' + row + '\n'), /dictionary\.tsv:2/);
  }
  assert.throws(() => dictionaryFromTsv(dictionaryHeader + '\nw1\tword\ta\tnull\nw1\tword\tb\tnull'), /dictionary\.tsv:3/);
  for (const header of ['tatar\toldTatar', 'id\ttatar\toldTatar\tru\texplanationRu', 'id\ttatar\toldTatar\tru']) {
    assert.throws(() => dictionaryFromTsv(header + '\nw1\tword\ta\tnull'), /Словарь/);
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
  const liveNames = ['book', 'dictionary', 'manifest', 'test', 'library'];
  const live = async (name) => readFile(await publishedPath(publishedRoot, name));
  const before = await Promise.all(liveNames.map(live));
  execFileSync(process.execPath, [fileURLToPath(cli), '--out', out]);
  for (const [i, name] of liveNames.entries()) assert.deepEqual(await live(name), before[i]);
  for (const name of liveNames) {
    assert.deepEqual(await readFile(await publishedPath(out, name)), await live(name));
    assert.deepEqual(JSON.parse(await readPublished(out, name)), await original(name));
  }
  assert.throws(() => execFileSync(process.execPath, [fileURLToPath(cli), '--out', out], { stdio: 'pipe' }));
});

test('canonical dictionary supports all optional fields without changing wire values', () => {
  const h = dictionaryHeader + '\r\n';
  const tt = 'Сөйләүдә затны яки әйберне күрсәтә.';
  assert.deepEqual(dictionaryFromTsv(h +
    'w1\tбелем\tعِلْم\t["знание"]\t' + tt + '\tгыйлем\r\n' +
    'w2\tтереклек суы\tآب حيات\tnull\t\tаб-и хәят\r\n' +
    'w3\tмәчет\tمسجد\t["мечеть"]\r\n' +
    'w4\tсүз\tسوز\tnull\t' + tt + '\r\n' +
    'w5\tисем\tاسم\tnull\t\t\r\n'), [
    {id: 'w1', tatar: 'белем', oldTatar: 'عِلْم', ru: ['знание'], explanationTt: tt, readingTt: 'гыйлем'},
    {id: 'w2', tatar: 'тереклек суы', oldTatar: 'آب حيات', readingTt: 'аб-и хәят'},
    {id: 'w3', tatar: 'мәчет', oldTatar: 'مسجد', ru: ['мечеть']},
    {id: 'w4', tatar: 'сүз', oldTatar: 'سوز', explanationTt: tt},
    {id: 'w5', tatar: 'исем', oldTatar: 'اسم'},
  ]);
});

test('dictionary rejects malformed, ambiguous or control-bearing Russian cells', () => {
  for (const cell of ['[]', '"мир"', '[23]', '[""]', '["мир "]', '["world"]',
    '["мир","Мир"]', '["мир\\tозеро"]', '["мир\\u202e"]', '["мир\\ud800"]', '{not json}']) {
    assert.throws(() => dictionaryFromTsv(dictionaryHeader + '\nw1\tсүз\tسوز\t' + cell + '\n'), /dictionary\.tsv:2.*ru/);
  }
});

test('Tatar explanations reject malformed text but are independent of Russian translations', () => {
  const h = dictionaryHeader + '\nw1\tсүз\tسوز\tnull\t';
  assert.equal(dictionaryFromTsv(h + 'җ'.repeat(420))[0].explanationTt.length, 420);
  for (const cell of ['null', 'Latin only', ' Текст', 'Текст ', 'Т\u200bекст', 'Т\u0000екст',
    'Текст\u2028строка', 'җ'.repeat(421)]) {
    assert.throws(() => dictionaryFromTsv(h + cell), /explanationTt/);
  }
});

test('readingTt rejects brackets, non-Cyrillic text, controls and unexpected columns', () => {
  const h = dictionaryHeader + '\nw1\tбелем\tعلم\tnull\t\t';
  for (const cell of ['[гыйлем]', 'ilm', 'علم', 'гыйлем2', 'гыйлемَ', ' гыйлем', 'гыйлем ',
    'гый\u202eлем', 'гый\u200bлем', 'гый\u0000лем', 'гыйлем\u2028сүз', 'я'.repeat(181)]) {
    assert.throws(() => dictionaryFromTsv(h + cell), /dictionary\.tsv:2.*readingTt/);
  }
  assert.throws(() => dictionaryFromTsv(h + 'гыйлем\t'), /dictionary\.tsv:2/);
});

test('reading roles survive compilation and reject typos or empty lessons', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'tatarbook-role-'));
  t.after(() => import('node:fs/promises').then(({rm}) => rm(dir, {recursive:true, force:true})));
  await writeFile(join(dir,'index.md'), '# Index\n- [A](a.md)\n');
  const chapter = '# A\n<!-- tatarbook:id l1 -->\n';
  const block = '<!-- tatarbook:entry b1 -->\n<!-- tatarbook:text -->\nExample\n';
  for (const role of ['answer','section','lesson','practice','reading','reference','invalid']) {
    await writeFile(join(dir,'a.md'), chapter + '<!-- tatarbook:role '+role+' -->\n' + (role === 'answer' ? '<!-- tatarbook:reveal-for b2 -->\n' : '') + block);
    if (role === 'invalid') await assert.rejects(bookFromVault(dir));
    else assert.equal((await bookFromVault(dir))[0].role, role);
  }
  await writeFile(join(dir,'a.md'), chapter + '<!-- tatarbook:role lesson -->\n<!-- tatarbook:entry -->\n<!-- tatarbook:child -->\n- [B](b.md)\n');
  await writeFile(join(dir,'b.md'), '# B\n<!-- tatarbook:id l2 -->\n' + block);
  await assert.rejects(bookFromVault(dir), /нет материала/);
});

test('reveal metadata explicitly names its target and preserves payloads', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'tatarbook-reveal-'));
  t.after(() => import('node:fs/promises').then(({ rm }) => rm(dir, { recursive: true, force: true })));
  await writeFile(join(dir, 'index.md'), '# Оглавление\n- [Глава](chapter.md)\n');
  const chapter = '# Глава\n<!-- tatarbook:id l1 -->\n<!-- tatarbook:role reading -->\n\n';
  const helpers = ['answer', 'translation', 'hint'];
  const tail = helpers.map((kind, i) => '<!-- tatarbook:entry b' + (i*2+2) + ' -->\n<!-- tatarbook:reveal ' + kind + ' -->\n<!-- tatarbook:reveal-for b' +(i*2+1)+ ' -->\n<!-- tatarbook:text -->\n## Заголовок\n\nТекст\n<!-- tatarbook:entry b'+(i*2+1)+' -->\n<!-- tatarbook:text -->\nЗадание\n').join('');
  await writeFile(join(dir, 'chapter.md'), chapter + tail);
  const [book] = await bookFromVault(dir);
  assert.deepEqual(book.contents.filter(block => block.reveal).map(block => [block.reveal, block.revealFor, block.text]),
    helpers.map((kind,i) => [kind, 'b'+(2*i+1), { title: 'Заголовок', texts: ['Текст'] }]));
  for (const bad of [tail.replace('reveal answer', 'reveal typo'), tail.replace('reveal answer -->', 'reveal answer -->\n<!-- tatarbook:reveal hint -->'),
    tail.replace('<!-- tatarbook:reveal-for b1 -->\n',''),
    tail.replace('reveal-for b1 -->','reveal-for b1 -->\n<!-- tatarbook:reveal-for b3 -->')]) {
    await writeFile(join(dir, 'chapter.md'), chapter + bad);
    await assert.rejects(() => bookFromVault(dir), /reveal/);
  }
});

test('style alone cannot make a readable block or satisfy an authored answer', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'tatarbook-empty-block-'));
  t.after(() => import('node:fs/promises').then(({ rm }) => rm(dir, { recursive: true, force: true })));
  await writeFile(join(dir, 'index.md'), '# Index\n- [A](a.md)\n');
  const chapter = '# A\n<!-- tatarbook:id l1 -->\n';
  await writeFile(join(dir, 'a.md'), chapter + '<!-- tatarbook:entry b1 -->\n<!-- tatarbook:text -->\n<!-- tatarbook:style-arabic -->\n');
  await assert.rejects(() => bookFromVault(dir), /пустой блок/);
  await writeFile(join(dir, 'a.md'), chapter + '<!-- source: укажите издание и страницу или ссылку -->\n<!-- tatarbook:entry b1 -->\n<!-- tatarbook:text -->\nПример\n');
  await assert.rejects(() => bookFromVault(dir), /заполните источник/);
});

test('test sets must not silently disappear into subdirectories', async t => {
  const { mkdir } = await import('node:fs/promises');
  const dir = await mkdtemp(join(tmpdir(), 'tatarbook-test-nested-'));
  t.after(() => import('node:fs/promises').then(({ rm }) => rm(dir, { recursive: true, force: true })));
  await mkdir(join(dir, 'nested'));
  await writeFile(join(dir,'nested','t1.md'), '# Test\n<!-- test t1 -->\n');
  await assert.rejects(() => testsFromVault(dir), /source\/tests/);
});

test('reject malformed or indented option markers rather than silently publishing them as prose', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'tatarbook-quiz-markers-'));
  t.after(() => import('node:fs/promises').then(({rm}) => rm(dir, {recursive:true, force:true})));
  const prefix = '# Test\n<!-- test t1 -->\n<!-- quiz:catalog rules alphabet -->\n\n## q1\n\n<!-- quiz:prompt -->\n<!-- tatarbook:entry q1-prompt -->\n<!-- tatarbook:text -->\nQuestion\n\n<!-- quiz:options -->\n';
  for (const body of [
    '- [X] <!-- a0 --> Invalid\n\n- [ ] <!-- a1 --> No\n- [x] <!-- a2 --> Yes\n',
    '- [ ] <!-- a1 --> No\n  - [x] <!-- a3 --> Another right\n- [x] <!-- a2 --> Yes\n',
  ]) {
    await writeFile(join(dir,'t1.md'), prefix + body);
    await assert.rejects(testsFromVault(dir), /неверный вопрос|неверный ответ/);
  }
  await writeFile(join(dir,'t1.md'), prefix + '- [ ] <!-- a1 --> First line\n  continuation\n- [x] <!-- a2 --> Yes\n');
  assert.equal((await testsFromVault(dir))[0].questions[0].options[0].text, 'First line\ncontinuation');
});

test('ordered and bulleted lists preserve item content and reject invalid numbering', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'tatarbook-list-'));
  t.after(() => import('node:fs/promises').then(({ rm }) => rm(dir, { recursive: true, force: true })));
  await writeFile(join(dir, 'index.md'), '# Оглавление\n- [Глава](chapter.md)\n');
  const chapter = '# Глава\n<!-- tatarbook:id l1 -->\n\n<!-- tatarbook:entry b1 -->\n<!-- tatarbook:list -->\n## Сораулар\n\n';
  const parse = async lines => {
    await writeFile(join(dir, 'chapter.md'), chapter + lines + '\n');
    return (await bookFromVault(dir))[0].contents[0].list;
  };
  assert.deepEqual(await parse('1. Хәреф нәрсә?\n2. ⁧ب⁩ укы.'), {
    title: 'Сораулар', texts: ['Хәреф нәрсә?', '⁧ب⁩ укы.'], style: 'ordered'
  });
  assert.deepEqual(await parse('- Хәреф нәрсә?\n- ⁧ب⁩ укы.'), {
    title: 'Сораулар', texts: ['Хәреф нәрсә?', '⁧ب⁩ укы.']
  });
  assert.deepEqual(await parse('1. 1.5 санын укы.'), {
    title: 'Сораулар', texts: ['1.5 санын укы.'], style: 'ordered'
  });
  for (const lines of [
    '2. Беренче', '01. Беренче', '1. Беренче\n3. Икенче', '1. Беренче\n1. Икенче',
    '1. Беренче\n- Икенче', '- Беренче\n2. Икенче', '1. ', '1. Беренче\n2. \u2067',
    '1. 1. Кабат номер', '1) Беренче', '1. Беренче\n\n2. Икенче'
  ]) {
    await assert.rejects(() => parse(lines), /список|пункт/);
  }
  await assert.rejects(() => parse('<!-- tatarbook:style-arabic -->\n1. Сүз'), /список/);
});

test('numbered questions have one ordered answer item per question', async () => {
  const book = await bookFromVault(new URL('../source/book/', import.meta.url));
  const nodes = new Map();
  const visit = entries => {
    for (const entry of entries) {
      nodes.set(entry.id, entry);
      visit(entry.contents ?? []);
    }
  };
  visit(book);
  let pairs = 0;
  for (const answer of nodes.values()) {
    if (answer.reveal !== 'answer' && answer.role !== 'answer') continue;
    const question = nodes.get(answer.revealFor);
    // Worked writing examples are not self-check questions: the source
    // contains several error sentences, with one explanatory sample.
    if (answer.kind === 'block' && answer.text?.title === 'Җавап үрнәге') {
      assert.ok(question?.text && !question.list);
      continue;
    }
    assert.equal(question?.list?.style, 'ordered', `Question must be numbered: ${answer.revealFor}`);
    const blocks = answer.kind === 'chapter' ? answer.contents : [answer];
    const rows = blocks.filter(block => block.list?.style === 'ordered');
    assert.equal(rows.length, 1, `Expected one ordered answer list for ${question.id}`);
    assert.equal(rows[0].list.texts.length, question.list.texts.length, `Question/answer count ${question.id}`);
    pairs++;
  }
  assert.ok(pairs > 0);
});

test('quiz catalog explicitly validates topic and reading level, independently of names', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'tatarbook-quiz-catalog-'));
  t.after(() => import('node:fs/promises').then(({rm}) => rm(dir, {recursive:true, force:true})));
  const filename = join(dir, 'quiz.md');
  const source = (catalog) => '# An unrelated title\n<!-- test t1 -->\n<!-- quiz:catalog ' + catalog + ' -->\n\n## q1\n\n<!-- quiz:context -->\n<!-- tatarbook:entry q-context -->\n<!-- tatarbook:text -->\n<!-- tatarbook:style-arabic -->\nب\n\n<!-- quiz:prompt -->\n<!-- tatarbook:entry q-prompt -->\n<!-- tatarbook:list -->\n1. First\n2. Second\n\n<!-- quiz:explanation -->\n<!-- tatarbook:entry q-explain -->\n<!-- tatarbook:rule -->\nRule\n\n<!-- quiz:options -->\n- [x] <!-- a1 --> Yes\n- [ ] <!-- a2 --> No\n';
  await writeFile(filename, source('reading comprehension 2'));
  const [quiz] = await testsFromVault(dir);
  assert.equal(quiz.category, 'reading');
  assert.equal(quiz.level, 2);
  assert.deepEqual(quiz.questions[0].context, [{id:'q-context',kind:'block',text:{style:'arabic',texts:['ب']}}]);
  assert.deepEqual(quiz.questions[0].prompt, [{id:'q-prompt',kind:'block',list:{style:'ordered',texts:['First','Second']}}]);
  assert.deepEqual(quiz.questions[0].explanation, [{id:'q-explain',kind:'block',rule:['Rule']}]);
  for (const bad of ['reading alphabet 1','reading decoding','rules alphabet 1','rules nonsense']) {
    await writeFile(filename, source(bad));
    await assert.rejects(testsFromVault(dir), /категория/);
  }
  for (const bad of [
    source('rules alphabet').replace('<!-- quiz:prompt -->', '<!-- quiz:context -->'),
    source('rules alphabet').replace('<!-- tatarbook:rule -->', '<!-- tatarbook:child -->'),
    source('rules alphabet').replace('<!-- quiz:options -->', '<!-- quiz:unknown -->')
  ]) {
    await writeFile(filename, bad);
    await assert.rejects(testsFromVault(dir));
  }
});

test('reading reveals align Cyrillic paragraphs and lines with each original passage', async () => {
  const book = await bookFromVault(new URL('../source/book/', import.meta.url));
  let readings = 0;
  let unresolvedTokens = 0;
  const unresolved = "\u2067ايدهنمز\u2069";
  const visit = entries => {
    for (const chapter of entries) {
      if (chapter.role === 'reading') {
        const original = chapter.contents.filter(node => node.text?.style === 'arabic');
        const reading = chapter.contents.filter(node => node.reveal === 'translation');
        assert.equal(original.length, 1, chapter.id);
        assert.equal(reading.length, 1, chapter.id);
        const [arabic] = original;
        const [cyrillic] = reading;
        assert.equal(cyrillic.revealFor, arabic.id);
        assert.equal(cyrillic.text.title, 'Укылышы');
        const paragraphShape = value => value.text.texts.map(paragraph =>
          paragraph.split('\n').map(line => line.length > 0));
        assert.deepEqual(paragraphShape(cyrillic), paragraphShape(arabic), chapter.id);
        for (const paragraph of cyrillic.text.texts) {
          assert.match(paragraph, /\p{Script=Cyrillic}/u);
          const plain = chapter.id === "l090" ? paragraph.replace(unresolved, "") : paragraph;
          if (plain !== paragraph) {
            assert.ok(arabic.text.texts.some(value => value.includes("ايدهنمز")));
            unresolvedTokens++;
          }
          assert.doesNotMatch(plain, /[\p{Script=Arabic}\p{Cf}]/u);
        }
        readings++;
      }
      visit(chapter.contents ?? []);
    }
  };
  visit(book);
  assert.ok(readings > 0);
  assert.equal(unresolvedTokens, 1);
});
