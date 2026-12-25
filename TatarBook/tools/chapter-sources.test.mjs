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
  assert.throws(() => requireChapterSource('chapter.md', sourced(original), sourced(changed)), /проверенный источник/);
  const specific = changed.replace('<!-- tatarbook:id l1 -->', '<!-- tatarbook:id l1 -->\n<!-- source: b1: Fixture, p. 2 -->');
  requireChapterSource('chapter.md', original, specific);
});

test('do not silently remove or replace existing provenance with a placeholder', () => {
  const before = sourced(original);
  assert.throws(() => requireChapterSource('chapter.md', before, original), /проверенный источник/);
  assert.throws(() => requireChapterSource('chapter.md', before, before.replace('Fixture source, p. 1', 'укажите издание и страницу или ссылку')), /проверенный источник/);
  requireChapterSource('chapter.md', before, before);
});

test('an editorial source for one block cannot certify unrelated changes', () => {
  const base = original + '<!-- tatarbook:entry b2 -->\n<!-- tatarbook:text -->\nOther.\n';
  const after = base.replace('<!-- tatarbook:id l1 -->', '<!-- tatarbook:id l1 -->\n<!-- source: Внутренняя редакционная инструкция b1: existing interaction note. -->');
  requireChapterSource('chapter.md', after, after.replace('Text.', 'Updated interaction.'));
  assert.throws(() => requireChapterSource('chapter.md', after, after.replace('Other.', 'New historical claim.')), /b2/);
  const changed = after.replace('Other.', 'New historical claim.').replace('<!-- tatarbook:entry b1 -->', '<!-- source: b2: Fixture, p. 7 -->\n<!-- tatarbook:entry b1 -->');
  requireChapterSource('chapter.md', after, changed);
  assert.throws(() => requireChapterSource('chapter.md', after, base), /удалить источник/);
  assert.throws(() => requireChapterSource('chapter.md', base, after.replace('b1: existing interaction note.', 'b1: TODO').replace('Text.', 'Changed.')), /проверенный источник/);
});
