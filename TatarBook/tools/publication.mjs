import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, readdir, rename, mkdir, rm, writeFile, realpath, lstat } from 'node:fs/promises';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { execFileSync } from 'node:child_process';
import { bookFromVault, dictionaryFromTsv, testsFromVault, validQuizCatalog, visibleString, visibleChoice, decodeUtf8, readUtf8 } from './content.mjs';

import { validateWordAnchor } from './word-anchors.mjs';
import { libraryFromVault, hasArabic, hasCyrillic, hasArabicMajority, validSourceLocator, sourceLocators } from './library.mjs';

const requiredNames = ['book', 'test', 'dictionary'];
const names = [...requiredNames, 'library'];
const encode = value => JSON.stringify(value) + '\n';
const digest = text => createHash('sha256').update(text).digest('hex');
const read = (root, name) => readUtf8(join(root, name + '.json'));

// Only the manifest is mutable. All component and work payloads are content-addressed.
export function componentPath(name, sha256) {
  assert(names.includes(name) && typeof sha256 === 'string' && sha256.length === 64 && /^[0-9a-f]{64}$/.test(sha256), 'Недопустимый адрес части курса');
  return `content/${name}/${sha256}.json`;
}
function componentName(entry, allowLegacy = false) {
  const path = componentPath(entry.name, entry.sha256);
  assert(entry.path === path || (allowLegacy && entry.path === entry.name + '.json'),
    'Некорректная запись: ' + entry.path);
  return entry.path.slice(0, -5);
}
export async function publishedPath(root, name) {
  if (name === 'manifest') return join(root, 'manifest.json');
  const manifest = JSON.parse(await read(root, 'manifest'));
  const entry = manifest.files.find(file => file.name === name);
  assert(entry, 'Нет записи в манифесте: ' + name);
  return join(root, componentName(entry) + '.json');
}
export async function readPublished(root, name) {
  return readUtf8(await publishedPath(root, name));
}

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
function visibleBlock(node) {
  const values = [];
  for (const [kind, field] of [['text', node.text], ['list', node.list]]) {
    if (!field) continue;
    if (field.style !== undefined && field.style !== (kind === 'text' ? 'arabic' : 'ordered')) return false;
    if (field.style === 'ordered' && (!Array.isArray(field.texts) || !field.texts.length ||
        field.texts.some(value => typeof value !== 'string' || /^\s*[0-9]+\.\s/.test(value)))) return false;
    const strings = [field.title, field.footer, ...(field.texts ?? [])].filter(value => value !== undefined);
    if (!strings.length || !strings.every(visibleString)) return false;
    values.push(...strings);
  }
  if (node.rule !== undefined) {
    if (!node.rule.length || !node.rule.every(visibleString)) return false;
    values.push(...node.rule);
  }
  for (const table of [node.hTable, node.vTable]) {
    if (table === undefined) continue;
    if (!table.length) return false;
    for (const row of table) {
      const strings = [row.head, ...(row.rows ?? [])];
      if (!strings.every(visibleString)) return false;
      values.push(...strings);
    }
  }
  return values.length > 0;
}

