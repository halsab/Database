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
