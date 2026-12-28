import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { lexicalTokens } from './word-anchors.mjs';
import { libraryFromVault } from './library.mjs';

// Authoring suggestions only. Normalization never enters the published
// addresses. The suffix inventory follows lessons 31–39 and is deliberately
// finite; a shared root or a normalized spelling isn't a semantic match.
export function candidateKey(string) {
  return string.normalize('NFKC').replace(/[\p{M}\p{Cf}\u0640]/gu, '')
    .replaceAll('ک', 'ك').replace(/[یى]/gu, 'ي');
}

const suffixes = [...new Set([
  // number, case, person and comparative forms seen in the course
  'لار', 'لر', 'لهر', 'نڭ', 'نى', 'ني', 'غا', 'غه', 'كا', 'كه', 'گا', 'گه',
  'دا', 'ده', 'تا', 'ته', 'دان', 'دن', 'تان', 'تن', 'نده', 'ندا',
  'ىم', 'يم', 'سى', 'سي', 'ى', 'ي', 'من', 'روك', 'رك', 'راق', 'رک'
].map(candidateKey))].sort((a, b) => b.length - a.length);

export function candidateIndex(words) {
  const keys = new Map();
  for (const word of words) {
    // Don't infer individual nouns from a multiword dictionary gloss.
    if (lexicalTokens(word.oldTatar).map(t => t.surface).join('') !== word.oldTatar ||
        lexicalTokens(word.oldTatar).length !== 1) continue;
    const key = candidateKey(word.oldTatar);
    if (!key) continue;
    if (!keys.has(key)) keys.set(key, []);
    keys.get(key).push(word);
  }
  return keys;
}

export function wordCandidates(surface, keys) {
  const initial = candidateKey(surface);
  const seen = new Set();
  const candidates = [];
  function add(key, removed) {
    for (const word of keys.get(key) ?? []) {
      if (seen.has(word.id)) continue;
      seen.add(word.id);
      candidates.push({ id: word.id, tatar: word.tatar, oldTatar: word.oldTatar, ru: word.ru,
        method: removed.length ? 'inflection' : (word.oldTatar === surface ? 'exact' : 'orthography'),
        ...(removed.length ? { removed } : {}) });
    }
  }
  add(initial, []);
  for (const suffix of suffixes) {
    if (!initial.endsWith(suffix)) continue;
    const stem = initial.slice(0, -suffix.length);
    if ([...stem].length < 2) continue;
    add(stem, [suffix]);
    for (const inner of suffixes) {
      if (!stem.endsWith(inner)) continue;
      const base = stem.slice(0, -inner.length);
      if ([...base].length >= 2) add(base, [inner, suffix]);
    }
  }
  // Exact literal forms precede variants even if the TSV ordering differs.
  const rank = { exact: 0, orthography: 1, inflection: 2 };
  return candidates.sort((a, b) => rank[a.method] - rank[b.method]);
}

async function main() {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  const book = JSON.parse(await readFile(resolve(root, 'book.json'), 'utf8'));
  const dictionary = JSON.parse(await readFile(resolve(root, 'dictionary.json'), 'utf8'));
  const index = candidateIndex(dictionary.content);
  const argument = process.argv[2] ?? 'l101';
  const quizContext = argument === '--quiz-context';
  const libraryContext = argument === '--library';
  const requested = quizContext || libraryContext ? process.argv[3] : argument;
  function* walk(nodes) {
    for (const node of nodes) {
      yield node;
      yield* walk(node.contents ?? []);
    }
  }
  let blocks;
  if (quizContext) {
    const test = JSON.parse(await readFile(resolve(root, 'test.json'), 'utf8'));
    blocks = test.content.flatMap(quiz => quiz.questions.flatMap(question =>
      (question.context ?? []).filter(block => !requested || [quiz.id, question.id, block.id].includes(requested))
        .map(block => ({ block, question: question.id }))));
  } else if (libraryContext) {
    const works = await libraryFromVault(resolve(root, 'source/library'));
    function* paragraphs(sections) {
      for (const section of sections) {
        yield* section.paragraphs;
        yield* paragraphs(section.sections ?? []);
      }
    }
    blocks = works.flatMap(work => [...paragraphs(work.sections)]
      .filter(paragraph => !requested || [work.id, paragraph.original.id].includes(requested))
      .map(paragraph => ({ block: paragraph.original, work: work.id })));
  } else {
    const start = [...walk(book.content)].find(node => node.id === requested);
    if (!start) throw new Error('Нет главы или блока: ' + requested);
    blocks = [...walk([start])].map(block => ({ block }));
  }
  for (const { block, question, work } of blocks) {
    if (block.kind !== 'block' || block.text?.style !== 'arabic' || block.reveal) continue;
    for (const [paragraph, value] of (block.text.texts ?? []).entries()) {
      for (const [token, { surface }] of lexicalTokens(value).entries()) {
        const candidates = wordCandidates(surface, index);
        if (candidates.length) console.log(JSON.stringify({ ...(question ? { question } : {}), ...(work ? { work } : {}), block: block.id, paragraph, token, surface, candidates }));
      }
    }
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
