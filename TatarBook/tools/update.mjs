import assert from 'node:assert/strict';
import { appendFile, readFile, unlink, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { encodeTsvCell, dictionaryFromTsv } from './content.mjs';
import { inspectPublication, preparePublication, preview } from './publication.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const source = resolve(root, 'source');
const [command, ...args] = process.argv.slice(2);
const help = [
  'Из корня Database:',
  '  node TatarBook/tools/update.mjs new-chapter ИМЯ "Название"',
  '  node TatarBook/tools/update.mjs add-word "слово" "написание"',
  '  node TatarBook/tools/update.mjs preview',
  '  node TatarBook/tools/update.mjs prepare',
  '  Для dev-книги 0.1.xx: preview --dev-book-version / prepare --dev-book-version',
  '',
  'prepare готовит файлы локально; не выполняет git push и не трогает test.json.',
].join('\n');

if (command === 'new-chapter' && args.length === 2) {
  const [slug, title] = args;
  assert.match(slug, /^[a-z0-9][a-z0-9-]*$/);
  assert.notEqual(slug, 'index');
  assert.match(title, /^[^\[\]\r\n]+$/);
  assert.equal(title.trim(), title);
  const book = resolve(source, 'book');
  const path = resolve(book, slug + '.md');
  const index = resolve(book, 'index.md');
  const old = await readFile(index, 'utf8');
  assert.ok(old.endsWith('\n'), 'Добавьте перенос строки в конец оглавления');
  assert.ok(!old.includes('](' + slug + '.md)'));
  await writeFile(path, '# ' + title + '\n\n<!-- source: укажите издание и страницу или ссылку -->\n<!-- tatarbook:draft -->\n\n<!-- tatarbook:entry -->\n<!-- tatarbook:text -->\n', { flag: 'wx' });
  try {
    await appendFile(index, '- [' + title + '](' + slug + '.md)\n');
  } catch (err) {
    await unlink(path);
    throw err;
  }
  console.log('Глава добавлена в оглавление как черновик: TatarBook/source/book/' + slug + '.md');
  console.log('Заполните текст и источник; после проверки удалите комментарий tatarbook:draft.');
} else if (command === 'add-word' && args.length === 2) {
  const [tatar, oldTatar] = args;
  assert.ok(tatar.trim() && oldTatar.trim(), 'Оба написания обязательны');
  const path = resolve(source, 'dictionary.tsv');
  const old = await readFile(path, 'utf8');
  if (dictionaryFromTsv(old).some((item) => item.tatar === tatar && item.oldTatar === oldTatar)) {
    console.log('Такая пара уже есть. Словарь не изменён.');
  } else {
    const cells = [tatar, oldTatar].map(encodeTsvCell);
    if (['tatar\toldTatar\tru', 'tatar\toldTatar\tru\texplanationRu', 'tatar\toldTatar\tru\texplanationTt', 'tatar\toldTatar\tru\texplanationTt\treadingTt'].includes(old.split(/\r?\n/, 1)[0])) cells.push('null');
    await appendFile(path, (old.endsWith('\n') ? '' : '\n') + cells.join('\t') + '\n');
    console.log('Пара добавлена в TatarBook/source/dictionary.tsv. Укажите источник в PR.');
  }
} else if ((command === 'preview' || command === 'prepare') && (!args.length || (args.length === 1 && args[0] === '--dev-book-version'))) {
  const plan = await inspectPublication(root, { devBookVersion: args.length === 1 });
  console.log(preview(plan));
  if (command === 'prepare') {
    const files = await preparePublication(root, plan);
    console.log(files.length ? 'Проверьте diff перед PR: ' + files.join(', ') : 'Обновлять нечего.');
  } else console.log('Режим просмотра: файлы не изменены.');
} else if (!command || command === '--help') {
  console.log(help);
} else {
  throw new Error(help);
}
