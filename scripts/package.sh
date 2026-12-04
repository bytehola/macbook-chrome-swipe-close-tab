#!/bin/sh
# Build the distributable package and validate it.
#
# Chrome expects manifest.json at the archive root, not inside a folder, so
# this script produces that shape and fails loudly if a referenced file is
# missing or a development file slipped in.
set -eu

ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
SRC="$ROOT/src"
OUT="$ROOT/dist/macbook-chrome-swipe-close-tab.zip"

mkdir -p "$ROOT/dist"
printf 'Building %s\n' "$OUT"
rm -f "$OUT"
# Run from inside the extension folder so paths land at the archive root.
(cd "$SRC" && zip -r -q "$OUT" . \
  -x '*.DS_Store' '__MACOSX/*' 'README.md' 'LICENSE' '*/.git/*')

python3 - "$OUT" <<'PY'
import json
import re
import sys
import zipfile

path = sys.argv[1]
failures = []

with zipfile.ZipFile(path) as archive:
    names = archive.namelist()

    if "manifest.json" not in names:
        failures.append("manifest.json is not at the archive root")

    manifest = json.loads(archive.read("manifest.json"))

    # A `key` is required here, not forbidden: the extension is self-hosted, and
    # the embedded public key is what keeps its ID stable across reinstalls.
    if "key" not in manifest:
        failures.append("manifest has no key field, so the extension ID is not stable")

    listed = set()
    for script in manifest.get("content_scripts", []):
        listed.update(script.get("js", []))
        listed.update(script.get("css", []))
    listed.add(manifest["background"]["service_worker"])
    listed.add(manifest["options_ui"]["page"])
    listed.update(manifest.get("icons", {}).values())

    missing = sorted(item for item in listed if item not in names)
    if missing:
        failures.append(f"files referenced by the manifest are missing: {missing}")

    dev = [
        name for name in names
        if re.search(r"(^|/)(tools|tests?|store)/|\.md$|\.DS_Store|^\.git", name)
    ]
    if dev:
        failures.append(f"development files in the package: {dev}")

    text = "".join(
        archive.read(name).decode("utf-8", "ignore")
        for name in names
        if name.endswith((".js", ".html", ".css"))
    )
    remote = sorted(set(re.findall(r"https?://[^\s\"'<>)]+", text)))
    if remote:
        failures.append(f"remote resources referenced (store requires all code bundled): {remote}")

    if "console.log" in text:
        failures.append("console.log left in shipped code")

    print(f"  version    : {manifest['version']}")
    print(f"  permissions: {manifest.get('permissions')}")
    print(f"  host perms : {manifest.get('host_permissions', 'none')}")
    print(f"  files      : {len(names)}")

if failures:
    print("\nFAILED")
    for item in failures:
        print(f"  - {item}")
    sys.exit(1)

print("\nPackage is valid.")
PY