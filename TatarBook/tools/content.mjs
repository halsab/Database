import { readFile, readdir, realpath } from 'node:fs/promises';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const marker = (name) => '<!-- tatarbook:' + name + ' -->';

const kinds = ['text', 'list', 'hTable', 'vTable', 'rule', 'child'];
const basename = /^(?:[a-z0-9][a-z0-9-]*\/)*[a-z0-9][a-z0-9-]*\.md$/;

export const visibleString = value => typeof value === 'string' &&
  value.replace(/[\p{White_Space}\p{Default_Ignorable_Code_Point}\p{Cc}]/gu, '').length > 0;

export const visibleChoice = value => value.normalize('NFC')
  .replace(/[\p{Default_Ignorable_Code_Point}\p{Cc}]/gu, c => /\p{White_Space}/u.test(c) ? ' ' : '')
  .replace(/\p{White_Space}+/gu, ' ').trim().normalize('NFC');

// Keep valid Unicode unchanged; never silently replace malformed UTF-8 bytes.
export function decodeUtf8(bytes, filename) {
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch (error) {
    throw new Error(filename + ': некорректный UTF-8', { cause: error });
  }
}
export async function readUtf8(file) {
  return decodeUtf8(await readFile(file), String(file));
}
const absoluteFolder = folder => resolve(folder instanceof URL ? fileURLToPath(folder) : folder);

function requireContent(condition, hint) {
  if (!condition) throw new Error(hint);
}

function normalizedLines(input) {
  return input.replace(/\r\n/g, '\n').split('\n');
}

function body(lines) {
  let a = 0, b = lines.length;
  while (a < b && lines[a] === '') a++;
  while (b > a && lines[b - 1] === '') b--;
  return lines.slice(a, b);
}

const escapes = { '\\': '\\', t: '\t', n: '\n', r: '\r', s: ' ' };

function decodeCell(cell, hint) {
  requireContent(cell !== '' && !/^[ \t]|[ \t]$/.test(cell), hint + ': пустая ячейка или крайний пробел без \\s');
  let result = '';
  for (let i = 0; i < cell.length; i++) {
    const ch = cell[i];
    if (ch !== '\\') {
      result += ch;
      continue;
    }
    const key = cell[++i];
    requireContent(Object.hasOwn(escapes, key), hint + ': неизвестная escape-последовательность');
    result += escapes[key];
  }
  return result;
}

export function encodeTsvCell(value) {
  const left = /^ */.exec(value)[0].length;
  if (left === value.length) return '\\s'.repeat(left);
  const right = / *$/.exec(value)[0].length;
  const inner = value.slice(left, value.length - right).replace(/[\\\\\t\n\r]/g, (ch) => ({
    '\\': '\\\\', '\t': '\\t', '\n': '\\n', '\r': '\\r',
  })[ch]);
  return '\\s'.repeat(left) + inner + '\\s'.repeat(right);
}

function readRussianGlosses(cell, hint) {
  let glosses;
  try {
    glosses = JSON.parse(cell);
  } catch {
    throw new Error(hint + ': ru должен быть JSON-массивом значений');
  }
  requireContent(
    Array.isArray(glosses) && glosses.length > 0 && glosses.length <= 8 &&
      glosses.every((value) => typeof value === 'string' && value !== '' &&
        value === value.trim() && value.length <= 180 &&
        /\p{Script=Cyrillic}/u.test(value) && !/[\p{Cc}\p{Cf}\p{Cs}]/u.test(value)) &&
      new Set(glosses.map((value) => value.normalize('NFC').toLowerCase())).size === glosses.length,
    hint + ': ru должен содержать 1–8 кратких неповторяющихся русских значений',
  );
  return glosses;
}

export const dictionaryHeader = 'id\ttatar\toldTatar\tru\texplanationTt\treadingTt';

