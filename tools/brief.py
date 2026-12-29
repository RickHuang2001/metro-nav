#!/usr/bin/env python3
"""Print the official facts of a station drawing (exits / lifts / toilets).

  python3 tools/brief.py SID [SID ...]
"""
import json
import os
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
RAW = os.path.join(ROOT, "data", "raw")
IDX = json.load(open(os.path.join(RAW, "stations_index.json"), encoding="utf-8"))


def brief(sid):
    info = json.load(open(os.path.join(RAW, f"stationInfo_{sid}.json"), encoding="utf-8"))[0]
    print(f"=== {sid} {info['name_cn']} ({info.get('name_en','')})  lines={info.get('lines')}  code={info.get('station_code')}")
    try:
        ent = json.loads(info.get("entrance_info") or "{}")
    except Exception:
        ent = {}
    for blk in ent.get("line", []):
        for e in blk.get("entrance", []):
            status = "" if e.get("status", 1) == 1 else "  [关闭/施工]"
            print(f"  出入口 {e.get('id_alias') or e.get('id')}: {e.get('description','')}  {e.get('memo','')}{status}")
    try:
        lifts = json.loads(info.get("elevator") or "{}")
    except Exception:
        lifts = {}
    for blk in lifts.get("line", []):
        for e in blk.get("elevator", []):
            print(f"  电梯[{blk.get('lineno')}号线]: {e.get('description','')}")
    try:
        t = json.loads(info.get("toilet_position") or "{}")
    except Exception:
        t = {}
    for e in t.get("toilet", []):
        print(f"  卫生间[{e.get('lineno')}号线]: {e.get('description','')}")


if __name__ == "__main__":
    for sid in sys.argv[1:]:
        brief(sid)
