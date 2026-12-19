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
  await writeFile(join(dir, 'chapter.md'), '# Глава\n\n<!-- tatarbook:entry -->\n<!-- tatarbook:text -->\n## Заголовок\n<!-- tatarbook:hTable -->\n~~~tsv\nا\nب\tБ\n~~~\n');
  assert.deepEqual(await bookFromVault(dir), [
    { title: 'Глава', contents: [{ text: { title: 'Заголовок' }, hTable: [{ head: 'ا' }, { head: 'ب', rows: ['Б'] }] }] },
  ]);
  await writeFile(join(dir, 'chapter.md'), '# Глава\n\n<!-- tatarbook:entry -->\n<!-- tatarbook:rule -->\nПока не поддерживается\n');
  await assert.rejects(() => bookFromVault(dir), /блок должен начинаться/);
  await writeFile(join(dir, 'index.md'), '# Оглавление\n- [Глава](../chapter.md)\n');
  await assert.rejects(() => bookFromVault(dir), /локальная ссылка/);
});

test('generator preview emits the same data but never updates active distribution files', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'tatarbook-preview-'));
  t.after(() => import('node:fs/promises').then(({ rm }) => rm(dir, { recursive: true, force: true })));
  const out = join(dir, 'preview');
  const cli = new URL('./generate.mjs', import.meta.url);
  const liveNames = ['book', 'dictionary', 'config', 'test'];
  const live = (name) => readFile(new URL('../' + name + '.json', import.meta.url));
  const before = await Promise.all(liveNames.map(live));
  execFileSync(process.execPath, [fileURLToPath(cli), '--out', out]);
  for (const [i, name] of liveNames.entries()) assert.deepEqual(await live(name), before[i]);
  for (const name of ['book', 'dictionary']) {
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
