#!/usr/bin/env python3
"""Machine gate for the pikawatch code repository.

Checks:
- imports follow the layer table (core, schema, ext, adapters, box, app);
- core and ext contain no `Bun.`, `fetch(` or `process.`;
- only app/ and adapters/engine/fake/ read process.env;
- package.json exports list no wildcard and every target exists;
- every option in schema/settings.json and every entry in schema/surface.json names an ADR;
- core line count does not grow without an ADR named in PR_BODY (I7).

Standard library only. Exit code 1 when any check fails.
"""
import argparse
import json
import os
import re
import subprocess
import sys

SKIP_DIRS = {".git", "node_modules", "out", "fixtures", "set"}
LAYERS = ("core", "schema", "ext", "adapters", "box", "app")
IMPORT_FROM = re.compile(r"(?:^|\n)\s*(?:import|export)\b[^;\n]*?from\s*[\"']([^\"']+)[\"']")
IMPORT_SIDE = re.compile(r"(?:^|\n)\s*import\s*[\"']([^\"']+)[\"']")
IMPORT_DYNAMIC = re.compile(r"\bimport\(\s*[\"']([^\"']+)[\"']\s*\)")


def ts_files(root):
    found = []
    for directory, dirs, files in os.walk(root):
        dirs[:] = [d for d in dirs if d not in SKIP_DIRS]
        for name in files:
            if name.endswith(".ts"):
                found.append(os.path.join(directory, name))
    return sorted(found)


def rel(root, path):
    return os.path.relpath(path, root).replace(os.sep, "/")


def layer_of(path):
    head = path.split("/", 1)[0]
    return head if head in LAYERS else None


def resolve(root, file_path, spec):
    if spec.startswith("."):
        target = os.path.normpath(os.path.join(os.path.dirname(file_path), spec))
        return rel(root, target)
    return spec


def allowed(root, layer, file_rel, spec):
    if spec.startswith("node:"):
        if layer in ("core", "ext"):
            return spec == "node:crypto"
        return layer in ("adapters", "box", "app")
    if spec.startswith("."):
        target = resolve(root, os.path.join(root, file_rel), spec)
        if layer == "core":
            return target.startswith("core/")
        if layer == "schema":
            return False
        if layer == "ext":
            return target.startswith("ext/") or target.startswith("core/") or target.startswith("schema/")
        if layer == "adapters":
            return target.startswith(("adapters/", "core/", "schema/"))
        if layer == "box":
            return target.startswith("box/")
        if layer == "app":
            return not target.startswith("test/")
        return False
    if layer == "adapters":
        return spec == "ajv" or spec.startswith("ajv/")
    if layer == "app":
        return spec != "test" and not spec.startswith("test/")
    return False


def strip_comments(text):
    text = re.sub(r"/\*.*?\*/", "", text, flags=re.S)
    return re.sub(r"(^|\s)//[^\n]*", "", text)


def check_imports(root, files):
    problems = []
    for path in files:
        file_rel = rel(root, path)
        layer = layer_of(file_rel)
        if layer is None:
            continue
        text = open(path, encoding="utf-8").read()
        specs = []
        for pattern in (IMPORT_FROM, IMPORT_SIDE, IMPORT_DYNAMIC):
            specs += pattern.findall(text)
        for spec in specs:
            if not allowed(root, layer, file_rel, spec):
                problems.append(f"{file_rel}: import '{spec}' is outside the {layer} layer")
        body = strip_comments(text)
        if layer in ("core", "ext"):
            for needle in ("Bun.", "fetch(", "process."):
                if needle in body:
                    problems.append(f"{file_rel}: '{needle}' is not allowed in {layer}")
        if not (file_rel.startswith("app/") or file_rel.startswith("adapters/engine/fake/")):
            if "process.env" in body:
                problems.append(f"{file_rel}: process.env may only be read in app/ and adapters/engine/fake/")
    return problems


def check_exports(root):
    problems = []
    path = os.path.join(root, "package.json")
    if not os.path.exists(path):
        return problems
    data = json.load(open(path, encoding="utf-8"))
    exports = data.get("exports") or {}
    for name, target in exports.items():
        if "*" in str(target):
            problems.append(f"package.json: export {name} uses a wildcard")
            continue
        if not os.path.exists(os.path.join(root, target)):
            problems.append(f"package.json: export {name} points at missing file {target}")
    return problems


def check_schema(root):
    problems = []
    settings_path = os.path.join(root, "schema", "settings.json")
    if os.path.exists(settings_path):
        settings = json.load(open(settings_path, encoding="utf-8"))
        for name, option in (settings.get("properties") or {}).items():
            if not isinstance(option, dict):
                problems.append(f"schema/settings.json: option {name} is not an object")
                continue
            adr = option.get("x-adr")
            if not isinstance(adr, int):
                problems.append(f"schema/settings.json: option {name} has no ADR number")
            for field in ("description", "x-layer"):
                if field not in option:
                    problems.append(f"schema/settings.json: option {name} has no {field}")
            if "default" not in option:
                problems.append(f"schema/settings.json: option {name} has no default")
            if option.get("x-layer") not in ("operator", "repo"):
                problems.append(f"schema/settings.json: option {name} has invalid x-layer {option.get('x-layer')}")
    surface_path = os.path.join(root, "schema", "surface.json")
    if os.path.exists(surface_path):
        surface = json.load(open(surface_path, encoding="utf-8"))
        for group in ("verbs", "targets", "ports"):
            for entry in surface.get(group, []):
                if not isinstance(entry, dict) or not isinstance(entry.get("adr"), int):
                    problems.append(f"schema/surface.json: {group} entry {entry} has no ADR number")
    return problems


def core_lines_from_text(text):
    count = 0
    for line in text.splitlines():
        stripped = line.strip()
        if not stripped or stripped.startswith("//") or stripped.startswith("/*") or stripped.startswith("*"):
            continue
        count += 1
    return count


def core_lines(root):
    total = 0
    core_dir = os.path.join(root, "core")
    if not os.path.isdir(core_dir):
        return 0
    for path in ts_files(core_dir):
        total += core_lines_from_text(open(path, encoding="utf-8").read())
    return total


def core_lines_at(ref):
    try:
        listing = subprocess.run(
            ["git", "ls-tree", "-r", "--name-only", ref, "--", "core"], check=True, capture_output=True, text=True
        ).stdout
    except subprocess.CalledProcessError:
        return 0
    total = 0
    for path in listing.splitlines():
        if not path.endswith(".ts"):
            continue
        text = subprocess.run(["git", "show", f"{ref}:{path}"], check=True, capture_output=True, text=True).stdout
        total += core_lines_from_text(text)
    return total


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--root", default=".")
    parser.add_argument("--base")
    args = parser.parse_args()
    root = os.path.abspath(args.root)
    problems = []
    problems += check_imports(root, ts_files(root))
    problems += check_exports(root)
    problems += check_schema(root)
    count = core_lines(root)
    base = core_lines_at(args.base) if args.base else count
    print(f"core lines: {count} (base {base})")
    if count > base:
        body = os.environ.get("PR_BODY", "")
        if not re.search(r"ADR-\d+", body):
            problems.append(f"core grew from {base} to {count} lines without naming the product ADR it serves (I7)")
    for problem in problems:
        print(problem)
    print(f"problems: {len(problems)}")
    return 1 if problems else 0


if __name__ == "__main__":
    sys.exit(main())
