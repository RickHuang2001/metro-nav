#!/usr/bin/env python3
"""Colour segmentation of a prepared plan (CV half of the digitisation).

  python3 tools/segment.py SID [SID ...]

The plan is split into *regions*: connected components of one dominant colour.
The digitiser (a vision model) only has to say, for every region id, which
level it belongs to and what it is (floor / track / non-walkable ...).

Writes work/<SID>/seg.json, seg.png (preview with region ids), regions.png
(16-bit label map, plan resolution).
"""
import json
import os
import sys

import cv2
import numpy as np

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
WORK = os.path.join(ROOT, "work")
MIN_AREA_FRAC = 0.0006  # region must cover this fraction of the plan
MAX_PALETTE = 14
MERGE_DIST = 26.0


def background_mask(P, style, tol=16):
    """Background = pixels close to the modal border colour that are connected
    to the image border (floors of a similar colour are enclosed by outlines)."""
    if style == "A":
        return P.min(axis=2) >= 240
    border = np.concatenate([P[:6].reshape(-1, 3), P[:, :6].reshape(-1, 3), P[:, -6:].reshape(-1, 3)])
    q = (border // 16 * 16)
    vals, cnt = np.unique(q, axis=0, return_counts=True)
    bg = vals[cnt.argmax()].astype(np.int16)
    cand = (np.abs(P.astype(np.int16) - bg).max(axis=2) <= tol).astype(np.uint8)
    n, lab = cv2.connectedComponents(cand, connectivity=8)
    touch = np.unique(np.concatenate([lab[0], lab[:, 0], lab[:, -1]]))
    touch = touch[touch > 0]
    return np.isin(lab, touch)


def split_by_gaps(mask, min_gap=7):
    rows = mask.any(axis=1)
    H = len(rows)
    bands = []
    y = 0
    while y < H:
        if rows[y]:
            y0 = y
            while y < H and rows[y]:
                y += 1
            if bands and y0 - bands[-1][1] < min_gap:
                bands[-1][1] = y
            else:
                bands.append([y0, y])
        else:
            y += 1
    return bands


def palette(P, fg):
    """Dominant colours of the foreground (coarse histogram + merging)."""
    q = (P[fg] // 12 * 12 + 6)
    vals, cnt = np.unique(q, axis=0, return_counts=True)
    order = np.argsort(-cnt)
    pal = []
    for i in order:
        c = vals[i].astype(np.float32)
        if cnt[i] < 0.002 * fg.sum():
            break
        if all(np.linalg.norm(c - p) >= MERGE_DIST for p in pal):
            pal.append(c)
        if len(pal) >= MAX_PALETTE:
            break
    return np.array(pal, np.float32)


def segment(sid):
    out = os.path.join(WORK, sid)
    meta = json.load(open(os.path.join(out, "plan_meta.json")))
    P = cv2.imread(os.path.join(out, "plan_clean.png"))
    H, W = P.shape[:2]
    bg = background_mask(P, meta["style"])
    fg = ~bg
    S = cv2.medianBlur(P, 5)
    pal = palette(S, fg)
    if len(pal) == 0:
        print(sid, "no palette")
        return
    d = np.linalg.norm(S[:, :, None, :].astype(np.float32) - pal[None, None, :, :], axis=3)
    lab = d.argmin(axis=2)
    dist = d.min(axis=2)
    lab[(dist > 34) | bg] = -1
    # absorb unassigned pixels into their nearest class later via closing
    min_area = max(300, MIN_AREA_FRAC * W * H)

    regions = []
    label_map = np.zeros((H, W), np.uint16)
    rid = 0
    for ci in range(len(pal)):
        m = (lab == ci).astype(np.uint8)
        if m.sum() < min_area:
            continue
        m = cv2.morphologyEx(m, cv2.MORPH_OPEN, np.ones((5, 5), np.uint8))
        n, cc, stats, _ = cv2.connectedComponentsWithStats(m, connectivity=8)
        for i in range(1, n):
            x, y, w, h, a = stats[i]
            if a < min_area:
                continue
            comp = (cc == i)
            for (y0, y1) in split_by_gaps(comp):
                sub = np.zeros_like(comp)
                sub[y0:y1] = comp[y0:y1]
                sa = int(sub.sum())
                if sa < min_area:
                    continue
                ys, xs = np.where(sub)
                rid += 1
                label_map[sub] = rid
                r, g, b = [int(round(v)) for v in pal[ci]]
                regions.append({
                    "id": rid, "rgb": [r, g, b], "hex": "#%02x%02x%02x" % (r, g, b),
                    "area": sa, "bbox": [int(xs.min()), int(ys.min()), int(xs.max()) + 1, int(ys.max()) + 1],
                    "cx": round(float(xs.mean()), 1), "cy": round(float(ys.mean()), 1)})
    cv2.imwrite(os.path.join(out, "regions.png"), label_map)

    rng = np.random.RandomState(3)
    overlay = np.zeros_like(P)
    for r in regions:
        overlay[label_map == r["id"]] = rng.randint(70, 255, 3)
    dbg = P.copy()
    m_any = overlay.sum(axis=2) > 0
    dbg[m_any] = cv2.addWeighted(P, 0.5, overlay, 0.5, 0)[m_any]
    for r in regions:
        cx, cy = int(r["cx"]), int(r["cy"])
        y0, x0 = max(0, cy - 60), max(0, cx - 60)
        win = label_map[y0:cy + 60, x0:cx + 60] == r["id"]
        ys, xs = np.where(win)
        if len(xs):
            j = np.argmin((xs - (cx - x0)) ** 2 + (ys - (cy - y0)) ** 2)
            tx, ty = x0 + xs[j], y0 + ys[j]
        else:
            tx, ty = cx, cy
        cv2.putText(dbg, str(r["id"]), (tx - 7, ty + 6), cv2.FONT_HERSHEY_SIMPLEX, 0.6, (255, 255, 255), 3, cv2.LINE_AA)
        cv2.putText(dbg, str(r["id"]), (tx - 7, ty + 6), cv2.FONT_HERSHEY_SIMPLEX, 0.6, (0, 0, 255), 1, cv2.LINE_AA)
    cv2.imwrite(os.path.join(out, "seg.png"), dbg)
    json.dump({"sid": sid, "style": meta["style"], "plan_size": [W, H], "regions": regions},
              open(os.path.join(out, "seg.json"), "w"), indent=1)
    print(sid, "style", meta["style"], "size", (W, H), "palette", len(pal), "regions", len(regions))


if __name__ == "__main__":
    for sid in sys.argv[1:]:
        segment(sid)
