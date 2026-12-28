import assert from 'node:assert/strict';
import test from 'node:test';
import { candidateIndex, wordCandidates } from './word-candidates.mjs';

const index = candidateIndex([
  { id: 'w1', oldTatar: 'شاکرد', tatar: 'шәкерт' },
  { id: 'w2', oldTatar: 'كرسي', tatar: 'көрси' },
  { id: 'w3', oldTatar: 'بَس', tatar: 'итак' },
  { id: 'w4', oldTatar: 'بس', tatar: 'бәс' },
  { id: 'w5', oldTatar: 'اختيار ايتمك', tatar: 'ихтыяр итү' }
]);
test('candidate lookup handles historical variants and attested suffix chains', () => {
  assert.deepEqual(wordCandidates('شاكردلر', index).map(x => [x.id, x.method]), [['w1', 'inflection']]);
  assert.deepEqual(wordCandidates('كرسيلرگه', index).map(x => [x.id, x.method, x.removed]),
    [['w2', 'inflection', ['لر', 'گه']]]);
  assert.deepEqual(wordCandidates('كرسي', index).map(x => [x.id, x.method]), [['w2', 'exact']]);
});
test('homographs remain distinct candidates; arbitrary prefixes and fragments are not inferred', () => {
  assert.deepEqual(wordCandidates('بس', index).map(x => x.id), ['w4', 'w3']);
  assert.deepEqual(wordCandidates('كرسيكاذب', index), []);
  assert.deepEqual(wordCandidates('اختيار', index), []);
});
