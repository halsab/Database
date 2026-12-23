import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, rename, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { bookFromVault, dictionaryFromTsv, testsFromVault } from './content.mjs';

const names = ['book', 'test', 'dictionary'];
const encode = value => JSON.stringify(value) + '\n';
const digest = text => createHash('sha256').update(text).digest('hex');
const read = (root, name) => readFile(join(root, name + '.json'), 'utf8');

export function validate({ book, test, dictionary }) {
  const ids = new Map();
  function add(item, kind, scope = ids) {
    assert.match(item.id, /^[a-z0-9][a-z0-9-]*$/);
    assert(!scope.has(item.id), 'Повтор ID: ' + item.id);
    scope.set(item.id, { kind, item });
  }
  function visit(nodes) {
    assert(nodes.length);
    for (const node of nodes) {
      add(node, node.kind);
      if (node.kind === 'chapter') visit(node.contents);
      else assert(node.kind === 'block' && ['list','text','rule','hTable','vTable'].some(k => node[k]));
    }
  }
  visit(book.content);
  assert(test.content.length && dictionary.content.length);
  for (const word of dictionary.content) add(word, 'word');
  for (const quiz of test.content) {
    add(quiz, 'test');
    assert(quiz.questions.length);
    for (const q of quiz.questions) {
      add(q, 'question');
      const options = new Map();
      for (const option of q.options) add(option, 'option', options);
      assert(options.size >= 2 && q.options.filter(o => o.isCorrect).length === 1, q.id + ': нужен один правильный ответ');
    }
  }
  const seen = new Set();
  for (const link of book.links) {
    const source = ids.get(link.from);
    assert(source && ids.has(link.to) && ids.get(link.to).kind === link.kind && link.from !== link.to, 'Ссылка: ' + JSON.stringify(link));
    const key = JSON.stringify([link.from, link.to, link.surface]);
    assert(!seen.has(key), 'Повтор ссылки: ' + key);
    seen.add(key);
    if (link.surface !== undefined) {
      assert(link.kind === 'word' && link.surface.length && source.item.text?.texts?.some(s => s.includes(link.surface)), key);
    }
  }
}

export async function inspectPublication(root) {
  const source = join(root, 'source');
  const tsv = await readFile(join(source, 'dictionary.tsv'), 'utf8');
  assert.equal(tsv.split(/\r?\n/, 1)[0], 'id\ttatar\toldTatar\tru\texplanationTt\treadingTt');
  const draft = {
    book: { content: await bookFromVault(join(source, 'book')), links: JSON.parse(await readFile(join(source, 'links.json'), 'utf8')) },
    test: { content: await testsFromVault(join(source, 'tests')) },
    dictionary: { content: dictionaryFromTsv(tsv) },
  };
  validate(draft);
  const old = await read(root, 'manifest');
  const previous = JSON.parse(old);
  assert(previous.schemaVersion === 1 && Number.isSafeInteger(previous.revision) && previous.revision >= 0);
  const files = [];
  const changes = [];
  const originals = { manifest: old };
  const output = {};
  for (const name of names) {
    const path = name + '.json';
    const entry = previous.files.find(f => f.name === name);
    if (previous.revision) {
      assert(entry && Number.isSafeInteger(entry.revision) && entry.revision > 0 && entry.revision <= previous.revision);
      originals[name] = await read(root, name);
      assert.equal(digest(originals[name]), entry.sha256, 'Повреждён пакет ' + path);
    }
    const revision = entry?.revision ?? 0;
    const changed = !entry || encode({ revision, ...draft[name] }) !== originals[name];
    if (changed) changes.push(name);
    const data = { revision: revision + Number(changed), ...draft[name] };
    output[name] = encode(data);
    files.push({ name, path, revision: data.revision, sha256: digest(output[name]) });
  }
  const revision = previous.revision + Number(changes.length > 0);
  output.manifest = JSON.stringify({ schemaVersion: 1, revision, files }, null, 2) + '\n';
  if (!changes.length) assert.equal(output.manifest, old, 'Неверный манифест');
  return { changes, originals, output, revision };
}

export function preview({ changes, revision }) {
  return 'Ревизия ' + revision + ' · ' + (changes.join(', ') || 'без изменений');
}

export async function preparePublication(root, { changes, originals, output }) {
  if (!changes.length) return [];
  const stage = await mkdtemp(join(root, '.publication-'));
  const keys = [...changes, 'manifest'];
  try {
    for (const k of keys) await writeFile(join(stage, k), output[k]);
    for (const [k, text] of Object.entries(originals)) assert.equal(await read(root, k), text, 'Изменён ' + k);
    const written = [];
    try {
      for (const k of keys) {
        await rename(join(stage, k), join(root, k + '.json'));
        written.push(k);
      }
    } catch (error) {
      for (const k of written) await writeFile(join(root, k + '.json'), originals[k]);
      throw error;
    }
  } finally { await rm(stage, { recursive: true, force: true }); }
  return keys.map(k => k + '.json');
}
