import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { verifyImmutableFiles } from './immutable-history.mjs';

const digest = value => createHash('sha256').update(value).digest('hex');
test('all published immutable paths retain their original bytes and remain present', async t => {
  const dir=await mkdtemp(join(tmpdir(),'tatarbook-immutable-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const content='{"version":"0.1.1"}\n', work='{"id":"lib-test","version":"0.0.1"}\n';
  const paths=[`content/book/${digest(content)}.json`,`library/works/lib-test/${digest(work)}.json`];
  for (const [i,path] of paths.entries()) {
    await mkdir(dirname(join(dir,path)),{recursive:true});
    await writeFile(join(dir,path),i ? work : content);
  }
  assert.equal(await verifyImmutableFiles(dir,paths),2);
  await writeFile(join(dir,paths[0]),'changed');
  await assert.rejects(verifyImmutableFiles(dir,paths),/bytes changed/);
  await writeFile(join(dir,paths[0]),content);
  await rm(join(dir,paths[1]));
  await assert.rejects(verifyImmutableFiles(dir,paths),/artifact removed/);
  await symlink(join(dir,paths[0]),join(dir,paths[1]));
  await assert.rejects(verifyImmutableFiles(dir,paths),/Symlink/);
  await rm(join(dir,paths[1]));
  await writeFile(join(dir,paths[1]),work);
  await writeFile(join(dir,'content/book/legacy.json'),content);
  await assert.rejects(verifyImmutableFiles(dir,paths),/Noncanonical/);
});
