import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, rename, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { bookFromVault, dictionaryFromTsv, testsFromVault } from './content.mjs';

const names = ['book', 'test', 'dictionary'];
const encode = value => JSON.stringify(value) + '\n';
const digest = text => createHash('sha256').update(text).digest('hex');
const read = (root, name) => readFile(join(root, name + '.json'), 'utf8');

const versionPattern = /^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$/;
export function validateVersion(value) {
  assert(typeof value === 'string' && versionPattern.exec(value)?.[0] === value &&
    value.split('.').every(part => Number.isSafeInteger(Number(part))), 'Некорректная версия: ' + value);
  return value;
}
export function nextVersion(value) {
  const parts = validateVersion(value).split('.').map(Number);
  assert(parts[2] < Number.MAX_SAFE_INTEGER, 'Переполнение версии: ' + value);
  parts[2]++;
  return parts.join('.');
}

const isReveal = node => node.role === 'answer' || node.reveal !== undefined;
const visibleString = value => typeof value === 'string' &&
  value.replace(/[\p{White_Space}\p{Default_Ignorable_Code_Point}]/gu, '').length > 0;
function visibleBlock(node) {
  return [node.text, node.list].some(field =>
    field && [field.title, field.footer, ...(field.texts ?? [])].some(visibleString)) ||
    (node.rule ?? []).some(visibleString) ||
    [node.hTable, node.vTable].some(table => table?.some(row => [row.head, ...(row.rows ?? [])].some(visibleString)));
}

export function validate({ book, test, dictionary }) {
  const ids = new Map();
  function add(item, kind, scope = ids) {
    assert.match(item.id, /^[a-z0-9][a-z0-9-]*$/);
    assert(!scope.has(item.id), 'Повтор ID: ' + item.id);
    scope.set(item.id, { kind, item });
  }
  function visit(nodes, withinReveal = false) {
    assert(Array.isArray(nodes) && nodes.length);
    const siblings = new Map(nodes.map(node => [node.id, node]));
    const owners = new Set();
    for (const node of nodes) {
      add(node, node.kind);
      const reveal = isReveal(node);
      if (reveal) {
        assert(!withinReveal, node.id + ': вложенная подсказка');
        assert(node.kind === 'chapter' ? node.role === 'answer' :
          node.kind === 'block' && ['answer', 'translation', 'hint'].includes(node.reveal),
          node.id + ': неверный тип подсказки');
        const owner = siblings.get(node.revealFor);
        assert(owner && owner.id !== node.id && !isReveal(owner) &&
          (owner.kind === 'block' || (node.kind === 'chapter' && owner.kind === 'chapter')),
          node.id + ': revealFor должен указывать на обычный соседний блок или главу');
        assert(!owners.has(owner.id), owner.id + ': допускается только одна подсказка');
        owners.add(owner.id);
      } else {
        assert(node.revealFor === undefined, node.id + ': revealFor без подсказки');
      }
      if (node.kind === 'chapter') {
        assert(visibleString(node.title), node.id + ': пустой заголовок главы');
        visit(node.contents, withinReveal || reveal);
      } else {
        assert(node.kind === 'block' && visibleBlock(node), node.id + ': нет видимого текста блока');
      }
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
  const draft = {
    book: { content: await bookFromVault(join(source, 'book')), links: JSON.parse(await readFile(join(source, 'links.json'), 'utf8')) },
    test: { content: await testsFromVault(join(source, 'tests')) },
    dictionary: { content: dictionaryFromTsv(tsv) },
  };
  validate(draft);
  const old = await read(root, 'manifest');
  const previous = JSON.parse(old);
  assert(previous.schemaVersion === 1 && Array.isArray(previous.files) && previous.files.length === names.length,
    'Некорректный манифест');
  validateVersion(previous.version);
  const files = [];
  const changes = [];
  const originals = { manifest: old };
  const output = {};
  for (const name of names) {
    const path = name + '.json';
    const entry = previous.files.find(f => f.name === name);
    assert(entry && entry.path === path && /^[0-9a-f]{64}$/.test(entry.sha256), 'Некорректная запись: ' + path);
    const version = validateVersion(entry.version);
    originals[name] = await read(root, name);
    assert.equal(digest(originals[name]), entry.sha256, 'Повреждён пакет ' + path);
    assert.equal(JSON.parse(originals[name]).version, version, 'Несовпадение версии ' + path);
    const changed = encode({ version, ...draft[name] }) !== originals[name];
    if (changed) changes.push(name);
    const data = { version: changed ? nextVersion(version) : version, ...draft[name] };
    output[name] = encode(data);
    files.push({ name, path, version: data.version, sha256: digest(output[name]) });
  }
  const version = changes.length ? nextVersion(previous.version) : previous.version;
  output.manifest = JSON.stringify({ schemaVersion: 1, version, files }, null, 2) + '\n';
  if (!changes.length) assert.equal(output.manifest, old, 'Неверный манифест');
  return { changes, originals, output, version };
}

export function preview({ changes, version }) {
  return 'Версия ' + version + ' · ' + (changes.join(', ') || 'без изменений');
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
