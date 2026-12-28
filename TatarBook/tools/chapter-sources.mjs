import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';

const chapterRoot = 'TatarBook/source/book/';
const comparable = source => source.replace(/\r\n/g, '\n')
  .replace(/^<!-- (?:source: .*|tatarbook:reveal-for [a-z0-9-]+) -->\n/gm, '');

function splitChapter(source) {
  const clean = comparable(source);
  const marker = /^<!-- tatarbook:entry(?: ([a-z0-9-]+))? -->$/gm;
  const entries = [...clean.matchAll(marker)];
  const header = clean.slice(0, entries[0]?.index ?? clean.length).trim();
  const blocks = new Map(), structural = [header];
  for (const [i, match] of entries.entries()) {
    const body = clean.slice(match.index + match[0].length, entries[i + 1]?.index ?? clean.length).trim();
    if (match[1]) blocks.set(match[1], body);
    else structural.push(body);
  }
  return { blocks, structural: JSON.stringify(structural) };
}

function sources(text) {
  const generic = new Set(), blocks = new Map();
  const header = text.replace(/\r\n/g, '\n').split(/^<!-- tatarbook:entry\b/m)[0];
  for (const match of header.matchAll(/^<!-- source: (.+) -->$/gm)) {
    const value = match[1].trim();
    const scoped = /^(?:Внутренняя редакционная инструкция )?([a-z0-9][a-z0-9-]*): (.+)$/.exec(value);
    const detail = scoped ? scoped[2].trim() : value;
    assert(/[\p{L}\p{N}]/u.test(detail) &&
      !/^(?:укажите издание и страницу или ссылку|todo|tbd|unknown|источник|source|нет источника|неизвестно)$/iu.test(detail),
      'Укажите проверенный источник вместо заглушки');
    if (scoped) {
      if (!blocks.has(scoped[1])) blocks.set(scoped[1], new Set());
      blocks.get(scoped[1]).add(detail);
    } else generic.add(detail);
  }
  return { generic, blocks };
}

export function requireChapterSource(path, before, after) {
  const current = sources(after);
  const old = before === null ? {generic: new Set(), blocks: new Map()} : sources(before);
  const missing = id => path + ': для новой или изменённой главы укажите проверенный источник' + (id ? ' (' + id + ')' : '');
  // Existing transcriptions without a source marker are not retrospectively
  // assigned invented sources. Reveal-target changes are metadata.
  const a = splitChapter(after), b = before === null ? null : splitChapter(before);
  for (const id of current.blocks.keys()) assert(a.blocks.has(id), path + ': источник неизвестного блока ' + id);
  for (const id of old.blocks.keys()) if (a.blocks.has(id)) {
    assert(current.blocks.has(id), path + ': нельзя удалить источник существующего блока ' + id);
  }
  assert(!old.generic.size || current.generic.size, missing());
  if (b && comparable(before) === comparable(after)) return;
  if (!b || b.structural !== a.structural) assert(current.generic.size, missing());
  // A chapter-wide reference works for a new chapter or an explicitly
  // revised citation. A pre-existing editorial note for one block never
  // covers another block. Revisions may explicitly retain their block source.
  const refreshedGeneric = [...current.generic].some(value => !old.generic.has(value));
  for (const [id, body] of a.blocks) {
    if (b?.blocks.get(id) === body) continue;
    assert(current.blocks.has(id) || refreshedGeneric, missing(id));
  }
}

export function verifyChapterSources(base, head = 'HEAD') {
  assert(/^[a-f0-9]{40}$/.test(base) && !/^0+$/.test(base), 'Нужен SHA базового коммита');
  const cwd = fileURLToPath(new URL('../..', import.meta.url));
  const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8' });
  const changes = git('diff', '--name-status', '-z', '-M', '--diff-filter=AMRT',
    base, head, '--', chapterRoot).split('\0');
  if (changes.at(-1) === '') changes.pop();
  for (let i = 0; i < changes.length;) {
    const status = changes[i++];
    const from = changes[i++];
    const to = status.startsWith('R') ? changes[i++] : from;
    if (!to.endsWith('.md') || to === chapterRoot + 'index.md') continue;
    const before = status === 'A' ? null : git('show', base + ':' + from);
    const after = git('show', head + ':' + to);
    requireChapterSource(to, before, after);
  }
  console.log('Источники новых и изменённых глав проверены.');
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  verifyChapterSources(process.argv[2]);
}
