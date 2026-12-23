import assert from 'node:assert/strict';
import { isDeepStrictEqual } from 'node:util';
import { mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { bookFromVault, dictionaryFromTsv } from './content.mjs';

export const outputNames = ['book', 'dictionary'];
export function renderLike(value, original) {
  const end = original.includes('\r\n') ? '\r\n' : '\n';
  const keyIndent = /^\{\r?\n([ \t]+)"/.exec(original)?.[1] ?? '  ';
  // Some shipped files used 2-space JSON with a base offset after the opening brace.
  // Read the root closing brace as that offset so updates do not reindent old rows.
  const closingIndent = /\r?\n([ \t]*)\}[ \t]*(?:\r?\n)?$/.exec(original)?.[1] ?? '';
  const baseIndent = keyIndent.startsWith(closingIndent) && keyIndent.length > closingIndent.length
    ? closingIndent : '';
  const indent = keyIndent.slice(baseIndent.length);
  const output = JSON.stringify(value, null, indent).replaceAll('\n', end + baseIndent);
  return output + (original.endsWith('\n') ? end : '');
}

// The current iOS client uses String '<', not a semantic version parser.
// For its existing single-digit triplets, carry instead of emitting e.g. 0.2.10.
export function nextCompatibleVersion(version) {
  assert.match(version, /^[0-9]\.[0-9]\.[0-9]$/, 'Нужна одноразрядная версия для совместимости со старым iOS');
  const digits = version.split('.').map(Number);
  for (let i = 2; i >= 0; i--) {
    if (digits[i] < 9) {
      digits[i]++;
      const next = digits.join('.');
      assert.ok(version < next, 'Версия должна расти и при сравнении строк');
      return next;
    }
    digits[i] = 0;
  }
  throw new Error('Версионный ряд исчерпан: сначала обновите сравнение версий в iOS');
}

// Dev book already uses two-digit patch numbers. Never change the existing
// single-digit publication policy: the caller must explicitly select this lane.
export function nextDevelopmentBookVersion(version) {
  assert.match(version, /^0\.1\.[1-9][0-9]$/, 'Нужна версия dev-книги 0.1.xx');
  const patch = Number(version.split('.')[2]);
  assert.ok(patch < 99, 'Dev-ряд исчерпан; проверьте переход версии отдельно');
  const next = `0.1.${patch + 1}`;
  assert.ok(version < next, 'Версия должна расти и при сравнении строк');
  return next;
}

function nextFor(plan, name) {
  const version = plan.current[name].version;
  return name === 'book' && plan.devBookVersion
    ? nextDevelopmentBookVersion(version)
    : nextCompatibleVersion(version);
}

export async function inspectPublication(root, { devBookVersion = false } = {}) {
  const keys = [...outputNames, 'config'];
  const originals = Object.fromEntries(await Promise.all(keys.map(async (name) =>
    [name, await readFile(resolve(root, name + '.json'), 'utf8')],
  )));
  const current = Object.fromEntries(keys.map((name) => [name, JSON.parse(originals[name])]));
  assert.ok(Array.isArray(current.config.files), 'config.json: нужен список files');
  for (const name of outputNames) {
    const matches = current.config.files.filter((file) => file.name === name);
    assert.equal(matches.length, 1, 'config.json: нужна одна запись ' + name);
    assert.equal(matches[0].version, current[name].version, 'Версии ' + name + ' в config и JSON должны совпадать');
  }
  const source = resolve(root, 'source');
  const draft = {
    book: { version: current.book.version, content: await bookFromVault(resolve(source, 'book')) },
    dictionary: { version: current.dictionary.version, content: dictionaryFromTsv(await readFile(resolve(source, 'dictionary.tsv'), 'utf8')) },
  };
  return {
    originals,
    devBookVersion,
    current,
    draft,
    changes: outputNames.filter((name) => !isDeepStrictEqual(draft[name], current[name])),
  };
}

export function preview(plan) {
  return outputNames.map((name) => {
    const before = plan.current[name].content.length;
    const after = plan.draft[name].content.length;
    const unit = name === 'book' ? 'гл. верхнего уровня' : 'стр.';
    if (!plan.changes.includes(name)) return name + '.json: без изменений, версия ' + plan.current[name].version;
    return name + '.json: ' + before + ' → ' + after + ' ' + unit + '; версия ' +
      plan.current[name].version + ' → ' + nextFor(plan, name);
  }).join('\n');
}

export async function preparePublication(root, plan) {
  if (!plan.changes.length) return [];
  const next = Object.fromEntries(plan.changes.map((name) => [
    name, { ...plan.draft[name], version: nextFor(plan, name) },
  ]));
  next.config = {
    ...plan.current.config,
    files: plan.current.config.files.map((file) =>
      next[file.name] && plan.changes.includes(file.name) ? { ...file, version: next[file.name].version } : file,
    ),
  };

  // Stage all output in the same directory tree. Change the version manifest
  // last. The Git commit still has to contain the whole set, together.
  const stage = await mkdtemp(resolve(root, '.tatarbook-stage-'));
  const written = [];
  let keepStage = false;
  try {
    for (const [name, data] of Object.entries(next)) {
      await writeFile(resolve(stage, name + '.json'), renderLike(data, plan.originals[name]), { flag: 'wx' });
      await writeFile(resolve(stage, name + '.old'), plan.originals[name], { flag: 'wx' });
    }
    for (const name of Object.keys(plan.originals)) {
      assert.equal(await readFile(resolve(root, name + '.json'), 'utf8'), plan.originals[name],
        name + '.json изменился во время подготовки; запустите команду заново');
    }
    for (const name of Object.keys(next)) {
      await rename(resolve(stage, name + '.json'), resolve(root, name + '.json'));
      written.push(name);
    }
  } catch (error) {
    const failures = [];
    for (const name of written.reverse()) {
      try {
        await rename(resolve(stage, name + '.old'), resolve(root, name + '.json'));
      } catch (rollbackError) {
        failures.push(rollbackError);
      }
    }
    if (failures.length) {
      keepStage = true;
      throw new AggregateError([error, ...failures], 'Не удалось полностью отменить запись; резервные файлы оставлены в ' + stage);
    }
    throw error;
  } finally {
    if (!keepStage) await rm(stage, { recursive: true, force: true });
  }
  return Object.keys(next).map((name) => name + '.json');
}
