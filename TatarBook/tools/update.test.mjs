import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { dictionaryFromTsv, encodeTsvCell, testsFromVault } from './content.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));

async function copyFixture(t) {
  const parent = await mkdtemp(join(tmpdir(), 'tatarbook-publication-'));
  t.after(() => rm(parent, { recursive: true, force: true }));
  const dir = join(parent, 'TatarBook');
  await cp(root, dir, { recursive: true });
  const invoke = (...args) => execFileSync(process.execPath, [join(dir, 'tools/update.mjs'), ...args], { encoding: 'utf8', stdio: 'pipe' });
  const raw = (name) => readPublished(dir, name);
  const data = async (name) => JSON.parse(await raw(name));
  return { dir, invoke, raw, data };
}

import { validate, inspectPublication, preparePublication, validateVersion, nextVersion, captureSource, readPublished, publishedPath } from './publication.mjs';

test('single-file versions, draft guard, idempotency, independent dictionary', async t => {
  const f = await copyFixture(t);
  const old = await f.data('manifest');
  const quiz = await f.raw('test');
  const words = await f.raw('dictionary');
  f.invoke('new-chapter', 'fixture-lesson', 'Глава');
  assert.throws(() => f.invoke('prepare'), /черновик/);
  const file = join(f.dir, 'source/book/fixture-lesson.md');
  await writeFile(file, (await readFile(file, 'utf8')).replace('<!-- tatarbook:draft -->','').replace('<!-- source: укажите издание и страницу или ссылку -->', '<!-- source: Fixture test only, p. 1 -->') + 'Абзац.\n');
  f.invoke('prepare');
  assert.equal((await f.data('manifest')).version, nextVersion(old.version));
  assert.equal(await f.raw('dictionary'), words);
  assert.equal(await f.raw('test'), quiz);
  const book = await f.raw('book');
  f.invoke('add-word', 'example-word-for-test', ' اب ');
  assert.match(f.invoke('add-word', 'example-word-for-test', ' اب '), /уже есть/);
  f.invoke('prepare');
  assert.equal(await f.raw('book'), book);
  assert.equal((await f.data('dictionary')).content.at(-1).oldTatar, ' اب ');
  assert.match(f.invoke('prepare'), /Обновлять нечего/);
  assert.equal((await f.data('manifest')).version, nextVersion(nextVersion(old.version)));
});

test('reject stale publication and damaged checksums', async t => {
  const f = await copyFixture(t);
  f.invoke('add-word', 'fixture', 'fixture');
  const plan = await inspectPublication(f.dir);
  await writeFile(await publishedPath(f.dir,'dictionary'), '{}');
  await assert.rejects(preparePublication(f.dir, plan), /Изменён/);
  await assert.rejects(inspectPublication(f.dir), /Повреждён/);
});

test('reject duplicate IDs, missing targets, invalid word spans and ambiguous grading', async () => {
  const data = {};
  for (const k of ['book','test','dictionary']) data[k] = JSON.parse(await readPublished(root,k));
  validate(data);
  const broken = mutate => {
    const copy = structuredClone(data);
    mutate(copy);
    assert.throws(() => validate(copy));
  };
  broken(x => x.dictionary.content.push(x.dictionary.content[0]));
  broken(x => x.book.links.push({from:x.book.content[0].id, to:'missing', kind:'question'}));
  broken(x => x.book.links.push({from:x.book.content[0].id, to:x.dictionary.content[0].id, kind:'word', surface:'missing'}));
  broken(x => x.test.content[0].questions[0].options.forEach(o => o.isCorrect = true));
});

