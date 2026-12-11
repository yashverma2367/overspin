#!/usr/bin/env python3
"""fs_download.py <id> [<id> ...]

Downloads Freesound HQ previews (CC0 only) into sfx_src/raw/<id>_<slug>.ogg and logs each one
(title, author, license, URL) in sfx_src/CREDITS.md. Refuses anything that isn't CC0.
API key comes from sfx_src/.freesound_key and is never printed.
"""
import json
import re
import sys
import urllib.parse
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
RAW = ROOT / "sfx_src" / "raw"
CREDITS = ROOT / "sfx_src" / "CREDITS.md"
KEY = (ROOT / "sfx_src" / ".freesound_key").read_text().strip()


def meta(i):
    url = f"https://freesound.org/apiv2/sounds/{i}/?" + urllib.parse.urlencode({"fields": "id,name,username,license,url,previews,duration", "token": KEY})
    with urllib.request.urlopen(url, timeout=30) as r:
        return json.load(r)


def main(ids):
    RAW.mkdir(parents=True, exist_ok=True)
    if not CREDITS.exists():
        CREDITS.write_text("# Sound credits\n\nAll source sounds are CC0 (public domain) from Freesound.org, used as raw layers.\n"
                           "Credit is not required for CC0, but sources are logged here.\n\n"
                           "| id | file | title | author | license | url |\n|---|---|---|---|---|---|\n")
    logged = CREDITS.read_text()
    for i in ids:
        m = meta(i)
        lic = "CC0" if "publicdomain/zero" in m["license"] else "CC BY 4.0" if "licenses/by/4.0" in m["license"] else None
        if lic is None or (lic != "CC0" and not ALLOW_BY):
            print(f"SKIP {i}: not CC0 ({m['license']}); pass --allow-by for CC BY (needs an in-game credit)")
            continue
        slug = re.sub(r"[^a-z0-9]+", "_", m["name"].lower()).strip("_")[:40]
        dst = RAW / f"{i}_{slug}.ogg"
        if not dst.exists():
            urllib.request.urlretrieve(m["previews"]["preview-hq-ogg"], dst)
        if f"| {i} |" not in logged:
            row = f"| {i} | {dst.name} | {m['name'].replace('|', '/')} | {m['username']} | {lic}{' (credit required)' if lic != 'CC0' else ''} | {m['url']} |\n"
            with CREDITS.open("a") as f:
                f.write(row)
            logged += row
        print(f"ok {i:>7} {m['duration']:5.2f}s {dst.stat().st_size // 1024:>4} KB  {dst.name}")


ALLOW_BY = "--allow-by" in sys.argv

if __name__ == "__main__":
    main([int(a) for a in sys.argv[1:] if not a.startswith("--")])