export function dictionaryFromTsv(input) {
  const lines = normalizedLines(input);
  if (lines.at(-1) === '') lines.pop();
  requireContent(lines.shift() === dictionaryHeader, 'Словарь: ожидается ' + dictionaryHeader);
  requireContent(lines.length > 0, 'Словарь не может быть пустым');
  const ids = new Set();
  return lines.map((row, i) => {
    const [id, tatar, oldTatar, ru, explanation, reading, ...extra] = row.split('\t');
    const hint = 'dictionary.tsv:' + (i + 2);
    requireContent(/^[a-z0-9][a-z0-9-]*$/.test(id) && !ids.has(id), hint + ': неверный или повторный ID');
    ids.add(id);
    requireContent(ru !== undefined && !extra.length, hint + ': неверное число ячеек');
    const entry = { id, tatar: decodeCell(tatar, hint), oldTatar: decodeCell(oldTatar, hint) };
    requireContent(visibleString(entry.tatar) && visibleString(entry.oldTatar), hint + ': пустое написание');
    if (ru !== '' && ru !== 'null') entry.ru = readRussianGlosses(ru, hint);
    if (explanation !== undefined && explanation !== '') {
      requireContent(
        explanation === explanation.trim() && explanation.length <= 420 &&
          /\p{Script=Cyrillic}/u.test(explanation) && !/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(explanation),
        hint + ': explanationTt — краткий текст в одну строку без управляющих символов',
      );
      entry.explanationTt = explanation;
    }
    if (reading !== undefined && reading !== '') {
      requireContent(
        reading === reading.trim() && reading.length <= 180 &&
          /\p{Script=Cyrillic}/u.test(reading) &&
          /^[\p{Script_Extensions=Cyrillic} '’\u2010\u2011-]+$/u.test(reading),
        hint + ': readingTt — проверенное прочтение татарской кириллицей в одну строку без квадратных скобок',
      );
      entry.readingTt = reading;
    }
    return entry;
  });
}

function linkFromLine(line, hint) {
  const match = /^- \[([^\]]+)\]\(([^)]+)\)$/.exec(line);
  requireContent(match && basename.test(match[2]) && match[2] !== 'index.md', hint + ': нужна локальная ссылка на .md');
  return { title: match[1], path: match[2] };
}

