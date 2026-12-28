"""Validate the atomic package, including its optional library payload."""
import json
import sys
from pathlib import Path
from jsonschema import Draft202012Validator

root = Path(__file__).resolve().parents[1]
schema = json.loads((root / "package.schema.json").read_text(encoding="utf-8"))
Draft202012Validator.check_schema(schema)
if sys.argv[1:] == ["--stdin"]:
    data = json.load(sys.stdin)
else:
    data = {name: json.loads((root / (name + ".json")).read_text(encoding="utf-8"))
            for name in schema["required"]}
    if (root / "library.json").exists():
        data["library"] = json.loads((root / "library.json").read_text(encoding="utf-8"))
Draft202012Validator(schema, format_checker=None).validate(data)
print("Package schema OK")
