#!/usr/bin/env python3
"""fs_search.py "<query>" [--n 8] [--max-dur 20] [--json]

Freesound text search, CC0 only. Reads the API key from sfx_src/.freesound_key (never printed).
Prints id, name, duration, author, downloads, rating, and the preview URL.
"""
import json
import sys
import urllib.parse
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
KEY = (ROOT / "sfx_src" / ".freesound_key").read_text().strip()
FIELDS = "id,name,duration,license,username,num_downloads,avg_rating,tags,previews,samplerate,channels"


def search(query, n=8, max_dur=20.0, min_dur=0.05):
    params = {
        "query": query,
        "filter": f'license:"Creative Commons 0" duration:[{min_dur} TO {max_dur}]',
        "fields": FIELDS,
        "page_size": n,
        "sort": "score",
        "token": KEY,
    }
    url = "https://freesound.org/apiv2/search/text/?" + urllib.parse.urlencode(params)
    with urllib.request.urlopen(url, timeout=30) as r:
        return json.load(r)["results"]


if __name__ == "__main__":
    args = [a for a in sys.argv[1:] if not a.startswith("--")]
    opt = lambda k, d: type(d)(sys.argv[sys.argv.index(k) + 1]) if k in sys.argv else d
    n, mx = opt("--n", 8), opt("--max-dur", 20.0)
    args = [a for a in args if a not in (str(n), str(mx))]
    res = search(args[0], n, mx)
    if "--json" in sys.argv:
        print(json.dumps(res))
    else:
        for s in res:
            print(f"{s['id']:>7} {s['duration']:6.2f}s {s['num_downloads']:>6}dl {s['avg_rating']:.1f}* {s['username'][:14]:14s} {s['name'][:60]}")
