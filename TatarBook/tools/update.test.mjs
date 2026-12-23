import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { dictionaryFromTsv, encodeTsvCell } from './content.mjs';
import { nextCompatibleVersion, nextDevelopmentBookVersion } from './publication.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));

async function copyFixture(t) {
  const parent = await mkdtemp(join(tmpdir(), 'tatarbook-publication-'));
  t.after(() => rm(parent, { recursive: true, force: true }));
  const dir = join(parent, 'TatarBook');
  await cp(root, dir, { recursive: true });
  const invoke = (...args) => execFileSync(process.execPath, [join(dir, 'tools/update.mjs'), ...args], { encoding: 'utf8', stdio: 'pipe' });
  const raw = (name) => readFile(join(dir, name + '.json'), 'utf8');
  const data = async (name) => JSON.parse(await raw(name));
  return { dir, invoke, raw, data };
}

test('published version sequence stays increasing in current Swift String ordering', () => {
  for (const [before, after] of [['0.2.3', '0.2.4'], ['0.2.9', '0.3.0'], ['0.9.9', '1.0.0']]) {
    assert.equal(nextCompatibleVersion(before), after);
    assert.ok(before < after);
  }
  assert.throws(() => nextCompatibleVersion('0.2.10'));
  assert.throws(() => nextCompatibleVersion('9.9.9'));
  assert.equal(nextDevelopmentBookVersion('0.1.67'), '0.1.68');
  assert.equal(nextDevelopmentBookVersion('0.1.69'), '0.1.70');
  assert.throws(() => nextDevelopmentBookVersion('0.1.99'));
  assert.throws(() => nextDevelopmentBookVersion('0.2.3'));
});

test('dictionary entry escapes round-trip literal whitespace and separators', () => {
  const spelling = '  ا\tـ\\ب\n\u0301 ';
  const tsv = 'tatar\toldTatar\nслово\t' + encodeTsvCell(spelling);
  assert.deepEqual(dictionaryFromTsv(tsv), [{ tatar: 'слово', oldTatar: spelling }]);
});

test('prepare only increments the changed artifact plus manifest, never the quiz', async (t) => {
  const f = await copyFixture(t);
  const oldBook = await f.raw('book');
  const oldTest = await f.raw('test');
  const rawDictionary = await f.raw('dictionary');
  const oldDict = JSON.parse(rawDictionary);
  const before = await f.data('config');
  const nextVersion = nextCompatibleVersion(oldDict.version);
  assert.ok(oldDict.version < nextVersion);
  assert.match(f.invoke('prepare'), /Обновлять нечего/);
  f.invoke('add-word', 'example-word-for-test', ' اب ');
  assert.match(f.invoke('add-word', 'example-word-for-test', ' اب '), /уже есть/);
  assert.ok(f.invoke('preview').includes(oldDict.version + ' → ' + nextVersion));
  assert.deepEqual(await f.data('config'), before);
  assert.match(f.invoke('prepare'), /dictionary\.json, config\.json/);
  assert.equal(await f.raw('book'), oldBook);
  assert.equal(await f.raw('test'), oldTest);
  const current = await f.data('dictionary');
  assert.equal(current.version, nextVersion);
  const unchangedPrefix = rawDictionary.replace(/\r?\n[ \t]*\]\r?\n[ \t]*\}[ \t]*(?:\r?\n)?$/, '')
    .replace('"version": "' + oldDict.version + '"', '"version": "' + nextVersion + '"');
  assert.ok((await f.raw('dictionary')).startsWith(unchangedPrefix + ','));
  assert.deepEqual(current.content, [...oldDict.content, { tatar: 'example-word-for-test', oldTatar: ' اب ' }]);
  assert.deepEqual((await f.data('config')).files, before.files.map(file =>
    file.name === 'dictionary' ? { ...file, version: nextVersion } : file));
  assert.match(f.invoke('prepare'), /Обновлять нечего/);
});

