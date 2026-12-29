#!/usr/bin/env python3
"""Prepare a station drawing for digitisation (v2, all drawing styles).

  python3 tools/prep.py SID [SID ...]

Styles
  A : axonometric view + boxed 2D evacuation plan  -> plan = plan box content
  B : per-level orthographic plans on a saturated background -> plan = drawing
  C : exploded plan (levels stacked) on a light background       -> plan = drawing

Outputs (under work/<SID>/):
  plan.png        the plan, scaled to 1500 px wide, with a labelled pixel grid
                  (this is THE coordinate system of the model file)
  plan_meta.json  mapping plan.png pixels -> original drawing pixels
  iso.png         (style A only) the axonometric view, for reading semantics
"""
import json
import os
import sys

import cv2
import numpy as np

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
IMG = os.path.join(ROOT, "data", "img")
WORK = os.path.join(ROOT, "work")
sys.path.insert(0, os.path.join(ROOT, "tools"))
from find_plan import find_plan_box  # noqa: E402

PLAN_W = 1500
GRID = 50
STRIP = 18


def draw_grid(img, step, major, alpha=0.35):
    out = img.copy()
    h, w = img.shape[:2]
    for x in range(0, w, step):
        c = (255, 0, 255) if x % major == 0 else (255, 170, 255)
        cv2.line(out, (x, 0), (x, h - 1), c, 1)
    for y in range(0, h, step):
        c = (255, 0, 255) if y % major == 0 else (255, 170, 255)
        cv2.line(out, (0, y), (w - 1, y), c, 1)
    img[:] = cv2.addWeighted(out, alpha, img, 1 - alpha, 0)
    canvas = cv2.copyMakeBorder(img, STRIP, 0, STRIP, 0, cv2.BORDER_CONSTANT, value=(255, 255, 255))
    for x in range(0, w, major):
        cv2.putText(canvas, str(x), (x + STRIP + 2, 13), cv2.FONT_HERSHEY_SIMPLEX, 0.42, (0, 0, 0), 1, cv2.LINE_AA)
    for y in range(0, h, major):
        cv2.putText(canvas, str(y), (2, y + STRIP + 5), cv2.FONT_HERSHEY_SIMPLEX, 0.42, (0, 0, 0), 1, cv2.LINE_AA)
    return canvas


def content_bbox(c, title_frac=0.10, thr=238):
    hh, ww = c.shape[:2]
    y_off = int(hh * title_frac)
    nonwhite = (c[y_off:].min(axis=2) < thr)
    ys, xs = np.where(nonwhite)
    if len(xs) == 0:
        return 0, 0, ww, hh
    return int(xs.min()), int(ys.min()) + y_off, int(xs.max()) + 1, int(ys.max()) + 1 + y_off


def footer_top(bgr):
    """First row of the dark footer band (title bar) at the bottom, or H."""
    H = bgr.shape[0]
    gray = bgr.max(axis=2).mean(axis=1)
    y = H - 1
    while y > H // 2 and gray[y] < 110:
        y -= 1
    return y + 1 if y < H - 20 else H


def prep(sid, force=None):
    out = os.path.join(WORK, sid)
    os.makedirs(out, exist_ok=True)
    bgr = cv2.imread(os.path.join(IMG, sid + ".jpg"))
    H, W = bgr.shape[:2]
    box = None if force in ("B", "C") else find_plan_box(bgr)
    if box is not None:
        style = "A"
        x0, y0, x1, y1 = box
        c = bgr[y0:y1, x0:x1]
        cx0, cy0, cx1, cy1 = content_bbox(c)
        pad = 12
        cx0, cy0 = max(0, cx0 - pad), max(0, cy0 - pad)
        cx1, cy1 = min(c.shape[1], cx1 + pad), min(c.shape[0], cy1 + pad)
        P = c[cy0:cy1, cx0:cx1]
        ox, oy = x0 + cx0, y0 + cy0
        iso = bgr[0:max(200, y0 - 10), :]
    else:
        style = force or "C"
        ft = footer_top(bgr)
        P = bgr[0:ft, :]
        ox, oy = 0, 0
        iso = None
    k = PLAN_W / float(P.shape[1])
    Pu = cv2.resize(P, (PLAN_W, int(round(P.shape[0] * k))),
                    interpolation=cv2.INTER_CUBIC if k > 1 else cv2.INTER_AREA)
    cv2.imwrite(os.path.join(out, "plan.png"), draw_grid(Pu.copy(), GRID, 100))
    cv2.imwrite(os.path.join(out, "plan_clean.png"), Pu)
    meta = {"sid": sid, "style": style, "image_size": [W, H], "k": k, "strip": STRIP,
            "orig_x": ox, "orig_y": oy, "plan_size": [Pu.shape[1], Pu.shape[0]]}
    json.dump(meta, open(os.path.join(out, "plan_meta.json"), "w"), indent=1)
    if iso is not None:
        sc = 1500.0 / iso.shape[1]
        iu = cv2.resize(iso, (1500, int(iso.shape[0] * sc)), interpolation=cv2.INTER_AREA)
        cv2.imwrite(os.path.join(out, "iso.png"), draw_grid(iu.copy(), 100, 100, alpha=0.30))
        cv2.imwrite(os.path.join(out, "iso_clean.png"), iu)
    print(sid, "style", style, "plan", P.shape, "k=%.2f" % k)


if __name__ == "__main__":
    for sid in sys.argv[1:]:
        prep(sid)
