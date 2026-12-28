import assert from 'node:assert/strict';
import { mkdir, realpath, writeFile } from 'node:fs/promises';
import { basename, dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { inspectPublication } from './publication.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const { changes, output, componentFiles, workFiles, warnings } = await inspectPublication(root);
for (const warning of warnings) console.warn(warning);

const [mode, dir, ...extra] = process.argv.slice(2);
if (mode === '--check' && !dir && !extra.length) {
  assert.deepEqual(changes, [], 'Выполните update.mjs prepare');
  console.log('Книга, тесты, словарь и manifest совпадают с источниками.');
} else if (mode === '--out' && dir && !extra.length) {
  const destination = resolve(await realpath(dirname(resolve(dir))), basename(resolve(dir)));
  const inside = (parent, child) => {
    const r = relative(parent, child);
    return r === '' || (r !== '..' && !r.startsWith('..' + sep) && !isAbsolute(r));
  };
  assert.ok(!inside(root, destination), 'Нужна новая папка вне TatarBook/');
  await mkdir(destination, { mode: 0o700 });
  for (const [name, data] of Object.entries({ manifest: output.manifest, ...componentFiles, ...workFiles })) {
    const file=resolve(destination,name+'.json');
    await mkdir(dirname(file),{recursive:true});
    await writeFile(file,data,{flag:'wx'});
  }
  console.log('Пробный пакет в ' + destination + '. опубликованные файлы не изменены.');
} else {
  throw new Error('Использование: node TatarBook/tools/generate.mjs --check | --out НОВАЯ_ПАПКА');
}
