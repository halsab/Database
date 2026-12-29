import assert from 'node:assert/strict';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { captureSource, inspectPublication, nextVersion, preparePublication, readPublished } from './publication.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const collection = {
  id: 'lib-fixture-collection', title: 'Китап', author: 'Автор', kind: 'prose', level: 2,
  source: 'Synthetic edition fixture, PDF pp. 1–2',
  chapters: [
    { id: 'lib-fixture-chapter-1', title: 'Беренче бүлек', source: 'Synthetic edition fixture, PDF p. 1' },
    { id: 'lib-fixture-chapter-2', title: 'Икенче бүлек', source: 'Synthetic edition fixture, PDF p. 2' },
  ],
};
const markdown = (chapter, locator = chapter.source) => [
  '# ' + chapter.title, '<!-- library:work ' + chapter.id + ' -->',
  '<!-- library:author ' + collection.author + ' -->',
  '<!-- library:kind ' + collection.kind + ' -->', '<!-- library:level ' + collection.level + ' -->',
  '<!-- source: ' + locator + ' -->', '',
  '<!-- library:section ' + chapter.id + '-s1 -->',
  '<!-- library:paragraph ' + chapter.id + '-p1 -->',
  '<!-- library:arabic -->', 'سوز', '<!-- library:cyrillic -->', 'Сүз', '',
].join('\n');

test('ordered source roster publishes chapters incrementally without rewriting ordinary works', async t => {
  const temp = await mkdtemp(join(tmpdir(), 'tatarbook-collections-'));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const dir = join(temp, 'TatarBook');
  await cp(root, dir, { recursive: true });
  const roster = join(dir, 'source/library/collections.json');
  const chapterPath = chapter => join(dir, 'source/library', chapter.id + '.md');
  const old = JSON.parse(await readPublished(dir, 'manifest'));
  const ordinary = JSON.parse(await readPublished(dir, 'library'));
  const oldBytes = await readPublished(dir, 'library');
  const absent = await captureSource(dir);
  await writeFile(roster, '[]\n');
  assert.notEqual((await captureSource(dir)).snapshot, absent.snapshot);
  assert.deepEqual((await inspectPublication(dir)).changes, []);
  assert.equal(await readPublished(dir, 'library'), oldBytes);
  await rm(roster);
  assert.equal((await captureSource(dir)).snapshot, absent.snapshot);
  for (const invalid of [null, {}, [{ ...collection, isComplete: true }],
    [{ ...collection, chapters: [{ ...collection.chapters[0], ready: true }] }]]) {
    await writeFile(roster, JSON.stringify(invalid));
    await assert.rejects(inspectPublication(dir), /Некорректн/);
  }
  await writeFile(roster, JSON.stringify([collection]));
  await assert.rejects(inspectPublication(dir), /без опубликованных/);
  const [first, second] = collection.chapters;
  await writeFile(chapterPath(second), markdown(second));
  await assert.rejects(inspectPublication(dir), /строго по порядку/);
  await rm(chapterPath(second));
  for (const wrong of ['Synthetic edition fixture, PDF p. 99', 'Synthetic edition fixture, PDF p. 10']) {
    await writeFile(chapterPath(first), markdown(first, wrong));
    await assert.rejects(inspectPublication(dir), /локатор/);
  }
  await writeFile(chapterPath(first), markdown(first));
  const publication = await inspectPublication(dir);
  assert.deepEqual(publication.changes, ['library']);
  assert.equal(publication.newWorkNames.length, 1);
  // A stale proposal must refuse even a roster-only edit.
  await writeFile(roster, JSON.stringify([{ ...collection, title: 'Revised' }]));
  await assert.rejects(preparePublication(dir, publication), /Исходники изменились/);
  await writeFile(roster, JSON.stringify([collection]));
  await preparePublication(dir, await inspectPublication(dir));
  const partial = JSON.parse(await readPublished(dir, 'library'));
  const middle = JSON.parse(await readPublished(dir, 'manifest'));
  assert.equal(middle.version, nextVersion(old.version));
  assert.equal(partial.version, nextVersion(ordinary.version));
  assert.deepEqual(partial.collections, [collection]);
  assert.deepEqual(partial.works.filter(work => work.id !== first.id), ordinary.works);
  assert.equal(partial.works.some(work => work.id === second.id), false);
  assert.deepEqual(middle.files.filter(f => f.name !== 'library'), old.files.filter(f => f.name !== 'library'));
  const firstDescriptor = partial.works.find(work => work.id === first.id);
  const firstBody = await readFile(join(dir, firstDescriptor.path));
  assert.equal(firstDescriptor.version, '0.0.1');
  await writeFile(chapterPath(second), markdown(second));
  const append = await inspectPublication(dir);
  assert.deepEqual(append.changes, ['library']);
  assert.equal(append.newWorkNames.length, 1);
  await preparePublication(dir, append);
  const complete = JSON.parse(await readPublished(dir, 'library'));
  const final = JSON.parse(await readPublished(dir, 'manifest'));
  assert.equal(final.version, nextVersion(middle.version));
  assert.equal(complete.version, nextVersion(partial.version));
  assert.deepEqual(complete.collections, partial.collections);
  assert.deepEqual(complete.works.filter(work => work.id !== second.id), partial.works);
  assert.equal(complete.works.find(work => work.id === second.id).version, '0.0.1');
  assert.deepEqual(await readFile(join(dir, firstDescriptor.path)), firstBody);
  assert.deepEqual(final.files.filter(f => f.name !== 'library'), old.files.filter(f => f.name !== 'library'));
  assert.deepEqual((await inspectPublication(dir)).changes, []);
});
