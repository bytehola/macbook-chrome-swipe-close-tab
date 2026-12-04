#!/usr/bin/env python3
"""Embed the extension's public key in manifest.json and print the resulting ID.

Chrome derives an unpacked extension's ID from its public key. Putting that key
in the manifest as `key` fixes the ID, so reloading, reinstalling, or moving to
another machine keeps the same identity — and with it, the settings already in
chrome.storage.sync.

The matching private key is what signs a .crx. It lives in .keys/ and is
git-ignored; losing it means the current ID can never be updated again.

Usage:
    python3 scripts/embed_key.py [path/to/public-key.der]
"""

import base64
import hashlib
import json
import pathlib
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
DEFAULT_KEY = ROOT / ".keys" / "public-key.der"
MANIFEST = ROOT / "src" / "manifest.json"


def extension_id(der: bytes) -> str:
    """Chrome's algorithm: SHA-256 the DER key, take 16 bytes, map to a-p."""
    digest = hashlib.sha256(der).hexdigest()[:32]
    return "".join(chr(ord("a") + int(nibble, 16)) for nibble in digest)


def main() -> int:
    key_path = pathlib.Path(sys.argv[1]) if len(sys.argv) > 1 else DEFAULT_KEY
    if not key_path.exists():
        print(f"Public key not found: {key_path}", file=sys.stderr)
        print(
            "Create a pair first:\n"
            "  mkdir -p .keys && chmod 700 .keys\n"
            "  openssl genrsa -out .keys/extension-key.pem 2048\n"
            "  openssl rsa -in .keys/extension-key.pem -pubout -form DER "
            "-out .keys/public-key.der",
            file=sys.stderr,
        )
        return 1

    der = key_path.read_bytes()
    encoded = base64.b64encode(der).decode()

    manifest = json.loads(MANIFEST.read_text())
    # Keep `key` immediately after `version` so it reads as configuration.
    rebuilt = {}
    for name, value in manifest.items():
        rebuilt[name] = value
        if name == "version":
            rebuilt["key"] = encoded

    MANIFEST.write_text(json.dumps(rebuilt, ensure_ascii=False, indent=2) + "\n")

    print(f"key embedded in {MANIFEST.relative_to(ROOT)}")
    print(f"extension id: {extension_id(der)}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())