"""Validate the atomic package and all catalogued immutable work payloads."""
import hashlib
import json
import re
import sys
from pathlib import Path
from jsonschema import Draft202012Validator
from library_collections import validate_collections

root = Path(__file__).resolve().parents[1]
schema = json.loads((root / "package.schema.json").read_text(encoding="utf-8"))
Draft202012Validator.check_schema(schema)


def expected_path(descriptor):
    work_id, sha = descriptor["id"], descriptor["sha256"]
    assert re.fullmatch(r"[a-z0-9][a-z0-9-]*", work_id) and re.fullmatch(r"[0-9a-f]{64}", sha)
    expected = f"library/works/{work_id}/{sha}.json"
    assert descriptor["path"] == expected, "Invalid immutable work path"
    return expected


def expected_component_path(entry):
    name, sha = entry["name"], entry["sha256"]
    assert name in ("book", "test", "dictionary", "library") and re.fullmatch(r"[0-9a-f]{64}", sha)
    expected = f"content/{name}/{sha}.json"
    assert entry["path"] == expected, "Invalid immutable component path"
    return expected


def verified_bytes(path, sha):
    assert path.is_file() and path.resolve() == path, "Immutable payload must be a regular file, not a symlink"
    raw = path.read_bytes()
    assert hashlib.sha256(raw).hexdigest() == sha, "Immutable payload checksum mismatch"
    return raw


if sys.argv[1:] == ["--stdin"]:
    data = json.load(sys.stdin)
else:
    manifest_path = root / "manifest.json"
    assert manifest_path.is_file() and manifest_path.resolve() == manifest_path, "Manifest must be a regular file"
    manifest = json.loads(manifest_path.read_bytes())
    data = {"manifest": manifest}
    for entry in manifest["files"]:
        raw = verified_bytes(root / expected_component_path(entry), entry["sha256"])
        assert entry["name"] not in data, "Duplicate component"
        data[entry["name"]] = json.loads(raw)
    if "library" in data:
        data["libraryWorks"] = []
        for descriptor in data["library"]["works"]:
            raw = verified_bytes(root / expected_path(descriptor), descriptor["sha256"])
            data["libraryWorks"].append(json.loads(raw))
Draft202012Validator(schema, format_checker=None).validate(data)
for entry in data["manifest"]["files"]:
    expected_component_path(entry)
    assert data[entry["name"]]["version"] == entry["version"], "Component version mismatch"
if "library" in data:
    descriptors = {d["id"]: d for d in data["library"]["works"]}
    bodies = {b["id"]: b for b in data["libraryWorks"]}
    assert len(descriptors) == len(data["library"]["works"]) and len(bodies) == len(data["libraryWorks"])
    assert descriptors.keys() == bodies.keys(), "Library catalogue/body mismatch"
    for work_id, descriptor in descriptors.items():
        expected_path(descriptor)
        assert descriptor["version"] == bodies[work_id]["version"], "Library body version mismatch"
validate_collections(data)
print("Package schema OK")