export function validate({ book, test, dictionary, library }) {
  const ids = new Map();
  const visibleArabicBlocks = new Set();
  const libraryIDs = new Set();
  const libraryParagraphIDs = new Set();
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
        assert(!withinReveal, node.id + ': вложенная глава внутри разбора не отображается');
        assert(visibleString(node.title), node.id + ': пустой заголовок главы');
        visit(node.contents, withinReveal || reveal);
      } else {
        assert(node.kind === 'block' && visibleBlock(node), node.id + ': нет видимого текста блока');
        if (!withinReveal && !reveal && node.text?.style === 'arabic') visibleArabicBlocks.add(node.id);
      }
    }
  }
  assert(Array.isArray(book.content) && book.content.every(node => node.kind === 'chapter'), 'Корень книги должен содержать только главы');
  visit(book.content);
  assert(test.content.length && dictionary.content.length);
  for (const word of dictionary.content) {
    add(word, 'word');
    assert(visibleString(word.tatar) && visibleString(word.oldTatar), word.id + ': пустое написание');
  }
  for (const quiz of test.content) {
    add(quiz, 'test');
    assert(visibleString(quiz.name) && quiz.questions.length, quiz.id + ': пустой тест');
    assert(validQuizCatalog(quiz), quiz.id + ': неверная категория, тема или уровень');
    for (const q of quiz.questions) {
      add(q, 'question');
      for (const field of ['context', 'prompt', 'explanation']) {
        const blocks = q[field];
        if (field !== 'prompt' && blocks === undefined) continue;
        assert(Array.isArray(blocks) && blocks.length, q.id + ': пустой раздел ' + field);
        for (const block of blocks) {
          assert(block.kind === 'block' && !isReveal(block) && block.revealFor === undefined &&
            visibleBlock(block), q.id + ': неверный контент ' + field);
          add(block, 'block');
          if (field === 'context' && block.text?.style === 'arabic') visibleArabicBlocks.add(block.id);
        }
      }
      const options = new Map();
      const choices = new Set();
      for (const option of q.options) {
        add(option, 'option', options);
        assert(visibleString(option.text), q.id + ': пустой вариант');
        const choice = visibleChoice(option.text);
        assert(!choices.has(choice), q.id + ': совпадающие варианты');
        choices.add(choice);
      }
      assert(options.size >= 2 && q.options.filter(o => o.isCorrect).length === 1, q.id + ': нужен один правильный ответ');
    }
  }
  if (library !== undefined) {
    function addLibrary(item, kind) {
      add(item, kind);
      libraryIDs.add(item.id);
    }
    function visitLibrary(sections, root = true) {
      assert(Array.isArray(sections) && sections.length, 'Библиотека: нет разделов');
      for (const section of sections) {
        assert(section.title !== undefined ? visibleString(section.title) : root && sections.length === 1,
          section.id + ': заголовок обязателен для вложенных или нескольких разделов');
        assert(Array.isArray(section.paragraphs) && (section.paragraphs.length || section.sections?.length),
          section.id + ': пустой раздел');
        addLibrary(section, 'chapter');
        for (const paragraph of section.paragraphs) {
          const block = paragraph.original;
          assert(block?.kind === 'block' && block.role === undefined && block.title === undefined &&
            block.contents === undefined && block.reveal === undefined && block.revealFor === undefined &&
            block.list === undefined && block.hTable === undefined && block.vTable === undefined && block.rule === undefined &&
            block.text?.style === 'arabic' && block.text.title === undefined && block.text.footer === undefined &&
            Array.isArray(block.text.texts) && block.text.texts.length === 1 &&
            visibleString(block.text.texts[0]) && hasArabic(block.text.texts[0]) &&
            visibleString(paragraph.readingTt) && hasCyrillic(paragraph.readingTt) && !hasArabic(paragraph.readingTt),
            section.id + ': нужна выровненная пара оригинала и кириллического прочтения');
          addLibrary(block, 'block');
          libraryParagraphIDs.add(block.id);
          visibleArabicBlocks.add(block.id);
        }
        if (section.sections !== undefined) visitLibrary(section.sections, false);
      }
    }
    assert(Array.isArray(library.works) && library.works.length && Array.isArray(library.links), 'Пустая библиотека');
    for (const work of library.works) {
      assert(visibleString(work.title) && visibleString(work.author) && ['poem','prose'].includes(work.kind) && [1,2,3].includes(work.level),
        work.id + ': неверные метаданные произведения');
      addLibrary(work, 'chapter');
      visitLibrary(work.sections);
      assert(hasArabicMajority(work.sections), work.id + ': оригинал должен быть преимущественно арабографическим');
    }
    // A collection is a lightweight source roster, not another work payload.
    // Ready chapter IDs already belong to works; reserve future ones too.
    if (library.collections !== undefined) {
      assert(Array.isArray(library.collections), 'Некорректный список сборников');
      const works = new Map(library.works.map(work => [work.id, work]));
      const owned = new Set();
      const exactKeys = (value, names) => value && typeof value === 'object' && !Array.isArray(value) &&
        Object.keys(value).length === names.length && names.every(name => Object.hasOwn(value, name));
      for (const collection of library.collections) {
        assert(exactKeys(collection, ['id','title','author','kind','level','source','chapters']) &&
          visibleString(collection.title) && visibleString(collection.author) &&
          ['poem','prose'].includes(collection.kind) && [1,2,3].includes(collection.level) &&
          validSourceLocator(collection.source) && Array.isArray(collection.chapters) && collection.chapters.length,
          'Некорректные метаданные сборника');
        addLibrary(collection, 'chapter');
        let ready = 0, unavailable = false;
        for (const chapter of collection.chapters) {
          assert(exactKeys(chapter, ['id','title','source']) && visibleString(chapter.title) &&
            validSourceLocator(chapter.source) && !owned.has(chapter.id),
            'Некорректная или повторная глава сборника');
          owned.add(chapter.id);
          const work = works.get(chapter.id);
          if (work) {
            assert(!unavailable, collection.id + ': главы публикуются строго по порядку');
            assert(work.title === chapter.title && work.author === collection.author &&
              work.kind === collection.kind && work.level === collection.level,
              chapter.id + ': метаданные главы не совпадают со сборником');
            ready++;
          } else {
            addLibrary(chapter, 'chapter');
            unavailable = true;
          }
        }
        assert(ready > 0, collection.id + ': сборник без опубликованных глав');
      }
    }
  }
  const seen = new Set();
  const paragraphCache = new Map();
  for (const [links, libraryLinks] of [[book.links, false], [library?.links ?? [], true]]) for (const link of links) {
    assert(libraryLinks ? libraryParagraphIDs.has(link.from) && link.kind === 'word' && link.anchor !== undefined :
      !libraryIDs.has(link.from) && !libraryIDs.has(link.to), 'Неверная область ссылки: ' + JSON.stringify(link));
    const source = ids.get(link.from);
    assert(source && ids.has(link.to) && ids.get(link.to).kind === link.kind && link.from !== link.to, 'Ссылка: ' + JSON.stringify(link));
    const key = JSON.stringify([link.from, link.to, link.anchor === undefined ? link.surface : [link.anchor?.paragraph, link.anchor?.token]]);
    assert(!seen.has(key), 'Повтор ссылки: ' + key);
    seen.add(key);
    if (link.anchor !== undefined) {
      assert(visibleArabicBlocks.has(link.from), 'Интерактивная ссылка вне обычного текста книги или контекста вопроса: ' + key);
      validateWordAnchor(link, source, paragraphCache);
    } else if (link.surface !== undefined) {
      assert(link.kind === 'word' && visibleString(link.surface) && source.item.text?.texts?.some(s => s.includes(link.surface)), key);
    }
  }
}

