import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { validate } from './publication.mjs';

const fixtures = JSON.parse(await readFile(new URL('./contract-fixtures.json', import.meta.url), 'utf8'));
// All cases run the same producer semantic validator and canonical JSON schema.
const schemaFile = fileURLToPath(new URL('../package.schema.json', import.meta.url));
const python = process.env.TATARBOOK_SCHEMA_PYTHON || 'python3';
const results = JSON.parse(execFileSync(python, ['-c', `
import json, sys
from jsonschema import Draft202012Validator
with open(sys.argv[1]) as f: schema = json.load(f)
package = Draft202012Validator(schema)
def package_for(x):
    names = ["book","test","dictionary"] + (["library"] if "library" in x else [])
    manifest={"schemaVersion":1,"version":"1.0.0","files":[{"name":n,"path":n+".json","version":"1.0.0","sha256":"0"*64} for n in names]}
    return dict(manifest=manifest, **{n:x[n] for n in names})
print(json.dumps([package.is_valid(package_for(x)) for x in json.load(sys.stdin)]))
`, schemaFile], { input: JSON.stringify(fixtures), encoding: 'utf8' }));
for (const [i, fixture] of fixtures.entries()) {
  test('shared contract: ' + fixture.id, () => {
    let semantic = true;
    try { validate(fixture); } catch { semantic = false; }
    assert.equal(semantic && results[i], fixture.valid);
  });
}
