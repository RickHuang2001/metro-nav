#!/usr/bin/env python3
"""Fetch official trip plans (m.shmetro.com plantrip) to derive
   - adjacency of stops on every line (incl. branches / the Line 4 loop)
   - official per-hop running times
   - fares (informational)

For every stop S of every line we ask the planner for S -> first stop and
first stop -> S of that line; the returned passStationList gives the ordered
stops and the running time of every hop.  Results are cached in
data/raw/plantrip/<line>_<from>_<to>.json so the script is resumable.
"""
import json
import os
import sys
import time
import urllib.request
from concurrent.futures import ThreadPoolExecutor

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
RAW = os.path.join(ROOT, "data", "raw")
OUT = os.path.join(RAW, "plantrip")
URL = ("https://m.shmetro.com/interface/plantrip/pt.aspx?func=plantrip"
       "&startId={a}&endId={b}&planTime=10:00&week=5&ticket=oneWay&type=0")
UA = {"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64)",
      "Referer": "https://service.shmetro.com/cphc/index.htm"}


def fetch(a, b):
    p = os.path.join(OUT, f"{a}_{b}.json")
    if os.path.exists(p) and os.path.getsize(p) > 20:
        return json.load(open(p, encoding="utf-8"))
    last = None
    for i in range(4):
        try:
            req = urllib.request.Request(URL.format(a=a, b=b), headers=UA)
            with urllib.request.urlopen(req, timeout=40) as r:
                d = json.loads(r.read().decode("utf-8"))
            json.dump(d, open(p, "w", encoding="utf-8"), ensure_ascii=False)
            return d
        except Exception as e:  # noqa
            last = e
            time.sleep(1.5 * (i + 1))
    raise last


def main():
    os.makedirs(OUT, exist_ok=True)
    idx = json.load(open(os.path.join(RAW, "stations_index.json"), encoding="utf-8"))
    by_line = {}
    for sid, v in idx.items():
        for ln in v["lines"]:
            by_line.setdefault(ln, []).append(sid)
    # keep the official order of the line's station list
    order = {}
    for ln in by_line:
        d = json.load(open(os.path.join(RAW, f"lineStations_{ln}.json"), encoding="utf-8"))
        order[ln] = [s["id"].replace("station", "") for s in d["levels"][0]["locations"]]

    jobs = []
    for ln, sids in order.items():
        first = sids[0]
        for s in sids:
            if s != first:
                jobs.append((s, first))
                jobs.append((first, s))
    jobs = sorted(set(jobs))
    print("queries:", len(jobs))

    def run(j):
        try:
            fetch(*j)
            return None
        except Exception as e:  # noqa
            return (j, str(e))

    with ThreadPoolExecutor(6) as ex:
        bad = [r for r in ex.map(run, jobs) if r]
    print("failed:", len(bad), bad[:5])


if __name__ == "__main__":
    main()
