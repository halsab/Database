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
    manifest={"schemaVersion":1,"version":"1.0.0","files":[{"name":n,"path":"content/"+n+"/"+"0"*64+".json","version":"1.0.0","sha256":"0"*64} for n in names]}
    result=dict(manifest=manifest, **{n:x[n] for n in names if n != "library"})
    if "library" in x:
        lib=x["library"]
        if not isinstance(lib,dict):
            result.update(library=lib,libraryWorks=[])
            return result
        descriptors,bodies=[],[]
        for w in lib.get("works",[]):
            d={k:w[k] for k in ("id","title","author","kind","level") if k in w}
            d.update(version="1.0.0",path="library/works/"+w.get("id","")+"/"+"0"*64+".json",sha256="0"*64)
            descriptors.append(d)
            bodies.append(dict(id=w.get("id"),version="1.0.0",sections=w.get("sections"),links=lib.get("links",[])))
        result.update(library=dict(version=lib.get("version"),works=descriptors),libraryWorks=bodies)
    return result
print(json.dumps([package.is_valid(package_for(x)) for x in json.load(sys.stdin)]))
`, schemaFile], { input: JSON.stringify(fixtures), encoding: 'utf8' }));
for (const [i, fixture] of fixtures.entries()) {
  test('shared contract: ' + fixture.id, () => {
    let semantic = true;
    try { validate(fixture); } catch { semantic = false; }
    assert.equal(semantic && results[i], fixture.valid);
  });
}
