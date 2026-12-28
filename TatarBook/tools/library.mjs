import assert from 'node:assert/strict';
import { readdir, realpath } from 'node:fs/promises';
import { basename, join, relative, resolve, dirname } from 'node:path';
import { readUtf8, visibleString } from './content.mjs';

const idPattern = 'lib-[a-z0-9][a-z0-9-]*';
const marker = (name) => new RegExp(`^<!-- library:${name} (${idPattern}) -->$`);
const sourceMarker = /^<!-- source: (.+) -->$/;
const arabicMarker = '<!-- library:arabic -->';
const cyrillicMarker = '<!-- library:cyrillic -->';
const heading = /^(#{2,6}) (.+)$/;
const hasLetterIn = (value, script) => Array.from(value).some(ch => /\p{L}/u.test(ch) && script.test(ch));
export const hasArabic = value => hasLetterIn(value, /\p{Script=Arabic}/u);
export const hasCyrillic = value => hasLetterIn(value, /\p{Script=Cyrillic}/u);

// Each work preserves one pair per logical paragraph/stanza. Delimiter blank
// lines belong to Markdown; line breaks, marks and spaces inside text remain
// exact. Source notes are editorial and never enter the distributed model.
export function libraryWorkFromMarkdown(raw, filename) {
  const lines = raw.replaceAll('\r\n', '\n').split('\n');
  let i = 0;
  const expect = (regex, message) => {
    const m = regex.exec(lines[i++] ?? '');
    assert(m && visibleString(m[1]), `${filename}: ${message}`);
    return m[1];
  };
  const title = expect(/^# (.+)$/, 'нужен заголовок произведения');
  const id = expect(marker('work'), 'нужен стабильный ID произведения');
  assert.equal(basename(filename), id + '.md', 'Имя файла должно совпадать с ID произведения');
  const author = expect(/^<!-- library:author (.+) -->$/, 'нужен известный автор');
  const kind = expect(/^<!-- library:kind (poem|prose) -->$/, 'неверный тип');
  const level = Number(expect(/^<!-- library:level ([123]) -->$/, 'неверный уровень'));
  const sources = [];
  while (sourceMarker.test(lines[i] ?? '')) sources.push(expect(sourceMarker, 'нужен источник'));
  assert(sources.length && sources.every(s => visibleString(s) && !/^(?:todo|draft|placeholder|укажите)/iu.test(s)), id + ': нужен проверяемый источник/локатор');
  const sections = [], stack = [];
  const blank = () => { while (lines[i] === '') i++; };
  const textBefore = (stop) => {
    blank(); const start = i;
    while (i < lines.length && !stop(lines[i])) i++;
    let end = i;
    while (end > start && lines[end - 1] === '') end--;
    return lines.slice(start, end).join('\n');
  };
  const boundary = value => marker('paragraph').test(value) || marker('section').test(value) || heading.test(value);
  while (i < lines.length) {
    blank(); if (i === lines.length) break;
    const h = heading.exec(lines[i]);
    if (h || marker('section').test(lines[i])) {
      let depth = 0, sectionTitle;
      if (h) { depth = h[1].length - 2; sectionTitle = h[2]; i++; }
      const sectionID = expect(marker('section'), 'заголовок должен иметь ID раздела');
      assert(depth <= stack.length, sectionID + ': нельзя пропускать уровень раздела');
      assert(depth === 0 || sectionTitle !== undefined, sectionID + ': вложенный раздел должен быть озаглавлен');
      const section = { id: sectionID, ...(sectionTitle === undefined ? {} : { title: sectionTitle }), paragraphs: [] };
      if (depth === 0) sections.push(section);
      else (stack[depth - 1].sections ??= []).push(section);
      stack.length = depth; stack.push(section);
      continue;
    }
    const paragraphID = expect(marker('paragraph'), 'неожиданная строка или отсутствует ID абзаца');
    assert(stack.length, paragraphID + ': абзац должен принадлежать разделу');
    assert.equal(lines[i++], arabicMarker, paragraphID + ': нужен арабографический оригинал');
    const original = textBefore(value => value === cyrillicMarker || boundary(value));
    assert.equal(lines[i++], cyrillicMarker, paragraphID + ': нужна кириллическая запись того же абзаца');
    const readingTt = textBefore(boundary);
    assert(visibleString(original) && hasArabic(original) && !hasCyrillic(original), paragraphID + ': нужен буквальный арабографический текст');
    assert(visibleString(readingTt) && hasCyrillic(readingTt) && !hasArabic(readingTt), paragraphID + ': нужна полная буквальная кириллическая запись');
    assert(!original.includes('<!-- library:') && !readingTt.includes('<!-- library:') && !readingTt.includes('<!-- source:'), paragraphID + ': неожиданный служебный маркер');
    stack.at(-1).paragraphs.push({ original: { id: paragraphID, kind: 'block', text: { style: 'arabic', texts: [original] } }, readingTt });
  }
  assert(sections.length, id + ': нет разделов');
  return { id, title, author, kind, level, sections };
}

export async function libraryFromVault(folder, captured) {
  const base = resolve(folder);
  const names = captured ? [...captured.keys()].map(file => relative(base, file)) :
    (await readdir(base, { recursive: true, withFileTypes: true })).filter(file => file.name.endsWith('.md')).map(file => {
      assert(file.isFile(), file.name + ': нужен обычный файл');
      return relative(base, resolve(file.parentPath, file.name));
    });
  const works = names.filter(file => file.endsWith('.md')).sort();
  assert(works.length, 'Библиотека должна содержать проверенные произведения');
  assert(works.every(file => dirname(file) === '.'), 'Произведения должны находиться в source/library/');
  return Promise.all(works.map(async file => {
    const path = join(base, file);
    assert(captured || await realpath(path) === path, file + ': ссылка');
    return libraryWorkFromMarkdown(captured ? captured.get(path) : await readUtf8(path), file);
  }));
}
