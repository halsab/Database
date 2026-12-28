import assert from 'node:assert/strict';

// Match the app's scalar-based tokenization exactly. Bidi isolates, whitespace,
// punctuation and line breaks delimit words; Arabic marks, tatweel and
// joining controls belong to their word, never to a separate clickable run.
// The ordinal counts numeric/mark-only runs too, so both clients agree.
export function lexicalTokens(paragraph) {
  return [...paragraph.matchAll(/[\p{L}\p{M}\p{N}\u200c\u200d]+/gu)]
    .map(match => ({ surface: match[0], start: match.index, end: match.index + match[0].length }));
}

export function validateWordAnchor(link, source) {
  const anchor = link.anchor;
  const key = JSON.stringify(link);
  assert(link.kind === 'word' && anchor && typeof anchor === 'object' &&
    Number.isSafeInteger(anchor.paragraph) && anchor.paragraph >= 0 &&
    Number.isSafeInteger(anchor.token) && anchor.token >= 0, 'Недопустимый адрес слова: ' + key);
  assert(source?.kind === 'block' && source.item.text?.style === 'arabic' &&
    source.item.reveal === undefined && typeof link.surface === 'string' &&
    /\p{L}/u.test(link.surface.replaceAll('\u0640', '')), 'Нужен обычный старотатарский текст: ' + key);
  const paragraph = source.item.text.texts?.[anchor.paragraph];
  assert(typeof paragraph === 'string', 'Нет абзаца: ' + key);
  const found = lexicalTokens(paragraph)[anchor.token];
  assert(found?.surface === link.surface, 'Не совпадает целое слово: ' + key);
  // Don't split an extended grapheme even if malformed input would make a
  // scalar-token boundary land inside it (e.g. a joiner after punctuation).
  const boundaries = new Set([paragraph.length,
    ...Array.from(new Intl.Segmenter('und', { granularity: 'grapheme' }).segment(paragraph), part => part.index)]);
  assert(boundaries.has(found.start) && boundaries.has(found.end), 'Нарушена граница графемы: ' + key);
}
