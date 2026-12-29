#!/usr/bin/env python3
"""Render a station model on top of its plan for visual verification.

  python3 tools/overlay.py SID [SID ...]   -> work/<SID>/overlay.png
"""
import json
import os
import sys

import cv2
import numpy as np

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
WORK = os.path.join(ROOT, "work")
MODELS = os.path.join(ROOT, "data", "models")
sys.path.insert(0, os.path.join(ROOT, "tools"))
from masks import build  # noqa: E402


def put(img, text, p, color=(0, 0, 255), scale=0.55):
    cv2.putText(img, text, (int(p[0]) + 6, int(p[1]) - 6), cv2.FONT_HERSHEY_SIMPLEX, scale, (255, 255, 255), 3, cv2.LINE_AA)
    cv2.putText(img, text, (int(p[0]) + 6, int(p[1]) - 6), cv2.FONT_HERSHEY_SIMPLEX, scale, color, 1, cv2.LINE_AA)


def overlay(sid):
    m = json.load(open(os.path.join(MODELS, sid + ".json"), encoding="utf-8"))
    seg = json.load(open(os.path.join(WORK, sid, "seg.json")))
    lab = cv2.imread(os.path.join(WORK, sid, "regions.png"), cv2.IMREAD_UNCHANGED)
    P = cv2.imread(os.path.join(WORK, sid, "plan_clean.png"))
    img = P.copy()
    mk = build(sid, m)
    floors = mk["walk"]
    tint = np.zeros_like(img)
    for lv, mask in floors.items():
        tint[mask > 0] = (120, 230, 120)
        tint[mk["slow"][lv] > 0] = (120, 200, 200)
    nw = np.isin(lab, [r["id"] for r in m.get("regions", []) if r.get("kind") == "nonwalk"]).astype(np.uint8)
    tint[nw > 0] = (120, 120, 240)
    tr = np.isin(lab, [r["id"] for r in m.get("regions", []) if r.get("kind") == "track"]).astype(np.uint8)
    tint[tr > 0] = (255, 200, 80)
    img = cv2.addWeighted(img, 0.6, tint, 0.4, 0)

    for t in m.get("tracks", []):
        a, b = np.array(t["a"], float), np.array(t["b"], float)
        cv2.arrowedLine(img, tuple(a.astype(int)), tuple(b.astype(int)), (255, 0, 0), 2, tipLength=0.03)
        put(img, f"{t['id']} {t.get('line')}号线 {t.get('dir')}", (a + b) / 2, (255, 0, 0))
    for c in m.get("connectors", []):
        u, l = c["upper_pos"], c["lower_pos"]
        col = {"stairs": (0, 0, 255), "escalator": (0, 140, 255), "elevator": (255, 0, 255)}[c["type"]]
        cv2.line(img, tuple(u), tuple(l), col, 2)
        cv2.circle(img, tuple(u), 5, col, -1)
        cv2.circle(img, tuple(l), 5, col, 2)
        put(img, f"{c['id']}:{c['type'][0]}", u, col)
    for e in m.get("exits", []):
        cv2.circle(img, tuple(e["pos"]), 7, (0, 0, 0), -1)
        cv2.circle(img, tuple(e["pos"]), 5, (0, 220, 255), -1)
        put(img, e.get("label") or e["id"], e["pos"], (0, 90, 200), 0.65)
    for g in m.get("gates", []):
        cv2.rectangle(img, (int(g["pos"][0]) - 6, int(g["pos"][1]) - 6), (int(g["pos"][0]) + 6, int(g["pos"][1]) + 6), (0, 0, 255), 2)
        put(img, "闸", g["pos"], (0, 0, 255))
    for p in m.get("pois", []):
        cv2.circle(img, tuple(p["pos"]), 4, (160, 0, 160), -1)
        put(img, p.get("type", "?"), p["pos"], (160, 0, 160))
    cv2.imwrite(os.path.join(WORK, sid, "overlay.png"), img)
    print(sid, "overlay written")


if __name__ == "__main__":
    for sid in sys.argv[1:]:
        overlay(sid)