function paragraphs(lines, hint) {
  const explicit = lines[0] === marker('paragraphs');
  if (explicit) lines = body(lines.slice(1));
  const groups = [[]];
  for (const line of lines) {
    if (explicit && line === marker('paragraph')) groups.push([]);
    else {
      requireContent(!/^#{1,6} |^> |^<!--|^~~~/.test(line), hint + ': неожиданный заголовок, комментарий или разделитель в тексте');
      groups.at(-1).push(line);
    }
  }
  if (!explicit) return lines.join('\n').split(/\n{2,}/);
  return groups.map((group) => {
    const value = body(group).join('\n');
    requireContent(value.length > 0, hint + ': пустой абзац');
    return value;
  });
}

function textBlock(lines, kind, hint) {
  const result = {};
  if (lines[0]?.startsWith('## ')) {
    result.title = lines.shift().slice(3);
    requireContent(visibleString(result.title), hint + ': пустой заголовок блока');
  }
  lines = body(lines);
  const arabic = kind === 'text' && lines[0] === marker('style-arabic');
  if (arabic) lines = body(lines.slice(1));
  if (kind === 'text' && lines.at(-1)?.startsWith('> ')) {
    result.footer = lines.pop().slice(2);
    requireContent(visibleString(result.footer), hint + ': пустая подпись блока');
    lines = body(lines);
  }
  if (lines.length > 0) {
    if (kind === 'list') {
      if (lines.every(line => /^- .+/.test(line))) {
        result.texts = lines.map(line => line.slice(2));
      } else {
        requireContent(lines.every((line, index) => line.startsWith(`${index + 1}. `)),
          hint + ': список должен состоять из пунктов "- " или последовательных "1. ", "2. ", …');
        result.texts = lines.map((line, index) => line.slice(`${index + 1}. `.length));
        requireContent(result.texts.every(value => visibleString(value) && !/^\s*[0-9]+\.\s/.test(value)),
          hint + ': пустой пункт или повтор номера в нумерованном списке');
        result.style = 'ordered';
      }
    } else result.texts = paragraphs(lines, hint);
  }
  if (arabic) result.style = 'arabic';
  requireContent([result.title, result.footer, ...(result.texts ?? [])].some(value => value?.trim()), hint + ': пустой блок');
  return result;
}

function tableBlock(lines, hint) {
  requireContent(lines.shift() === '~~~tsv' && lines.pop() === '~~~' && lines.length > 0, hint + ': ожидается непустая таблица в ограде ~~~tsv');
  return lines.map((line) => {
    const [head, ...rows] = line.split('\t').map((field) => decodeCell(field, hint));
    return rows.length ? { head, rows } : { head };
  });
}

// The same block parser serves textbook entries and quiz passages/prompts.
function contentBlock(fields, blockID, hint, reveal, revealFor) {
  requireContent(blockID && fields.size, hint + ': отсутствует ID или содержимое блока');
  const result = { id: blockID, kind: 'block', ...(reveal ? { reveal, revealFor } : {}) };
  for (const [kind, field] of fields) {
    const lines = body(field);
    if (kind === 'text' || kind === 'list') result[kind] = textBlock(lines, kind, hint);
    else if (kind === 'rule') {
      requireContent(lines.some(line => line.trim()), hint + ': пустое правило');
      result[kind] = paragraphs(lines, hint);
    } else result[kind] = tableBlock(lines, hint);
  }
  return result;
}

const quizCatalog = {
  rules: ['alphabet', 'vowels', 'consonants', 'orthography', 'affixes', 'loanwords'],
  reading: ['decoding', 'comprehension', 'historical'],
};

export function validQuizCatalog(quiz) {
  return Object.hasOwn(quizCatalog, quiz.category) &&
    quizCatalog[quiz.category].includes(quiz.topic) &&
    (quiz.category === 'reading' ? [1, 2, 3].includes(quiz.level) : quiz.level === undefined);
}

function quizBlocks(lines, hint) {
  const entries = [];
  let fields, part;
  for (const line of lines) {
    const entry = /^<!-- tatarbook:entry ([a-z0-9][a-z0-9-]*) -->$/.exec(line);
    if (entry) {
      fields = new Map();
      entries.push([entry[1], fields]);
      part = undefined;
      continue;
    }
    const kind = kinds.find(k => k !== 'child' && marker(k) === line);
    if (kind) {
      requireContent(fields && !fields.has(kind), hint + ': блок вне записи или повтор вида ' + kind);
      part = [];
      fields.set(kind, part);
      continue;
    }
    requireContent((part || line === '') && !/^<!-- tatarbook:(?:entry|reveal|child)/.test(line),
      hint + ': неверный блок задания');
    part?.push(line);
  }
  requireContent(entries.length, hint + ': пустой раздел задания');
  return entries.map(([id, fields]) => contentBlock(fields, id, hint));
}

function quizQuestion(section, file) {
  const id = /^([a-z0-9][a-z0-9-]*)\n\n/.exec(section);
  requireContent(id, file + ': неверный вопрос');
  const hint = file + ': ' + id[1];
  const sections = section.slice(id[0].length).split(/^<!-- quiz:(context|prompt|explanation|options) -->\n/m);
  requireContent(sections[0] === '' && sections.length % 2 === 1, hint + ': неверный раздел вопроса');
  const parts = new Map();
  for (let i = 1; i < sections.length; i += 2) {
    const name = sections[i];
    requireContent(!parts.has(name), hint + ': повтор раздела ' + name);
    parts.set(name, sections[i + 1].trimEnd());
  }
  const expected = [...(parts.has('context') ? ['context'] : []), 'prompt',
    ...(parts.has('explanation') ? ['explanation'] : []), 'options'];
  requireContent(expected.join(',') === [...parts.keys()].join(','), hint + ': неверный порядок разделов вопроса');
  const options = parts.get('options').split(/\n(?=- )/).map(line => {
    const option = /^- \[([ x])\] <!-- ([a-z0-9-]+) --> (.+(?:\n  .*)*)$/.exec(line);
    requireContent(option && !/^\s+[-*+]\s+\[[^\]\n]*\]/m.test(option[3]), hint + ': неверный ответ');
    return { id: option[2], text: option[3].replaceAll('\n  ', '\n'), isCorrect: option[1] === 'x' };
  });
  const result = { id: id[1] };
  for (const name of ['context', 'prompt', 'explanation']) {
    if (parts.has(name)) result[name] = quizBlocks(normalizedLines(parts.get(name)), hint + ': ' + name);
  }
  result.options = options;
  return result;
}

