#!/usr/bin/env python3
"""Run prep+segment for many drawings in parallel and summarise the results.

  python3 tools/segment_all.py [N]     (N = limit, default all)
Writes data/seg_summary.json
"""
import json
import os
import sys
from concurrent.futures import ProcessPoolExecutor

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "tools"))
IMG = os.path.join(ROOT, "data", "img")


def run(sid):
    import prep
    import segment
    try:
        prep.prep(sid)
        segment.segment(sid)
        s = json.load(open(os.path.join(ROOT, "work", sid, "seg.json")))
        return {"sid": sid, "ok": True, "style": s["style"], "size": s["plan_size"],
                "regions": len(s["regions"])}
    except Exception as e:  # noqa
        return {"sid": sid, "ok": False, "err": repr(e)}


if __name__ == "__main__":
    sids = sorted(f[:-4] for f in os.listdir(IMG) if f.endswith(".jpg"))
    if len(sys.argv) > 1:
        sids = sids[: int(sys.argv[1])]
    with ProcessPoolExecutor(8) as ex:
        res = list(ex.map(run, sids, chunksize=4))
    json.dump(res, open(os.path.join(ROOT, "data", "seg_summary.json"), "w"), indent=1)
    ok = [r for r in res if r["ok"]]
    print("done", len(res), "ok", len(ok))
    print("styles:", sorted({s: sum(1 for r in ok if r["style"] == s) for s in "ABC"}.items()))
    print("regions hist:", sorted({b: sum(1 for r in ok if r["regions"] == b) for b in set(r["regions"] for r in ok)}.items())[:12])
    for r in res:
        if not r["ok"]:
            print("ERR", r)
