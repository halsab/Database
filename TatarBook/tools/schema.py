"""Validate the four static files as one JSON Schema document."""
import json
from pathlib import Path
from jsonschema import Draft202012Validator

root = Path(__file__).resolve().parents[1]
schema = json.loads((root / "package.schema.json").read_text(encoding="utf-8"))
Draft202012Validator.check_schema(schema)
data = {name: json.loads((root / (name + ".json")).read_text(encoding="utf-8"))
        for name in schema["required"]}
Draft202012Validator(schema, format_checker=None).validate(data)
print("Package schema OK")