test('new chapter is staged for editing and cannot be prepared until removed from draft', async (t) => {
  const f = await copyFixture(t);
  const book = await f.data('book');
  const oldDict = await f.raw('dictionary');
  const oldConfig = await f.raw('config');
  const oldTest = await f.raw('test');
  f.invoke('new-chapter', 'fixture-lesson', 'Глава для теста');
  assert.throws(() => f.invoke('new-chapter', 'fixture-lesson', 'Другая глава'));
  assert.throws(() => f.invoke('prepare'), /незавершённый черновик/);
  assert.deepEqual(await f.data('book'), book);
  assert.equal(await f.raw('config'), oldConfig);
  const file = join(f.dir, 'source/book/fixture-lesson.md');
  const template = await readFile(file, 'utf8');
  await writeFile(file, template.replace('<!-- tatarbook:draft -->\n', '') + 'Проверочный абзац.\n');
  assert.throws(() => f.invoke('prepare'), /одноразрядная версия/);
  assert.match(f.invoke('preview', '--dev-book-version'), /0\.1\.67 → 0\.1\.68/);
  f.invoke('prepare', '--dev-book-version');
  const updated = await f.data('book');
  assert.equal(updated.version, nextDevelopmentBookVersion(book.version));
  assert.deepEqual(updated.content, [...book.content, {
    title: 'Глава для теста',
    contents: [{ text: { texts: ['Проверочный абзац.'] } }],
  }]);
  assert.equal(await f.raw('dictionary'), oldDict);
  assert.equal(await f.raw('test'), oldTest);
  assert.equal((await f.data('config')).files.find(x => x.name === 'book').version, updated.version);
});

test('stale config blocks preparation before an artifact can be overwritten', async (t) => {
  const f = await copyFixture(t);
  const data = await f.data('config');
  const dictionary = data.files.find(file => file.name === 'dictionary');
  dictionary.version = nextCompatibleVersion(dictionary.version);
  await writeFile(join(f.dir, 'config.json'), JSON.stringify(data));
  const dict = await f.raw('dictionary');
  assert.throws(() => f.invoke('prepare'), /должны совпадать/);
  assert.equal(await f.raw('dictionary'), dict);
});

test('add-word continues to work after enabling the optional Russian column', async (t) => {
  const f = await copyFixture(t);
  const source = join(f.dir, 'source/dictionary.tsv');
  const current = (await readFile(source, 'utf8')).trimEnd();
  const raw = current.split('\n');
  if (raw[0] === 'tatar\toldTatar') {
    await writeFile(source, 'tatar\toldTatar\tru\n' + raw.slice(1).map(row => row+'\t').join('\n') + '\n');
  }
  f.invoke('add-word', 'example-word-without-gloss', 'اب');
  const next = dictionaryFromTsv(await readFile(source, 'utf8'));
  assert.deepEqual(next.at(-1), {tatar: 'example-word-without-gloss', oldTatar: 'اب'});
  assert.match(f.invoke('add-word', 'example-word-without-gloss', 'اب'), /уже есть/);
});

