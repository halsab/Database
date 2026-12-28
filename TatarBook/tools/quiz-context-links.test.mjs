import { fileURLToPath } from 'node:url';
import { readPublished } from './publication.mjs';
const publishedRoot = fileURLToPath(new URL('../', import.meta.url));
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { lexicalTokens } from './word-anchors.mjs';

const read = path => readFile(new URL(path, import.meta.url), 'utf8');
const key = (from, to, surface, paragraph, token) => JSON.stringify([from, to, surface, paragraph, token]);
const digest = question => createHash('sha256').update(JSON.stringify(question)).digest('hex');

test('all quiz dictionary links have exact non-answer editorial review for their current questions', async () => {
  const book = JSON.parse(await readPublished(publishedRoot, 'book'));
  const tests = JSON.parse(await readPublished(publishedRoot, 'test'));
  const questions = tests.content.flatMap(quiz => quiz.questions);
  const owners = new Map(questions.flatMap(question => (question.context ?? []).map(block => [block.id, question])));
  const published = book.links.filter(link => link.anchor !== undefined && owners.has(link.from));
  const audit = (await read('../source/quiz-context-word-links.tsv')).trimEnd().split('\n').slice(1).map(line => line.split('\t'));
  const reviewed = audit.map(([questionID, from, paragraph, token, surface, to, hash, rationale]) => {
    const question = owners.get(from);
    assert(question && question.id === questionID && rationale, 'No exact context review: ' + from);
    assert.equal(hash, digest(question), 'Question changed since vocabulary review: ' + questionID);
    const optionTokens = question.options.flatMap(option => lexicalTokens(option.text).map(t => t.surface));
    assert(!optionTokens.includes(surface), 'Vocabulary link is directly present in an option: ' + questionID);
    return key(from, to, surface, Number(paragraph), Number(token));
  });
  assert.equal(new Set(reviewed).size, reviewed.length);
  assert.deepEqual(published.map(link => key(link.from, link.to, link.surface, link.anchor.paragraph, link.anchor.token)).sort(), reviewed.sort());

  const review = (await read('../source/quiz-context-review.tsv')).trimEnd().split('\n').slice(1).map(line => line.split('\t'));
  assert.equal(new Set(review.map(row => row[0])).size, review.length);
  assert.deepEqual(review.map(row => row[0]).sort(), questions.map(q => q.id).sort());
  const linked = new Set(published.map(link => owners.get(link.from).id));
  for (const [id, decision, rationale] of review) {
    assert(rationale, 'Missing quiz editorial review: ' + id);
    assert.equal(decision === 'linked', linked.has(id), 'Review disagrees with published links: ' + id);
  }
});
