import assert from 'node:assert/strict';
import test from 'node:test';
import { requireChapterSource } from './chapter-sources.mjs';

const original = '# Chapter\n<!-- tatarbook:id l1 -->\n<!-- tatarbook:entry b1 -->\n<!-- tatarbook:text -->\nText.\n';
const sourced = content => content.replace('<!-- tatarbook:id l1 -->', '<!-- tatarbook:id l1 -->\n<!-- source: Fixture source, p. 1 -->');

test('existing unchanged legacy text and metadata-only reveal anchors do not require retroactive sourcing', () => {
  requireChapterSource('moved.md', original, original);
  const anchor = original.replace('<!-- tatarbook:entry b1 -->', '<!-- tatarbook:entry b1 -->\n<!-- tatarbook:reveal-for b2 -->');
  requireChapterSource('chapter.md', original, anchor);
});

test('new and edited chapter text requires a non-placeholder source in the chapter header', () => {
  const changed = original.replace('Text.', 'New text.');
  for (const [before, after] of [[null, original], [original, changed],
      [null, original.replace('<!-- tatarbook:id l1 -->', '<!-- tatarbook:id l1 -->\n<!-- source: укажите издание и страницу или ссылку -->')],
      [null, original + '<!-- source: too late -->\n']]) {
    assert.throws(() => requireChapterSource('chapter.md', before, after), /проверенный источник/);
  }
  requireChapterSource('chapter.md', null, sourced(original));
  requireChapterSource('chapter.md', original, sourced(changed));
});

test('do not silently remove or replace existing provenance with a placeholder', () => {
  const before = sourced(original);
  assert.throws(() => requireChapterSource('chapter.md', before, original), /проверенный источник/);
  assert.throws(() => requireChapterSource('chapter.md', before, before.replace('Fixture source, p. 1', 'укажите издание и страницу или ссылку')), /проверенный источник/);
  requireChapterSource('chapter.md', before, before);
});