test('editing a test keeps its IDs and increments only the test and package versions', async t => {
  const f = await copyFixture(t);
  const old = await f.data('manifest');
  const before = await f.data('test');
  const path = join(f.dir, 'source/tests/001-t001.md');
  const md = await readFile(path, 'utf8');
  await writeFile(path, md.replace(/^# .+/, '# Fixture'));
  f.invoke('prepare');
  const next = await f.data('manifest');
  assert.equal(next.version, nextVersion(old.version));
  for (const entry of old.files) {
    const changed = next.files.find(x => x.name === entry.name);
    if (entry.name === 'test') assert.equal(changed.version, nextVersion(entry.version));
    else assert.deepEqual(changed, entry);
  }
  before.content[0].name = 'Fixture';
  assert.deepEqual((await f.data('test')).content, before.content);
  await writeFile(path, md.replace('- [x]', '- [ ]'));
  assert.throws(() => f.invoke('prepare'), /правильный ответ/);
  assert.deepEqual(await f.data('manifest'), next);
});

test('canonical three-part versions bump only patch, rejecting malformed or overflowing versions', () => {
  assert.equal(nextVersion('0.12.9'), '0.12.10');
  assert.equal(nextVersion('2.0.0'), '2.0.1');
  for (const value of ['1.2', '1.2.3.4', '01.2.3', '1.02.3', '1.2.03', '1.2.-1', '1.2.3\n', '1.2.9007199254740992', 1]) {
    assert.throws(() => validateVersion(value));
  }
  assert.throws(() => nextVersion('1.2.9007199254740991'));
});

test('one visible sibling owner per reveal, with explicit binding and visible payload', () => {
  const b = (id, fields = {}) => ({ id, kind: 'block', ...fields });
  const owner = b('b1', { text: { texts: ['Question'] } });
  const helper = b('b2', { reveal: 'answer', revealFor: 'b1', text: { texts: ['Answer'] } });
  const secondOwner = b('b3', { text: { texts: ['Another question'] } });
  const data = {
    book: { content: [{ id: 'l1', kind: 'chapter', title: 'Lesson', contents: [owner, secondOwner, helper] }], links: [] },
    test: { content: [{ id: 't1', name: 'Test', category: 'rules', topic: 'alphabet', questions: [{ id: 'q1', prompt: [{ id: 'q1-prompt', kind: 'block', text: { texts: ['Question'] } }], options: [{ id: 'a1', text: 'Right', isCorrect: true }, { id: 'a2', text: 'Wrong', isCorrect: false }] }] }] },
    dictionary: { content: [{ id: 'w1', tatar: 'сүз', oldTatar: 'سوز' }] },
  };
  validate(data);
  const invalid = mutate => {
    const copy = structuredClone(data);
    mutate(copy.book.content[0].contents);
    assert.throws(() => validate(copy));
  };
  invalid(nodes => { delete nodes[2].revealFor; });
  invalid(nodes => { nodes[2].revealFor = 'missing'; });
  invalid(nodes => { nodes[2].revealFor = 'b2'; });
  invalid(nodes => { nodes.push(b('b4', { ...helper, id: 'b4' })); });
  invalid(nodes => { nodes[2].text = { style: 'arabic' }; });
  invalid(nodes => { nodes[2].text = { texts: [' \u200f '] }; });
  invalid(nodes => { nodes[2].text = { texts: ['Answer', '\u200f'] }; });
  invalid(nodes => { nodes[0].revealFor = 'b3'; });
  const chapter = { id: 'l2', kind: 'chapter', role: 'answer', revealFor: 'b1', title: 'Answer', contents: [b('b4', { text: { texts: ['Answer'] } })] };
  const copy = structuredClone(data);
  copy.book.content[0].contents[2] = chapter;
  validate(copy);
  copy.book.content[0].contents.push(helper);
  assert.throws(() => validate(copy));
});

test('reject invisible/duplicate quiz choices and invisible dictionary spellings', async () => {
  const data = Object.fromEntries(await Promise.all(['book','test','dictionary'].map(async k => [k, JSON.parse(await readPublished(root,k))])));
  const bad = (mutate, error) => {
    const copy = structuredClone(data);
    mutate(copy, copy.test.content[0].questions[0]);
    assert.throws(() => validate(copy), error);
  };
  bad((_, q) => q.prompt[0].text.texts = ['\u200f'], /неверный контент/);
  bad((_, q) => q.options[0].text = '\u0000', /пустой вариант/);
  bad((_, q) => q.options[0].text = q.options[1].text + '\u200f', /совпадающие/);
  bad(d => d.dictionary.content[0].oldTatar = ' \t', /пустое написание/);
  bad(d => {
    const find = nodes => {
      for (const n of nodes) {
        if (n.role === 'answer') return n;
        const child = find(n.contents ?? []);
        if (child) return child;
      }
    };
    find(d.book.content).contents.push({
      id: 'fixture-chapter', kind: 'chapter', title: 'Nested',
      contents: [{id:'fixture-block',kind:'block',text:{texts:['Nested answer']}}]
    });
  }, /вложенная глава/);
});

test('schema-invalid staged output rejected before replacing any published file', async t => {
  const f = await copyFixture(t);
  const links = join(f.dir, 'source/links.json');
  const data = JSON.parse(await readFile(links));
  data[0].unexpected = true;
  await writeFile(links, JSON.stringify(data));
  const before = await Promise.all(['manifest','book','test','dictionary'].map(f.raw));
  assert.throws(() => f.invoke('prepare'), /ValidationError/);
  assert.deepEqual(await Promise.all(['manifest','book','test','dictionary'].map(f.raw)), before);
});

test('a stale source plan is rejected without replacing the active files', async t => {
  const f = await copyFixture(t);
  const file = join(f.dir, 'source/book/foundations/00-intro.md');
  const text = await readFile(file, 'utf8');
  await writeFile(file, text.replace('## Бу дәреслек кем өчен?', '## AA'));
  const plan = await inspectPublication(f.dir);
  await writeFile(file, text.replace('## Бу дәреслек кем өчен?', '## BB'));
  const before = await f.raw('book');
  await assert.rejects(preparePublication(f.dir, plan), /Исходники изменились/);
  assert.equal(await f.raw('book'), before);
});

test('reject invalid UTF-8 before parsing or rewriting a package', async t => {
  const f = await copyFixture(t);
  const path = join(f.dir, 'source/tests/001-t001.md');
  const bytes = await readFile(path);
  await writeFile(path, Buffer.concat([Buffer.from('# '), Buffer.from([0xff]), bytes.subarray(bytes.indexOf(10))]));
  const before = await Promise.all(['manifest','book','test','dictionary'].map(f.raw));
  assert.throws(() => f.invoke('prepare'), /001-t001.md.*UTF-8/);
  assert.deepEqual(await Promise.all(['manifest','book','test','dictionary'].map(f.raw)), before);
});

test('parse the captured source bytes even if an editor temporarily replaces a file', async t => {
  const f = await copyFixture(t);
  const testsDir = join(f.dir, 'source/tests');
  const path = join(testsDir, '001-t001.md');
  const original = await readFile(path, 'utf8');
  const a = await captureSource(f.dir);
  await writeFile(path, original.replace(/^# .+/, '# Temporary title'));
  try {
    assert.equal((await testsFromVault(testsDir, a.tests))[0].name, (await f.data('test')).content[0].name);
    assert.notEqual((await captureSource(f.dir)).snapshot, a.snapshot);
  } finally { await writeFile(path, original); }
  assert.equal((await captureSource(f.dir)).snapshot, a.snapshot);
  assert.deepEqual((await inspectPublication(f.dir)).changes, []);
});

test('interrupted publication gives recovery guidance before checksum errors', async t => {
  const f = await copyFixture(t);
  await mkdir(join(f.dir, '.publication-lock'));
  await writeFile(await publishedPath(f.dir,'test'), '{}');
  await assert.rejects(inspectPublication(f.dir), /publication-lock.*восстановите согласованный пакет/);
  assert.throws(() => f.invoke('prepare'), /publication-lock.*восстановите согласованный пакет/);
  assert.equal(await f.raw('test'), '{}');
});

test('legacy path migration retains component versions and bytes, and bumps only the package', async t => {
  const f = await copyFixture(t);
  const manifest = await f.data('manifest');
  const expected = new Map();
  for (const entry of manifest.files) {
    const bytes = await readFile(join(f.dir,entry.path));
    expected.set(entry.name, bytes);
    await writeFile(join(f.dir,entry.name + '.json'),bytes);
  }
  await rm(join(f.dir,'content'), {recursive:true,force:true});
  const legacy = {...manifest, files:manifest.files.map(entry=>({...entry,path:entry.name+'.json'}))};
  await writeFile(join(f.dir,'manifest.json'), JSON.stringify(legacy,null,2)+'\n');
  const plan=await inspectPublication(f.dir);
  assert.deepEqual(plan.changes,['book','test','dictionary','library']);
  assert.equal(plan.newComponentNames.length,4);
  assert.equal(plan.newWorkNames.length,0);
  const written=await preparePublication(f.dir,plan);
  assert.equal(written.at(-1),'manifest.json');
  const next=await f.data('manifest');
  assert.equal(next.version,nextVersion(legacy.version));
  for (const entry of next.files) {
    const before = legacy.files.find(file=>file.name===entry.name);
    assert.equal(entry.version,before.version);
    assert.equal(entry.sha256,before.sha256);
    assert.equal(entry.path,`content/${entry.name}/${entry.sha256}.json`);
    assert.deepEqual(await readFile(join(f.dir,entry.path)), expected.get(entry.name));
    await assert.rejects(readFile(join(f.dir,entry.name+'.json')), {code:'ENOENT'});
  }
  assert.deepEqual((await inspectPublication(f.dir)).changes, []);
});

test('one changed component publishes one immutable object and preserves the exact prior snapshot', async t => {
  const f=await copyFixture(t);
  const prior=await f.data('manifest');
  const bytes=new Map(await Promise.all(prior.files.map(async entry=>[entry.path,await readFile(join(f.dir,entry.path))])));
  const source=join(f.dir,'source/tests/001-t001.md');
  await writeFile(source,(await readFile(source,'utf8')).replace(/^# .+/,'# Fixture immutable'));
  const plan=await inspectPublication(f.dir);
  assert.deepEqual(plan.changes,['test']);
  assert.equal(plan.newComponentNames.length,1);
  assert.deepEqual(plan.newWorkNames,[]);
  await preparePublication(f.dir,plan);
  const next=await f.data('manifest');
  assert.equal(next.version,nextVersion(prior.version));
  for(const entry of prior.files) {
    assert.deepEqual(await readFile(join(f.dir,entry.path)),bytes.get(entry.path));
    const revised=next.files.find(x=>x.name===entry.name);
    if(entry.name==='test') {
      assert.notEqual(revised.path,entry.path);
      assert.equal(revised.version,nextVersion(entry.version));
    } else assert.deepEqual(revised,entry);
  }
  assert.deepEqual((await inspectPublication(f.dir)).changes,[]);
});

test('a wrong component SHA path or a symlink is rejected before any source publication', async t => {
  const f=await copyFixture(t);
  const prior=await f.data('manifest');
  const manifest=structuredClone(prior);
  manifest.files[0].path=`content/book/${'0'.repeat(64)}.json`;
  await writeFile(join(f.dir,'manifest.json'),JSON.stringify(manifest));
  await assert.rejects(inspectPublication(f.dir),/Некорректная запись/);
  await writeFile(join(f.dir,'manifest.json'),JSON.stringify(prior,null,2)+'\n');
  const {symlink}=await import('node:fs/promises');
  const path=join(f.dir,prior.files[0].path);
  const bytes=await readFile(path);
  await rm(path);
  await writeFile(path+'.external',bytes);
  await symlink(path+'.external',path);
  await assert.rejects(inspectPublication(f.dir),/обычный неизменяемый файл/);
});
