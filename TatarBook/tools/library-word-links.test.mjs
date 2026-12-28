import { fileURLToPath } from 'node:url';
import { readPublished } from './publication.mjs';
const publishedRoot = fileURLToPath(new URL('../', import.meta.url));
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const read = path => readFile(new URL(path, import.meta.url), 'utf8');
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const key = (from, to, surface, paragraph, token) => JSON.stringify([from,to,surface,paragraph,token]);
function* passages(sections) {
  for (const section of sections) {
    yield* section.paragraphs;
    yield* passages(section.sections ?? []);
  }
}

test('all published library vocabulary links resolve to exactly reviewed original passages and dictionary meanings', async () => {
  const catalogue = JSON.parse(await readPublished(publishedRoot, 'library'));
  const works = await Promise.all(catalogue.works.map(async descriptor => ({ ...descriptor, ...JSON.parse(await read('../' + descriptor.path)) })));
  const library = { works, links: works.flatMap(work => work.links) };
  const dictionary = JSON.parse(await readPublished(publishedRoot, 'dictionary'));
  const owners = new Map(library.works.flatMap(work => [...passages(work.sections)].map(p => [p.original.id, { work, passage:p }])));
  const entries = new Set(dictionary.content.map(word=>word.id));
  const audit = (await read('../source/library-word-links.tsv')).trimEnd().split('\n').slice(1).map(line=>line.split('\t'));
  const reviewed = audit.map(([workID, from, paragraph, token, surface, target, hash, rationale]) => {
    const owner=owners.get(from);
    assert(owner && owner.work.id===workID && entries.has(target) && rationale, 'No exact lexical review: '+from);
    assert.equal(hash,digest(owner.passage),'Original or literal reading changed since vocabulary review: '+from);
    return key(from,target,surface,Number(paragraph),Number(token));
  });
  assert.equal(new Set(reviewed).size,reviewed.length);
  assert.deepEqual(library.links.map(link=>key(link.from,link.to,link.surface,link.anchor.paragraph,link.anchor.token)).sort(),reviewed.sort());

  const review = (await read('../source/library-review.tsv')).trimEnd().split('\n').slice(1).map(line=>line.split('\t'));
  assert.deepEqual(review.map(row=>row[0]).sort(),library.works.map(work=>work.id).sort());
  for(const [id,hash,count,rationale] of review){
    const work=library.works.find(w=>w.id===id);
    assert(rationale && work,'Missing whole-work lexical review: '+id);
    assert.equal(hash,digest(work.sections),'Work text changed since review: '+id);
    assert.equal(Number(count),library.links.filter(link=>owners.get(link.from)?.work.id===id).length);
  }
});