// Both fingerprint and parser consume these exact bytes, not separately
// reopened files (an A -> B -> A edit during parsing must never publish B).
export async function captureSource(root) {
  const source = resolve(root, 'source');
  const files = ['dictionary.tsv', 'links.json', 'library/links.json'].map(name => join(source, name));
  const collectionPath = join(source, 'library/collections.json');
  try { await lstat(collectionPath); files.push(collectionPath); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }

  for (const section of ['book', 'tests', 'library']) {
    const dir = join(source, section);
    for (const item of await readdir(dir, { recursive: true, withFileTypes: true })) {
      if (item.name.endsWith('.md')) files.push(join(item.parentPath, item.name));
    }
  }
  const entries = await Promise.all(files.sort().map(async path => {
    assert((await lstat(path)).isFile() && await realpath(path) === path, path + ': нужен обычный файл без символьных ссылок');
    const bytes = await readFile(path);
    return [path, digest(bytes), decodeUtf8(bytes, relative(source, path))];
  }));
  const filesByPath = new Map(entries.map(([path, , text]) => [path, text]));
  const section = name => new Map([...filesByPath].filter(([path]) => path.startsWith(join(source, name) + sep)));
  return {
    snapshot: digest(JSON.stringify(entries.map(([path, sha]) => [relative(source, path), sha]))),
    book: section('book'),
    tests: section('tests'),
    library: section('library'),
    libraryLinks: filesByPath.get(join(source, 'library/links.json')),
    libraryCollections: filesByPath.get(collectionPath),
    tsv: filesByPath.get(join(source, 'dictionary.tsv')),
    links: filesByPath.get(join(source, 'links.json')),
  };
}

