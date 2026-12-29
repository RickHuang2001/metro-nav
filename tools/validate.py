#!/usr/bin/env python3
"""Validate a station model (data/models/<SID>.json) against the drawing.

  python3 tools/validate.py SID [SID ...]

Checks structure, references and geometry (points must lie on the walkable
floor of their level, tracks on a track region).  Prints a report and exits
non-zero when there are errors.
"""
import json
import os
import sys

import cv2
import numpy as np

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
WORK = os.path.join(ROOT, "work")
MODELS = os.path.join(ROOT, "data", "models")
KINDS = {"floor", "track", "nonwalk", "ignore"}
CTYPES = {"stairs", "escalator", "elevator"}
SNAP = 30          # px: how far a point may be from the floor before it is an error


sys.path.insert(0, os.path.join(ROOT, "tools"))
from masks import load_model, build, snap  # noqa: E402


def load(sid):
    m = load_model(sid)
    seg = json.load(open(os.path.join(WORK, sid, "seg.json")))
    lab = cv2.imread(os.path.join(WORK, sid, "regions.png"), cv2.IMREAD_UNCHANGED)
    return m, seg, lab


def validate(sid):
    err, warn = [], []
    try:
        m, seg, lab = load(sid)
    except Exception as e:  # noqa
        return [f"cannot load: {e}"], []
    levels = {l["id"]: l for l in m.get("levels", [])}
    if not levels:
        err.append("no levels")
    seg_ids = {r["id"] for r in seg["regions"]}
    labeled = {}
    for r in m.get("regions", []):
        if r.get("id") not in seg_ids:
            err.append(f"region {r.get('id')} not in segmentation")
        if r.get("kind") not in KINDS:
            err.append(f"region {r.get('id')} bad kind {r.get('kind')!r}")
        if r.get("kind") in ("floor", "track") and r.get("level") not in levels:
            err.append(f"region {r.get('id')} level {r.get('level')!r} unknown")
        labeled[r.get("id")] = r
    missing = sorted(seg_ids - set(labeled))
    if missing:
        err.append(f"regions without label: {missing}")
    floors = build(sid, m)["walk"]
    for lv in levels:
        if lv not in floors:
            err.append(f"level {lv} has no floor region")

    track_regions = np.isin(lab, [r["id"] for r in m.get("regions", []) if r.get("kind") == "track"]).astype(np.uint8)
    tids = set()
    for t in m.get("tracks", []):
        if t["id"] in tids:
            err.append(f"duplicate track id {t['id']}")
        tids.add(t["id"])
        if t.get("level") not in levels:
            err.append(f"track {t['id']} level unknown")
        if not t.get("dir"):
            err.append(f"track {t['id']} has no direction label")
        for k in ("a", "b"):
            p = t.get(k)
            if not (isinstance(p, list) and len(p) == 2):
                err.append(f"track {t['id']} missing {k}")
        if isinstance(t.get("a"), list) and isinstance(t.get("b"), list):
            if np.hypot(t["a"][0] - t["b"][0], t["a"][1] - t["b"][1]) < 60:
                err.append(f"track {t['id']} a/b too close")
            for k in ("a", "b"):
                if t.get("from_iso"):
                    continue
                if not track_regions.any():
                    continue          # nothing to snap to: the segmentation missed this strip
                d, _ = snap(track_regions, t[k])
                if d > 40:
                    warn.append(f"track {t['id']} {k} is {d:.0f}px from any track region (segmentation missed the strip?)")
        if "region" in t and t["region"] not in seg_ids:
            err.append(f"track {t['id']} region {t['region']} not in segmentation")

    seen = set()
    for e in m.get("exits", []):
        key = str(e.get("id"))
        if key in seen:
            err.append(f"duplicate exit id {key}")
        seen.add(key)
        lv = e.get("level")
        if lv not in levels:
            err.append(f"exit {key} level {lv!r} unknown")
            continue
        p = e.get("pos")
        if not (isinstance(p, list) and len(p) == 2):
            err.append(f"exit {key} bad pos")
            continue
        d, q = snap(floors.get(lv), p)
        if d > SNAP:
            err.append(f"exit {key} pos is {d:.0f}px from the floor of {lv} (nearest {q})")
        elif d > 8:
            warn.append(f"exit {key} pos snapped by {d:.0f}px")

    seen = set()
    for c in m.get("connectors", []):
        cid = c.get("id")
        if cid in seen:
            err.append(f"duplicate connector id {cid}")
        seen.add(cid)
        if c.get("type") not in CTYPES:
            err.append(f"connector {cid} bad type {c.get('type')!r}")
        for lvk, pk in (("upper", "upper_pos"), ("lower", "lower_pos")):
            lv = c.get(lvk)
            if lv not in levels:
                err.append(f"connector {cid} {lvk} level {lv!r} unknown")
                continue
            p = c.get(pk)
            if not (isinstance(p, list) and len(p) == 2):
                err.append(f"connector {cid} bad {pk}")
                continue
            d, q = snap(floors.get(lv), p)
            if d > SNAP:
                err.append(f"connector {cid} {pk} is {d:.0f}px from the floor of {lv} (nearest {q})")
            elif d > 8:
                warn.append(f"connector {cid} {pk} snapped by {d:.0f}px")
        if c.get("upper") == c.get("lower"):
            err.append(f"connector {cid} upper == lower")

    for g in m.get("gates", []):
        if g.get("level") not in levels:
            err.append(f"gate level {g.get('level')!r} unknown")
    return err, warn


if __name__ == "__main__":
    bad = False
    for sid in sys.argv[1:]:
        err, warn = validate(sid)
        print(f"== {sid}: {len(err)} errors, {len(warn)} warnings")
        for e in err:
            print("  ERROR", e)
        for w in warn:
            print("  warn ", w)
        bad = bad or bool(err)
    sys.exit(1 if bad else 0)
