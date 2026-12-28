import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cp, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { libraryWorkFromMarkdown } from './library.mjs';
import { inspectPublication, preparePublication, nextVersion, captureSource, readPublished, componentPath } from './publication.mjs';

const source = [
  '# Fixture', '<!-- library:work lib-example -->', '<!-- library:author Author -->',
  '<!-- library:kind poem -->', '<!-- library:level 2 -->', '<!-- source: Synthetic parser fixture only, p. 1 -->', '',
  '## First section', '<!-- library:section lib-example-s1 -->', '<!-- library:paragraph lib-example-p1 -->',
  '<!-- library:arabic -->', '', '⁧نَوبتنده، ٧–١٠⁩', '⁧تكبرله‌نب.⁩  ', '',
  '<!-- library:cyrillic -->', '', 'Нәүбәтендә, 7–10', 'тәкәбберләнеп.  ', '',
  '### Nested section', '<!-- library:section lib-example-s2 -->', '<!-- library:paragraph lib-example-p2 -->',
  '<!-- library:arabic -->', '⁧سوز⁩', '<!-- library:cyrillic -->', 'Сүз', '',
].join('\n');

test('library authoring preserves exact marks, isolates, joiners, whitespace and internal lines', () => {
  const work = libraryWorkFromMarkdown(source, 'lib-example.md');
  assert.equal(work.id, 'lib-example');
  assert.equal(work.kind, 'poem');
  assert.equal(work.level, 2);
  assert.equal(work.sections[0].paragraphs[0].original.text.texts[0], '⁧نَوبتنده، ٧–١٠⁩\n⁧تكبرله‌نب.⁩  ');
  assert.equal(work.sections[0].paragraphs[0].readingTt, 'Нәүбәтендә, 7–10\nтәкәбберләнеп.  ');
  assert.equal(work.sections[0].sections[0].paragraphs[0].original.id, 'lib-example-p2');
  assert(!JSON.stringify(work).includes('Synthetic parser fixture only'));
});

test('library authoring keeps exact Cyrillic and Latin quotations within an Arabic original', () => {
  const mixed = source.replace('⁧تكبرله‌نب.⁩  ', '⁧تكبرله‌نب «ABC» «Абв».⁩  ');
  const work = libraryWorkFromMarkdown(mixed, 'lib-example.md');
  assert.equal(work.sections[0].paragraphs[0].original.text.texts[0], '⁧نَوبتنده، ٧–١٠⁩\n⁧تكبرله‌نب «ABC» «Абв».⁩  ');
  assert.throws(() => libraryWorkFromMarkdown(mixed.replace('⁧تكبرله‌نب «ABC» «Абв».⁩  ', '⁧تكبرله‌نب «ABCDEFGHIJKLMNOPQRSTUVWXYZ» «Абв».⁩  '), 'lib-example.md'), /преимущественно/);
});

test('library authoring rejects missing provenance, script, partner, and skipped section hierarchy', () => {
  for (const bad of [
    source.replace('<!-- source: Synthetic parser fixture only, p. 1 -->\n',''),
    source.replace('Synthetic parser fixture only, p. 1', 'unknown'),
    source.replace('⁧تكبرله‌نب.⁩  ', '⁧تكبرله‌نب.⁩  \n<!-- source: do not show -->'),
    source.replace('<!-- library:author Author -->\n',''),
    source.replace('<!-- library:level 2 -->','<!-- library:level 9 -->'),
    source.replace('### Nested section','#### Skipped section'),
    source.replace('<!-- library:cyrillic -->',''),
    source.replace('Нәүбәтендә, 7–10\nтәкәбберләнеп.  ','سوز'),
    source.replace('⁧نَوبتنده، ٧–١٠⁩\n⁧تكبرله‌نب.⁩  ','Сүз'),
  ]) assert.throws(() => libraryWorkFromMarkdown(bad, 'lib-example.md'));
  assert.throws(() => libraryWorkFromMarkdown(source, 'lib-other.md'));
});