async function fingerprint(root) { return (await captureSource(root)).snapshot; }

async function assertAbsent(path) {
  try { await lstat(path); }
  catch (error) { if (error.code === 'ENOENT') return; throw error; }
  throw new Error('Файл без записи в манифесте: ' + path);
}

async function assertUnlocked(root) {
  const stage = join(root, '.publication-lock');
  try {
    await lstat(stage);
  } catch (error) {
    if (error.code === 'ENOENT') return;
    throw error;
  }
  throw new Error('Обнаружен .publication-lock: проверьте, завершился ли другой prepare. После аварии восстановите согласованный пакет из Git, затем удалите каталог блокировки (см. README).');
}

const workPath = (id, hash) => `library/works/${id}/${hash}.json`;
function validDescriptor(descriptor) {
  assert(/^[a-z0-9][a-z0-9-]*$/.test(descriptor.id) && /^[0-9a-f]{64}$/.test(descriptor.sha256) &&
    descriptor.path === workPath(descriptor.id, descriptor.sha256), 'Недопустимый адрес литературного текста');
  validateVersion(descriptor.version);
}
async function readImmutable(root, name) {
  const path = join(root, name + '.json');
  let stat;
  try { stat = await lstat(path); }
  catch (error) { if (error.code === 'ENOENT') return undefined; throw error; }
  assert(stat.isFile() && await realpath(path) === path, path + ': нужен обычный неизменяемый файл');
  return read(root, name);
}
async function checkDirectories(...directories) {
  for (const dir of directories) {
    try { assert((await lstat(dir)).isDirectory() && await realpath(dir) === dir, dir + ': нужна обычная папка'); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
}
const checkWorkDirectories = (root, id) => checkDirectories(join(root,'library'), join(root,'library/works'), join(root,'library/works',id));
const checkComponentDirectories = (root, name) => checkDirectories(join(root,'content'), join(root,'content',name));

// The full source graph has already passed global validation. Package only
// lightweight metadata in the catalog component, and each exact work at a hash path.
async function splitLibrary(root, source, prior, originals) {
  const priorByID = new Map(), workFiles = {}, newWorkNames = [];
  if (prior !== undefined) assert(Array.isArray(prior.works) && prior.works.length, 'Пустой предыдущий каталог');
  for (const descriptor of prior?.works ?? []) {
    validDescriptor(descriptor);
    assert(!priorByID.has(descriptor.id), 'Повтор ID произведения');
    const name=descriptor.path.slice(0,-5), bytes=await readImmutable(root,name);
    assert(bytes !== undefined && digest(bytes) === descriptor.sha256, 'Повреждён литературный текст ' + descriptor.id);
    const payload=JSON.parse(bytes);
    assert(payload.id === descriptor.id && payload.version === descriptor.version, 'Несовпадение ID/версии литературного текста');
    originals[name]=bytes;
    priorByID.set(descriptor.id,{descriptor,bytes});
  }
  function* paragraphs(sections) {
    for (const section of sections) {
      yield* section.paragraphs;
      yield* paragraphs(section.sections ?? []);
    }
  }
  const works=[];
  for (const work of source.works) {
    await checkWorkDirectories(root,work.id);
    const ids=new Set([...paragraphs(work.sections)].map(p=>p.original.id));
    const links=source.links.filter(link=>ids.has(link.from));
    const old=priorByID.get(work.id);
    let version=old?.descriptor.version ?? '0.0.1';
    let bytes=encode({id:work.id,version,sections:work.sections,links});
    if (old && bytes !== old.bytes) {
      version=nextVersion(version);
      bytes=encode({id:work.id,version,sections:work.sections,links});
    }
    const sha256=digest(bytes), path=workPath(work.id,sha256), name=path.slice(0,-5);
    const existing=await readImmutable(root,name);
    if (existing === undefined) newWorkNames.push(name);
    else {
      assert.equal(existing,bytes,'Нельзя перезаписать неизменяемый литературный текст ' + path);
      originals[name]=existing;
    }
    workFiles[name]=bytes;
    const {id,title,author,kind,level}=work;
    works.push({id,title,author,kind,level,version,path,sha256});
  }
  return {works,workFiles,newWorkNames};
}

function validateSchema(root, output, workFiles = {}) {
  const python = process.env.TATARBOOK_SCHEMA_PYTHON || 'python3';
  const data = Object.fromEntries(Object.entries(output).map(([name, value]) => [name, JSON.parse(value)]));
  if (data.library) data.libraryWorks = Object.values(workFiles).map(JSON.parse);
  execFileSync(python, [join(root, 'tools/schema.py'), '--stdin'], { input: JSON.stringify(data), stdio: ['pipe', 'pipe', 'inherit'] });
}

export async function inspectPublication(root) {
  await assertUnlocked(root);
  root = await realpath(root);
  const captured = await captureSource(root);
  const { snapshot, tsv } = captured;
  const source = join(root, 'source');
  const draft = {
    book: { content: await bookFromVault(join(source, 'book'), captured.book), links: JSON.parse(captured.links) },
    test: { content: await testsFromVault(join(source, 'tests'), captured.tests) },
    dictionary: { content: dictionaryFromTsv(tsv) },
    library: { works: await libraryFromVault(join(source, 'library'), captured.library), links: JSON.parse(captured.libraryLinks) },
  };
  if (captured.libraryCollections !== undefined) draft.library.collections = JSON.parse(captured.libraryCollections);
  validate(draft);
  for (const collection of draft.library.collections ?? []) {
    for (const chapter of collection.chapters) {
      const markdown = captured.library.get(join(source, 'library', chapter.id + '.md'));
      if (markdown !== undefined) {
        assert(sourceLocators(markdown).includes(chapter.source),
          chapter.id + ': локатор оглавления отсутствует в источнике главы');
      }
    }
  }
  assert.equal(await fingerprint(root), snapshot, 'Исходники изменились во время чтения');
  const warnings = draft.dictionary.content.filter(item => item.tatar.split(/\p{White_Space}+/u).some(token =>
    /\p{Script=Cyrillic}/u.test(token) && /\p{Script=Arabic}/u.test(token)))
    .map(item => item.id + ': смешение кириллицы и арабской графики в tatar; проверьте источник');
  const old = await read(root, 'manifest');
  const previous = JSON.parse(old);
  assert(previous.schemaVersion === 1 && Array.isArray(previous.files) &&
    new Set(previous.files.map(f => f.name)).size === previous.files.length &&
    requiredNames.every(name => previous.files.some(f => f.name === name)) &&
    previous.files.every(f => names.includes(f.name)), 'Некорректный манифест');
  validateVersion(previous.version);
  const files = [];
  const changes = [];
  const originals = { manifest: old };
  const output = {};
  const componentFiles = {}, newComponentNames = [], legacyNames = [];
  let workFiles={}, newWorkNames=[];
  for (const name of names) {
    await checkComponentDirectories(root, name);
    const entry = previous.files.find(f => f.name === name);
    let version, oldBytes;
    if (!entry && name === 'library') {
      await assertAbsent(join(root, 'library.json'));
      await assertAbsent(join(root, 'content/library'));
      version='0.0.1';
    } else {
      assert(entry, 'Нет записи в манифесте: ' + name);
      const priorName=componentName(entry, true);
      version=validateVersion(entry.version);
      oldBytes=await readImmutable(root, priorName);
      assert(oldBytes !== undefined && digest(oldBytes) === entry.sha256, 'Повреждён пакет ' + entry.path);
      assert.equal(JSON.parse(oldBytes).version,version,'Несовпадение версии ' + entry.path);
      originals[priorName]=oldBytes;
      if (entry.path === name + '.json') legacyNames.push(priorName);
    }
    let body=draft[name];
    if (name==='library') {
      const split=await splitLibrary(root,draft.library,entry ? JSON.parse(oldBytes) : undefined,originals);
      body={works:split.works};
      if (draft.library.collections?.length) body.collections=draft.library.collections;
      workFiles=split.workFiles;newWorkNames=split.newWorkNames;
    }
    const contentChanged=!entry || encode({version,...body})!==oldBytes;
    const data={version:contentChanged && entry ? nextVersion(version) : version,...body};
    const bytes=encode(data), sha256=digest(bytes), path=componentPath(name, sha256), immutableName=path.slice(0,-5);
    if (contentChanged || entry.path !== path) changes.push(name);
    const existing=await readImmutable(root, immutableName);
    if (existing === undefined) newComponentNames.push(immutableName);
    else {
      assert.equal(existing, bytes, 'Нельзя перезаписать неизменяемую часть курса ' + path);
      originals[immutableName]=existing;
    }
    output[name]=bytes;
    componentFiles[immutableName]=bytes;
    files.push({name,path,version:data.version,sha256});
  }
  const version = changes.length ? nextVersion(previous.version) : previous.version;
  output.manifest = JSON.stringify({ schemaVersion: 1, version, files }, null, 2) + '\n';
  if (!changes.length) assert.equal(output.manifest, old, 'Неверный манифест');
  validateSchema(root, output, workFiles);
  return { changes, originals, output, componentFiles, newComponentNames, legacyNames, workFiles, newWorkNames, version, snapshot, warnings };
}

export function preview({ changes, version, warnings = [] }) {
  return ['Версия ' + version + ' · ' + (changes.join(', ') || 'без изменений'), ...warnings].join('\n');
}

export async function preparePublication(root, { changes, originals, output, componentFiles, newComponentNames, legacyNames, workFiles = {}, newWorkNames = [], snapshot }) {
  root = await realpath(root);
  await assertUnlocked(root);
  assert.equal(await fingerprint(root), snapshot, 'Исходники изменились после расчёта плана');
  if (!changes.length) return [];
  validateSchema(root, output, workFiles);
  const stage = join(root, '.publication-lock');
  try { await mkdir(stage, { mode: 0o700 }); }
  catch (error) {
    if (error.code === 'EEXIST') await assertUnlocked(root);
    throw error;
  }
  const keys = [...newWorkNames, ...newComponentNames, 'manifest'];
  try {
    for (const k of keys) {
      const stagedPath=join(stage,k+'.json');
      await mkdir(dirname(stagedPath), {recursive:true});
      await writeFile(stagedPath, workFiles[k] ?? componentFiles[k] ?? output[k]);
    }
    for (const name of names) await checkComponentDirectories(root, name);
    for (const k of newWorkNames) await checkWorkDirectories(root, k.split('/')[2]);
    for (const [k, text] of Object.entries(originals)) assert.equal(await readImmutable(root, k), text, 'Изменён ' + k);
    for (const k of keys) if (!(k in originals)) await assertAbsent(join(root, k + '.json'));
    assert.equal(await fingerprint(root), snapshot, 'Исходники изменились после расчёта плана');
    const written = [], removedLegacy = [];
    try {
      for (const k of keys) {
        const path=join(root,k+'.json');
        await mkdir(dirname(path),{recursive:true});
        await rename(join(stage,k+'.json'),path);
        written.push(k);
      }
      assert.equal(await fingerprint(root), snapshot, 'Исходники изменились во время записи');
      // Fixed-name legacy files are only consumed during the one-time migration.
      // Remove them after the manifest points exclusively at immutable paths.
      for (const name of legacyNames) {
        await rm(join(root, name + '.json'));
        removedLegacy.push(name);
      }
    } catch (error) {
      // Restore legacy targets before rolling the manifest back. Old immutable
      // paths never enter the write set. Only unpublished staged files may be removed.
      for (const k of removedLegacy) await writeFile(join(root, k + '.json'), originals[k]);
      for (const k of written.reverse()) {
        if (k in originals) {
          const restored=join(stage, 'restore-'+k+'.json');
          await mkdir(dirname(restored), {recursive:true});
          await writeFile(restored, originals[k]);
          await rename(restored, join(root, k + '.json'));
        } else await rm(join(root, k + '.json'), { force: true });
      }
      throw error;
    }
  } finally { await rm(stage, { recursive: true, force: true }); }
  return keys.map(k => k + '.json');
}
