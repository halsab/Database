import { fileURLToPath } from 'node:url';
import { readPublished } from './publication.mjs';
const publishedRoot = fileURLToPath(new URL('../', import.meta.url));
import assert from 'node:assert/strict';
import test from 'node:test';
import { lexicalTokens, validateWordAnchor } from './word-anchors.mjs';

const paragraph = '\u2067نَوبتنده، ٧–١٠ تكبرله\u200cنب نَوبتنده.\u2069\n\u2067اَثار و آثـار.\u2069';
const source = { kind: 'block', item: { text: { style: 'arabic', texts: [paragraph] } } };
const link = (surface, token, paragraph = 0) => ({
  from: 'b1', kind: 'word', to: 'w1', surface, anchor: { paragraph, token }
});

test('word addresses retain marks, joiners and tatweel and count numbers', () => {
  assert.deepEqual(lexicalTokens(paragraph).map(x => x.surface),
    ['نَوبتنده', '٧', '١٠', 'تكبرله\u200cنب', 'نَوبتنده', 'اَثار', 'و', 'آثـار']);
  for (const [surface, token] of [['نَوبتنده', 0], ['نَوبتنده', 4], ['تكبرله\u200cنب', 3], ['آثـار', 7]]) {
    assert.doesNotThrow(() => validateWordAnchor(link(surface, token), source));
  }
});

test('anchors reject substrings, stale addresses, canonical variants and nonwords', () => {
  for (const candidate of [
    link('نَوبت', 0), link('نَوبتنده', 2), link('نَوبتنده', 0, 1),
    link('نوبتنده', 0), link('تكبرلهنب', 3), link('٧', 1),
    link('آثار', 7), link('نَوبتنده،', 0), link('نَوبتنده', -1)
  ]) assert.throws(() => validateWordAnchor(candidate, source));
});
test('anchors reject reveal content and non-verbatim text blocks', () => {
  assert.throws(() => validateWordAnchor(link('نَوبتنده', 0), { kind: 'block', item: { ...source.item, reveal: 'answer' } }));
  assert.throws(() => validateWordAnchor(link('نَوبتنده', 0), { kind: 'block', item: { text: { texts: [paragraph] } } }));
});

test('all published reading anchors are backed by exact editorial review rows', async () => {
  const { readFile } = await import('node:fs/promises');
  const read = path => readFile(new URL(path, import.meta.url), 'utf8');
  const book = JSON.parse(await readPublished(publishedRoot, 'book'));
  function* walk(nodes) {
    for (const node of nodes) {
      yield node;
      yield* walk(node.contents ?? []);
    }
  }
  const bookIDs = new Set([...walk(book.content)].map(node => node.id));
  const published = book.links.filter(link => link.anchor !== undefined && bookIDs.has(link.from));
  const audit = (await read('../source/reading-word-links.tsv')).trimEnd().split('\n').slice(1)
    .map(line => line.split('\t'));
  const key = (from, to, surface, paragraph, token) => JSON.stringify([from,to,surface,paragraph,token]);
  const reviewed = audit.map(([chapter, from, paragraph, token, surface, to, method, context]) => {
    assert(chapter && method && context);
    return key(from, to, surface, Number(paragraph), Number(token));
  });
  assert.equal(new Set(reviewed).size, reviewed.length);
  assert.deepEqual(published.map(link => key(link.from, link.to, link.surface, link.anchor.paragraph, link.anchor.token)).sort(), reviewed.sort());

  const reading = [...walk(book.content)].find(node => node.id === 'l101');
  assert(reading);
  const oldScript = [...walk([reading])].filter(node => node.kind === 'block' && node.text?.style === 'arabic');
  const notes = await read('../source/reading-word-review.md');
  for (const block of oldScript) {
    const owner = [...walk([reading])].find(node => node.contents?.some(child => child.id === block.id));
    assert(owner && notes.includes('| ' + owner.id + ' '), 'No reading review: ' + block.id);
  }
  const blockIDs = new Set(oldScript.map(node => node.id));
  assert(published.every(link => blockIDs.has(link.from)));
  const dictionary = JSON.parse(await readPublished(publishedRoot, 'dictionary'));
  const frost = dictionary.content.find(word => word.id === 'w06020');
  assert(frost?.ru.includes('иней'), 'Missing verified frost sense');
  assert(published.some(link => link.surface === 'بس' && link.to === 'w06020'));
  assert(!published.some(link => link.surface === 'بس' && link.to === 'w00272'), 'Conjunction cannot be linked as frost');
  assert(!published.some(link => link.from === 'b0206' && link.surface === 'قامش'), 'Common reed technical relation must remain unrendered');
});

test('paragraph token cache is exact-byte scoped and preserves anchor validation on edits', () => {
  const cache = new Map();
  validateWordAnchor(link('نَوبتنده',0),source,cache);
  validateWordAnchor(link('نَوبتنده',4),source,cache);
  assert.equal(cache.size,1);
  const changed = structuredClone(source);
  changed.item.text.texts[0] = paragraph.replace('نَوبتنده','نوبتنده');
  assert.throws(() => validateWordAnchor(link('نَوبتنده',0),changed,cache));
  assert.equal(cache.size,2);
});
