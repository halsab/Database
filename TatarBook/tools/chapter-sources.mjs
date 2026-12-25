import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';

const chapterRoot = 'TatarBook/source/book/';
const comparable = source => source.replace(/\r\n/g, '\n')
  .replace(/^<!-- (?:source: .*|tatarbook:reveal-for [a-z0-9-]+) -->\n/gm, '');

export function requireChapterSource(path, before, after) {
  // Existing transcriptions without a source marker are not retroactively
  // assigned invented sources. Moving a file or adding an anchor is metadata,
  // not a change to the authored lesson.
  const sourceIn = text => /^<!-- source: (.+) -->$/m.exec(text.replace(/\r\n/g, '\n').split(/^<!-- tatarbook:entry\b/m)[0])?.[1]?.trim();
  const source = sourceIn(after);
  if (before !== null && comparable(before) === comparable(after) && !sourceIn(before)) return;
  assert(source && !/^укажите издание и страницу или ссылку$/i.test(source),
    path + ': для новой или изменённой главы укажите проверенный источник');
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
