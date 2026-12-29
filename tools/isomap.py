#!/usr/bin/env python3
"""Fallback for drawings whose plan has no platform level: the platform is
read from the axonometric view (iso.png) instead.

The model may contain an "iso" block with coordinates in iso.png pixels
(same convention as plan.png: the grid labels, strip excluded):

  "iso": {
    "tracks": [{"id": "T1", "line": 1, "dir": "往莘庄", "iso_a": [u, v], "iso_b": [u, v]}],
    "connectors": [{"id": "C1", "type": "stairs", "upper": "B1", "lower": "B2",
                    "upper_pos": [x, y], "lower_iso": [u, v]}],
    "platforms": [{"level": "B2", "poly_iso": [[u, v], ...]}]
  }

iso_a -> iso_b is the direction of travel.  The platform level is handled as
its own little "plan" in iso pixels: everything is shifted into the plan
canvas (no scaling, so the level keeps its own scale) and then goes through
the normal pipeline.  Its position relative to the hall is only approximate
(used for the 3-D picture; walking times inside each level are unaffected).
"""
import copy

import cv2
import numpy as np


def normalize(m, plan_size):
    """Returns (model with iso elements merged into plan px, info dict)."""
    iso = m.get("iso")
    if not iso:
        return m, None
    m = copy.deepcopy(m)
    W, H = plan_size
    info = {"warnings": []}
    tracks = iso.get("tracks") or []
    conns = iso.get("connectors") or []
    plats = iso.get("platforms") or []
    levels = [p["level"] for p in plats] or sorted({c["lower"] for c in conns})
    if not tracks or not plats:
        raise ValueError("iso needs tracks and platforms")
    pts = []
    for t in tracks:
        pts += [t["iso_a"], t["iso_b"]]
    for c in conns:
        pts.append(c["lower_iso"])
    for p in plats:
        pts += p["poly_iso"]
    pts = np.array(pts, float)
    x0, y0 = pts.min(axis=0)
    x1, y1 = pts.max(axis=0)
    if x1 - x0 > W - 20:
        raise ValueError("iso platform is wider than the plan canvas")
    dx = W / 2.0 - (x0 + x1) / 2.0
    dy = (H - 10) - y1                       # bottom of the plan canvas
    if y0 + dy < 0:
        dy = -y0 + 5

    def sh(p):
        return [float(p[0] + dx), float(p[1] + dy)]

    lv = levels[0]
    for t in tracks:
        m.setdefault("tracks", []).append({"id": t["id"], "level": lv, "line": t["line"], "dir": t.get("dir", ""),
                                           "a": sh(t["iso_a"]), "b": sh(t["iso_b"]), "from_iso": True})
    for c in conns:
        cc = {"id": c["id"], "type": c["type"], "upper": c["upper"], "lower": c["lower"],
              "upper_pos": c["upper_pos"], "lower_pos": sh(c["lower_iso"]), "from_iso": True}
        if c.get("upper_ends"):
            cc["upper_ends"] = c["upper_ends"]
        if c.get("lower_ends_iso"):
            cc["lower_ends"] = [sh(q) for q in c["lower_ends_iso"]]
        if "top" in c:
            cc["top"] = bool(c["top"])
        if c.get("dir"):
            cc["dir"] = c["dir"]
        m.setdefault("connectors", []).append(cc)
    extra = {}
    for p in plats:
        extra.setdefault(p["level"], []).append([sh(q) for q in p["poly_iso"]])
    m["_extra_floor"] = extra
    m["_iso_info"] = info
    return m, info