export async function bookFromVault(folder, captured) {
  const base = captured ? absoluteFolder(folder) : await realpath(folder);
  const seen = new Set();

  async function safeRead(file) {
    const full = captured ? file : await realpath(file);
    const rel = relative(base, full);
    requireContent(rel && !isAbsolute(rel) && !rel.startsWith('..' + sep) && rel !== '..', 'Ссылка должна оставаться внутри book/');
    requireContent(full === file, 'Символьные ссылки не поддерживаются');
    requireContent(!seen.has(full), 'Повтор или цикл ссылки: ' + rel);
    seen.add(full);
    const text = captured ? captured.get(full) : await readUtf8(full);
    requireContent(text !== undefined, 'Файл отсутствует в снимке: ' + rel);
    return normalizedLines(text);
  }

  async function chapter(file, expectedTitle) {
    const hint = relative(base, file);
    const lines = await safeRead(file);
    requireContent(!lines.includes('<!-- tatarbook:draft -->'), hint + ': незавершённый черновик');
    const heading = lines.shift();
    requireContent(heading === '# ' + expectedTitle, hint + ': заголовок должен совпадать с оглавлением');
    const id = /^<!-- tatarbook:id ([a-z0-9-]+) -->$/.exec(lines[0])?.[1];
    requireContent(id, hint + ': отсутствует ID главы');
    lines.shift();
    const role = /^<!-- tatarbook:role (section|lesson|practice|answer|reading|reference) -->$/.exec(lines[0])?.[1];
    if (role) lines.shift();
    const revealFor = /^<!-- tatarbook:reveal-for ([a-z0-9][a-z0-9-]*) -->$/.exec(lines[0])?.[1];
    if (revealFor) lines.shift();
    requireContent((role === 'answer') === Boolean(revealFor), hint + ': reveal-for обязателен только для главы answer');
    const entries = [];
    let parts, part, currentEntry;
    for (const line of lines) {
      if (/^<!-- source: .+ -->$/.test(line) && !parts) {
        requireContent(line !== '<!-- source: укажите издание и страницу или ссылку -->', hint + ': заполните источник');
        continue;
      }
      const entry = /^<!-- tatarbook:entry(?: ([a-z0-9-]+))? -->$/.exec(line);
      if (entry) {
        parts = new Map();
        currentEntry = { fields: parts, blockID: entry[1] };
        entries.push(currentEntry);
        part = undefined;
        continue;
      }
      const reveal = /^<!-- tatarbook:reveal (answer|translation|hint) -->$/.exec(line)?.[1];
      if (reveal) {
        requireContent(currentEntry?.blockID && !currentEntry.reveal && !parts.size,
          hint + ': reveal должен быть указан один раз после ID блока и до его содержимого');
        currentEntry.reveal = reveal;
        continue;
      }
      const anchor = /^<!-- tatarbook:reveal-for ([a-z0-9][a-z0-9-]*) -->$/.exec(line)?.[1];
      if (anchor) {
        requireContent(currentEntry?.reveal && !currentEntry.revealFor && !parts.size,
          hint + ': reveal-for следует один раз после reveal и перед содержимым');
        currentEntry.revealFor = anchor;
        continue;
      }
      requireContent(!line.startsWith('<!-- tatarbook:reveal'), hint + ': неизвестный вид reveal');
      const kind = kinds.find((k) => marker(k) === line);
      if (kind) {
        requireContent(parts && !parts.has(kind), hint + ': блок вне записи или повтор вида ' + kind);
        part = [];
        parts.set(kind, part);
      } else {
        requireContent(part || line === '', hint + ': блок должен начинаться с комментария tatarbook');
        part?.push(line);
      }
    }
    requireContent(entries.length > 0, hint + ': глава без записей');
    const contents = [];
    for (const { fields, blockID, reveal, revealFor } of entries) {
      requireContent(fields.size > 0, hint + ': пустая запись');
      if (fields.has('child')) {
        const child = body(fields.get('child'));
        requireContent(!blockID && fields.size === 1 && child.length === 1, hint + ': подраздел — одна локальная ссылка');
        const link = linkFromLine(child[0], hint);
        contents.push(await chapter(resolve(dirname(file), link.path), link.title));
        continue;
      }
      requireContent(blockID, hint + ': отсутствует ID блока');
      requireContent(Boolean(reveal) === Boolean(revealFor), hint + ': reveal требует явный reveal-for');
      contents.push(contentBlock(fields, blockID, hint, reveal, revealFor));
    }
    if (role && ['lesson', 'practice', 'reading'].includes(role)) {
      requireContent(contents.some(item => item.kind === 'block' && !item.reveal), hint + ': у урока нет материала');
    }
    return { id, kind: 'chapter', ...(role ? { role } : {}), ...(revealFor ? { revealFor } : {}), title: expectedTitle, contents };
  }

  const root = resolve(base, 'index.md');
  const index = await safeRead(root);
  requireContent(index.shift()?.startsWith('# '), 'book/index.md: ожидается заголовок');
  const content = [];
  for (const line of body(index)) {
    if (line === '') continue;
    const link = linkFromLine(line, 'book/index.md');
    content.push(await chapter(resolve(base, link.path), link.title));
  }
  requireContent(content.length > 0, 'Пустое оглавление');
  const files = captured ? [...captured.keys()].map(file => relative(base, file)) : await readdir(base, { recursive: true });
  for (const file of files) {
    if (file.endsWith('.md')) requireContent(seen.has(resolve(base, file)), 'Глава не включена в оглавление: ' + file);
  }
  return content;
}