test('new explanation header supports add-word, prepare and generate --check', async (t) => {
  const f = await copyFixture(t);
  const oldBook = await f.raw('book');
  const oldTest = await f.raw('test');
  const oldDict = await f.data('dictionary');
  const oldConfig = await f.data('config');
  const source = join(f.dir, 'source/dictionary.tsv');
  const rows = (await readFile(source, 'utf8')).replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n');
  if (rows[0] === 'tatar\toldTatar') {
    for (let i = 1; i < rows.length; i++) rows[i] += '\tnull';
  }
  const field = rows[0].split('\t').includes('explanationTt') ? 'explanationTt' : 'explanationRu';
  const explanation = field === 'explanationTt' ? 'Монда сүзнең мәгънәсе аңлатыла.' : 'Здесь поясняется значение.';
  if (!rows[0].endsWith('\treadingTt')) rows[0] = 'tatar\toldTatar\tru\t' + field;
  rows.push('example-explained-word\tباب\t["дверь"]\t' + explanation);
  await writeFile(source, rows.join('\n') + '\n');

  f.invoke('add-word', 'example-word-without-explanation', 'اب');
  assert.match(f.invoke('add-word', 'example-word-without-explanation', 'اب'), /уже есть/);
  assert.match(await readFile(source, 'utf8'), /example-word-without-explanation\tاب\tnull\n$/);
  f.invoke('prepare');
  const next = await f.data('dictionary');
  assert.equal(next.version, nextCompatibleVersion(oldDict.version));
  assert.deepEqual(next.content.slice(0, -2), oldDict.content);
  assert.deepEqual(next.content.slice(-2), [
    {tatar: 'example-explained-word', oldTatar: 'باب', ru: ['дверь'], [field]: explanation},
    {tatar: 'example-word-without-explanation', oldTatar: 'اب'},
  ]);
  assert.equal(await f.raw('book'), oldBook);
  assert.equal(await f.raw('test'), oldTest);
  assert.deepEqual(await f.data('config'), {
    ...oldConfig, files: oldConfig.files.map(file =>
      file.name === 'dictionary' ? {...file, version: next.version} : file),
  });
  assert.match(execFileSync(process.execPath, [join(f.dir, 'tools/generate.mjs'), '--check'], {encoding: 'utf8'}), /Совпадают/);
});

test('enabling reading header keeps published data identical; a reading round-trips with add-word and prepare', async (t) => {
  const f = await copyFixture(t);
  const oldDict = await f.data('dictionary');
  const oldRaw = await f.raw('dictionary');
  const oldBook = await f.raw('book');
  const oldTest = await f.raw('test');
  const oldConfig = await f.data('config');
  const source = join(f.dir, 'source/dictionary.tsv');
  const rows = (await readFile(source, 'utf8')).replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n');
  assert.ok(['tatar\toldTatar', 'tatar\toldTatar\tru', 'tatar\toldTatar\tru\texplanationTt', 'tatar\toldTatar\tru\texplanationTt\treadingTt'].includes(rows[0]));
  // Dev contains the original two-column source; upgrade the isolated fixture only.
  if (rows[0] === 'tatar\toldTatar') for (let i = 1; i < rows.length; i++) rows[i] += '\tnull';
  rows[0] = 'tatar\toldTatar\tru\texplanationTt\treadingTt';
  await writeFile(source, rows.join('\n') + '\n');
  assert.match(f.invoke('prepare'), /Обновлять нечего/);
  assert.equal(await f.raw('dictionary'), oldRaw);
  assert.deepEqual(await f.data('config'), oldConfig);
  await writeFile(source, rows.join('\n') + '\n' + 'example-reading\tعِلْم\t["знание"]\t\tгыйлем\n');
  f.invoke('add-word', 'example-word-without-reading', 'اب');
  assert.match(f.invoke('add-word', 'example-word-without-reading', 'اب'), /уже есть/);
  assert.match(await readFile(source, 'utf8'), /example-word-without-reading\tاب\tnull\n$/);
  f.invoke('prepare');
  const next = await f.data('dictionary');
  assert.equal(next.version, nextCompatibleVersion(oldDict.version));
  assert.deepEqual(next.content.slice(0, -2), oldDict.content);
  assert.deepEqual(next.content.slice(-2), [
    {tatar: 'example-reading', oldTatar: 'عِلْم', ru: ['знание'], readingTt: 'гыйлем'},
    {tatar: 'example-word-without-reading', oldTatar: 'اب'},
  ]);
  assert.equal(await f.raw('book'), oldBook);
  assert.equal(await f.raw('test'), oldTest);
  assert.deepEqual(await f.data('config'), {
    ...oldConfig, files: oldConfig.files.map(file =>
      file.name === 'dictionary' ? {...file, version: next.version} : file),
  });
  assert.match(execFileSync(process.execPath, [join(f.dir, 'tools/generate.mjs'), '--check'], {encoding: 'utf8'}), /Совпадают/);
});
