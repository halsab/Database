import assert from 'node:assert/strict';
import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { basename, dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { bookFromVault, dictionaryFromTsv } from './content.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const source = resolve(root, 'source');
const config = JSON.parse(await readFile(resolve(root, 'config.json'), 'utf8'));
const previous = {};
for (const name of ['book', 'dictionary']) {
  previous[name] = JSON.parse(await readFile(resolve(root, name + '.json'), 'utf8'));
  const entry = config.files.find((record) => record.name === name);
  assert.equal(entry?.version, previous[name].version, 'Версии ' + name + ' в config и JSON должны совпадать');
}
const generated = {
  book: { version: previous.book.version, content: await bookFromVault(resolve(source, 'book')) },
  dictionary: { version: previous.dictionary.version, content: dictionaryFromTsv(await readFile(resolve(source, 'dictionary.tsv'), 'utf8')) },
};

const [mode, dir, ...extra] = process.argv.slice(2);
if (mode === '--check' && !dir && !extra.length) {
  assert.deepEqual(generated, previous, 'Источник должен воспроизводить действующий пакет');
  console.log('Совпадают: ' + generated.book.content.length + ' раздела книги и ' + generated.dictionary.content.length + ' строк словаря. Публикуемые JSON не менялись.');
} else if (mode === '--out' && dir && !extra.length) {
  const destination = resolve(await realpath(dirname(resolve(dir))), basename(resolve(dir)));
  const inside = (parent, child) => {
    const r = relative(parent, child);
    return r === '' || (r !== '..' && !r.startsWith('..' + sep) && !isAbsolute(r));
  };
  assert.ok(!inside(root, destination), 'Нужна новая папка вне TatarBook/');
  await mkdir(destination, { mode: 0o700 });
  for (const [name, data] of Object.entries(generated)) {
    await writeFile(resolve(destination, name + '.json'), JSON.stringify(data, null, 2) + '\n', { flag: 'wx' });
  }
  console.log('Пробный пакет в ' + destination + '. config, test и опубликованные файлы не изменены.');
} else {
  throw new Error('Использование: node TatarBook/tools/generate.mjs --check | --out НОВАЯ_ПАПКА');
}