export async function testsFromVault(folder, captured) {
  const base = absoluteFolder(folder);
  const files = captured ? [...captured.keys()].map(file => relative(base, file)) :
    (await readdir(base, { recursive: true, withFileTypes: true })).filter(file => file.name.endsWith('.md')).map(file => {
      requireContent(file.isFile(), file.name + ': нужен обычный файл');
      return relative(base, resolve(file.parentPath, file.name));
    });
  requireContent(files.every(file => dirname(file) === '.'),
    'Тесты: все Markdown-наборы должны находиться непосредственно в source/tests/');
  const names = files.sort();
  return Promise.all(names.map(async file => {
    const path = resolve(base, file);
    requireContent(captured || await realpath(path) === path, file + ': ссылка');
    const [header, ...sections] = (captured ? captured.get(path) : await readUtf8(path))
      .replaceAll('\r\n', '\n').trimEnd().split(/\n\n## (?=[a-z0-9][a-z0-9-]*\n\n<!-- quiz:)/);
    const title = /^# (.+)\n<!-- test ([a-z0-9-]+) -->\n<!-- quiz:catalog (rules|reading) ([a-z]+)(?: ([123]))? -->$/.exec(header);
    requireContent(title && sections.length, file + ': заголовок теста или вопросы');
    const quiz = { id: title[2], name: title[1], category: title[3], topic: title[4],
      ...(title[5] ? { level: Number(title[5]) } : {}) };
    requireContent(validQuizCatalog(quiz), file + ': неверная категория, тема или уровень');
    quiz.questions = sections.map(section => quizQuestion(section, file));
    return quiz;
  }));
}