const root = fileURLToPath(new URL('../', import.meta.url));
async function copied(t) {
  const folder = await mkdtemp(join(tmpdir(), 'tatarbook-library-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  await cp(root, join(folder, 'TatarBook'), { recursive: true });
  return join(folder, 'TatarBook');
}
const raw = (folder, name) => readPublished(folder, name);

test('schema requires exact descriptor/payload parity and unique required files', async () => {
  const fixtures = JSON.parse(await readFile(join(root,'tools/contract-fixtures.json'),'utf8'));
  const fixture = fixtures.find(f => f.id === 'library-valid-nested-links');
  const files = ['book','test','dictionary','library'].map(name => ({ name, path: componentPath(name, '0'.repeat(64)), version:'1.0.0', sha256:'0'.repeat(64) }));
  const work=fixture.library.works[0]; const {sections,...metadata}=work;
  const descriptor={...metadata,version:'1.0.0',path:`library/works/${work.id}/${'0'.repeat(64)}.json`,sha256:'0'.repeat(64)};
  const body={id:work.id,version:'1.0.0',sections,links:fixture.library.links};
  const packageData = { manifest:{schemaVersion:1,version:'1.0.0',files}, book:fixture.book, test:fixture.test, dictionary:fixture.dictionary,library:{version:'1.0.0',works:[descriptor]},libraryWorks:[body] };
  const python = process.env.TATARBOOK_SCHEMA_PYTHON || 'python3';
  const validate = data => execFileSync(python,[join(root,'tools/schema.py'),'--stdin'],{input:JSON.stringify(data),stdio:'pipe'});
  assert.doesNotThrow(() => validate(packageData));
  for (const mutate of [
    p => p.manifest.files.push(p.manifest.files.at(-1)),
    p => p.manifest.files = p.manifest.files.filter(f=>f.name!=='book'),
    p => p.manifest.files.at(-1).path = 'book.json',
    p => p.manifest.files.at(-1).path = 'content/library/'+'1'.repeat(64)+'.json',
    p => p.manifest.files.at(-1).path = 'content/book/'+'0'.repeat(64)+'.json',
    p => p.manifest.files.at(-1).version = '1.0.1',
    p => delete p.library,
    p => delete p.libraryWorks,
    p => p.library.works[0].path='library/works/lib-other/'+ '0'.repeat(64)+'.json',
    p => p.libraryWorks[0].version='1.0.1',
    p => p.manifest.files = p.manifest.files.filter(f=>f.name!=='library'),
  ]) { const broken=structuredClone(packageData);mutate(broken);assert.throws(()=>validate(broken)); }
});

test('initial library descriptor installs without rewriting core payloads; later edits only library version', async t => {
  const dir = await copied(t);
  const prior = JSON.parse(await raw(dir, 'manifest'));
  // Simulate the deliberate absence of library on a publication source.
  const core = { ...prior, files: prior.files.filter(f => f.name !== 'library') };
  await writeFile(join(dir, 'manifest.json'), JSON.stringify(core, null, 2) + '\n');
  await rm(join(dir, 'content/library'), { recursive: true, force: true });
  await rm(join(dir, 'library'), { recursive: true, force: true });
  const before = await Promise.all(['book','test','dictionary'].map(name => raw(dir,name)));
  const first = await inspectPublication(dir);
  assert.deepEqual(first.changes, ['library']);
  assert(first.newWorkNames.length > 0, 'Initial publication must stage actual immutable bodies');
  assert.deepEqual(await preparePublication(dir, first), [...first.newWorkNames.map(name=>name+'.json'), ...first.newComponentNames.map(name=>name+'.json'),'manifest.json']);
  const initial = JSON.parse(await raw(dir, 'manifest'));
  assert.equal(initial.version, nextVersion(core.version));
  assert.deepEqual(initial.files.filter(x => x.name !== 'library'), core.files);
  assert.equal(initial.files.find(x => x.name === 'library').version, '0.0.1');
  assert.deepEqual(await Promise.all(['book','test','dictionary'].map(name => raw(dir,name))), before);

  const file = (await readdir(join(dir,'source/library'))).find(f => f.endsWith('.md'));
  assert(file);
  const path = join(dir,'source/library',file);
  const md = await readFile(path,'utf8');
  const snapshot = await captureSource(dir);
  await writeFile(path, md.replace(/^# .+/, '# Fixture revised title'));
  assert.notEqual((await captureSource(dir)).snapshot, snapshot.snapshot);
  const second = await inspectPublication(dir);
  assert.deepEqual(second.changes, ['library']);
  await preparePublication(dir, second);
  const next = JSON.parse(await raw(dir,'manifest'));
  assert.equal(next.version, nextVersion(initial.version));
  assert.equal(next.files.find(x=>x.name==='library').version, '0.0.2');
  assert.deepEqual(next.files.filter(x=>x.name!=='library'), initial.files.filter(x=>x.name!=='library'));
  assert.deepEqual(await Promise.all(['book','test','dictionary'].map(name => raw(dir,name))), before);
  assert.deepEqual((await inspectPublication(dir)).changes, []);
  const catalog=JSON.parse(await raw(dir,'library'));
  const workID=file.slice(0,-3);
  const priorWork=catalog.works.find(w=>w.id===workID);
  const priorBytes=await readFile(join(dir,priorWork.path),'utf8');
  // Deliberate fixture-only source edit in a literal reading, not its metadata.
  const changed=await readFile(path,'utf8');
  await writeFile(path,changed.replace(/(<!-- library:cyrillic -->\n)([^\n]*)(\n)/,(_,a,b,c)=>a+b+'!'+c));
  const bodyUpdate=await inspectPublication(dir);
  assert.deepEqual(bodyUpdate.changes,['library']);
  assert.equal(bodyUpdate.newWorkNames.length,1);
  await preparePublication(dir,bodyUpdate);
  const newer=JSON.parse(await raw(dir,'library'));
  const newWork=newer.works.find(w=>w.id===workID);
  assert.equal(newWork.version,nextVersion(priorWork.version));
  assert.notEqual(newWork.path,priorWork.path);
  assert.equal(await readFile(join(dir,priorWork.path),'utf8'),priorBytes,'Old catalogue body must remain immutable and available');
  assert.deepEqual(newer.works.filter(w=>w.id!==workID),catalog.works.filter(w=>w.id!==workID));
  assert.deepEqual(await Promise.all(['book','test','dictionary'].map(name=>raw(dir,name))),before);
});

test('stale or orphaned library bytes cannot be silently published', async t => {
  const dir = await copied(t);
  const prior = JSON.parse(await raw(dir,'manifest'));
  const file=(await readdir(join(dir,'source/library'))).find(f=>f.endsWith('.md'));
  const path=join(dir,'source/library',file);
  const md=await readFile(path,'utf8');
  await writeFile(path,md.replace(/^# .+/, '# Revised title'));
  const plan=await inspectPublication(dir);
  await writeFile(path,md.replace(/^# .+/, '# Different revised title'));
  await assert.rejects(preparePublication(dir,plan), /Исходники изменились/);
  await writeFile(join(dir,'manifest.json'), JSON.stringify({...prior,files:prior.files.filter(f=>f.name!=='library')},null,2)+'\n');
  await assert.rejects(inspectPublication(dir), /Файл без записи/);
});
