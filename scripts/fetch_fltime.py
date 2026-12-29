#!/usr/bin/env python3
"""Fetch official first/last-train directions per station stop (cached)."""
import json
import os
import time
import urllib.request
from concurrent.futures import ThreadPoolExecutor

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
RAW = os.path.join(ROOT, "data", "raw")
OUT = os.path.join(RAW, "fltime")
URL = "https://m.shmetro.com/interface/metromap/metromap.aspx?func=fltime&stat_id={sid}"
UA = {"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64)",
      "Referer": "https://service.shmetro.com/czxx/index.htm"}


def fetch(sid):
    p = os.path.join(OUT, sid + ".json")
    if os.path.exists(p) and os.path.getsize(p) > 20:
        return sid, "cached"
    last = None
    for i in range(4):
        try:
            req = urllib.request.Request(URL.format(sid=sid), headers=UA)
            with urllib.request.urlopen(req, timeout=40) as r:
                d = json.loads(r.read().decode("utf-8"))
            json.dump(d, open(p, "w", encoding="utf-8"), ensure_ascii=False)
            return sid, "ok"
        except Exception as e:  # noqa
            last = e
            time.sleep(1.5 * (i + 1))
    return sid, f"ERR {last}"


if __name__ == "__main__":
    os.makedirs(OUT, exist_ok=True)
    idx = json.load(open(os.path.join(RAW, "stations_index.json"), encoding="utf-8"))
    with ThreadPoolExecutor(6) as ex:
        res = list(ex.map(fetch, sorted(idx)))
    bad = [r for r in res if r[1].startswith("ERR")]
    print("ok", len(res) - len(bad), "bad", bad[:10])
