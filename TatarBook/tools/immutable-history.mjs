import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { lstat, readFile, readdir, realpath } from 'node:fs/promises';
import { dirname, join, relative, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// Verify retained paths too, not only the active manifest. A reader may still
// hold any previously published immutable catalogue or component descriptor.
const roots = ['content', 'library/works'];
const canonical = /^(?:content\/(?:book|test|dictionary|library)|library\/works\/[a-z0-9][a-z0-9-]*)\/([0-9a-f]{64})\.json$/;

export async function verifyImmutableFiles(root, retained = []) {
  root = await realpath(root);
  const found = new Set();
  async function visit(path) {
    let stat;
    try { stat = await lstat(path); }
    catch (error) { if (error.code === 'ENOENT') return; throw error; }
    assert(await realpath(path) === path, 'Symlink in immutable publication: ' + path);
    if (stat.isDirectory()) {
      for (const entry of await readdir(path)) await visit(join(path,entry));
      return;
    }
    const name=relative(root,path);
    const match=canonical.exec(name);
    assert(stat.isFile() && match?.[0] === name, 'Noncanonical immutable artifact: ' + name);
    const sha=createHash('sha256').update(await readFile(path)).digest('hex');
    assert.equal(sha,match[1], 'Immutable artifact bytes changed: ' + name);
    found.add(name);
  }
  for(const name of roots) await visit(join(root,name));
  for(const name of retained) assert(found.has(name), 'Previously published immutable artifact removed: ' + name);
  return found.size;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root=resolve(dirname(fileURLToPath(import.meta.url)),'..');
  const repo=dirname(root);
  const base=process.argv[2];
  let retained=[];
  if(base) {
    assert(/^[0-9a-f]{40}$/.test(base),'Expected full Git commit hash');
    retained=execFileSync('git',['-C',repo,'ls-tree','-r','-z','--name-only',base,'--',...roots.map(name=>'TatarBook/'+name)],{encoding:'utf8'}).split('\0').filter(Boolean).map(path=>path.slice('TatarBook/'.length));
  }
  console.log(`Immutable history OK: ${await verifyImmutableFiles(root,retained)} files, ${retained.length} retained paths`);
}
