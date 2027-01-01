#!/usr/bin/env python3
"""Gets BIZ UDGothic and its license for the examples, the tests and the benchmark.

The font is not part of this repository or of the app. This script downloads one fixed version from the
Google Fonts repository into examples/assets/, which Git ignores, and checks it. Files that are there
already and have the right contents stay as they are.
"""
import hashlib
import sys
import time
import urllib.request
from pathlib import Path

ASSETS = Path(__file__).resolve().parent.parent / "examples" / "assets"
SOURCE = "https://raw.githubusercontent.com/google/fonts/6ce172f74aa355ea43eb964fa4a91570a4d3064d/ofl/bizudgothic/"
FILES = {
    "BIZUDGothic-Regular.ttf": "709fcd41e3209fb765da750472f55ccdf925653e9fa7e1eb007cb65c8f749c75",
    "OFL.txt": "e753d7155d53c747d037a445e584c8ecfca6dd79846db610417e282a736b28bc",
}


def is_right(data, digest):
    return hashlib.sha256(data).hexdigest() == digest


def download(url):
    for wait in (2, 6, None):
        try:
            with urllib.request.urlopen(url, timeout=60) as reply:
                return reply.read()
        except OSError as problem:
            if wait is None:
                raise SystemExit(f"{url} could not be downloaded: {problem}")
            time.sleep(wait)


def main():
    ASSETS.mkdir(parents=True, exist_ok=True)
    for name, digest in FILES.items():
        path = ASSETS / name
        if path.is_file() and is_right(path.read_bytes(), digest):
            print(f"{name}: already there")
            continue
        data = download(SOURCE + name)
        if not is_right(data, digest):
            raise SystemExit(f"{name}: the download differs from the expected file and was not kept")
        partial = path.with_name(name + ".part")
        partial.write_bytes(data)
        partial.replace(path)
        print(f"{name}: downloaded")
    return 0


if __name__ == "__main__":
    sys.exit(main())
