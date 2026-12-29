#!/usr/bin/env python3
"""Shared mask building for a station model (used by validate / overlay / compile)."""
import json
import os

import cv2
import numpy as np

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
WORK = os.path.join(ROOT, "work")
MODELS = os.path.join(ROOT, "data", "models")


def load_model(sid):
    """Model with iso-derived elements merged in (see tools/isomap.py)."""
    from isomap import normalize
    import os
    m = json.load(open(os.path.join(MODELS, sid + ".json"), encoding="utf-8"))
    if m.get("iso"):
        meta = json.load(open(os.path.join(WORK, sid, "plan_meta.json")))
        m, info = normalize(m, tuple(meta["plan_size"]))
    else:
        info = None
    if info:
        m.setdefault("_warnings", []).extend(info["warnings"])
    return m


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


def build(sid, model=None):
    """Returns dict with P (plan image), lab (region label map), bg,
    walk[level] (uint8 walkable mask), slow[level] (walkable but stairs-like)."""
    if model is None:
        model = load_model(sid)
    P = cv2.imread(os.path.join(WORK, sid, "plan_clean.png"))
    lab = cv2.imread(os.path.join(WORK, sid, "regions.png"), cv2.IMREAD_UNCHANGED)
    bg = background_mask(P, model.get("style", "A"))
    kinds = {}
    for r in model.get("regions", []):
        kinds.setdefault(r.get("kind", "ignore"), []).append(r["id"])
    blocked = np.isin(lab, kinds.get("nonwalk", []) + kinds.get("track", []) + kinds.get("ignore", []))
    allowed = (~bg) & (~blocked)
    if model.get("unlabeled") == "nonwalk":
        # segmentation missed the floors and they were supplied as _extra_floor
        # polygons: everything the segmentation did not label is then not floor
        allowed = allowed & (lab > 0)
    walk, slow, stairs_by = {}, {}, {}
    for lv in [l["id"] for l in model.get("levels", [])]:
        base = np.isin(lab, [r["id"] for r in model.get("regions", [])
                             if r.get("kind") == "floor" and r.get("level") == lv]).astype(np.uint8)
        for poly in (model.get("_extra_floor") or {}).get(lv, []):
            cv2.fillPoly(base, [np.array(poly, np.int32).reshape(-1, 1, 2)], 1)
        m1 = cv2.morphologyEx(base, cv2.MORPH_CLOSE, np.ones((9, 9), np.uint8))
        k = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (61, 61))
        m2 = cv2.morphologyEx(base, cv2.MORPH_CLOSE, k)
        # stair / escalator symbols: blocks of unlabelled pixels (dense in a
        # 21px window, unlike thin walls or text) that touch the floor
        un = (allowed & (lab == 0)).astype(np.uint8)
        dens = cv2.boxFilter(un.astype(np.float32), -1, (21, 21), normalize=True)
        cand = (un & (dens >= 0.65)).astype(np.uint8)
        cand = cv2.morphologyEx(cand, cv2.MORPH_OPEN, np.ones((3, 3), np.uint8))
        near = cv2.dilate(m1, np.ones((5, 5), np.uint8))
        stairs = np.zeros_like(m1)
        n, cc, stats, _ = cv2.connectedComponentsWithStats(cand, connectivity=8)
        for i in range(1, n):
            x, y, bw, bh, a = stats[i]
            if a < 150:
                continue
            if not near[y:y + bh, x:x + bw][cc[y:y + bh, x:x + bw] == i].any():
                continue
            stairs[y:y + bh, x:x + bw][cc[y:y + bh, x:x + bw] == i] = 1
        w = (m1 | (m2 & allowed.astype(np.uint8)) | stairs).astype(np.uint8)
        stairs_by[lv] = stairs
        walk[lv] = w
        slow[lv] = (w & (1 - m1)).astype(np.uint8)
    return {"P": P, "lab": lab, "bg": bg, "walk": walk, "slow": slow, "kinds": kinds, "stairs": stairs_by}


def snap(mask, pt, max_d=None):
    """Nearest walkable pixel to pt. Returns (distance, (x, y))."""
    if mask is None or mask.sum() == 0:
        return 1e9, None
    ys, xs = np.where(mask > 0)
    d = (xs - pt[0]) ** 2 + (ys - pt[1]) ** 2
    j = int(np.argmin(d))
    return float(np.sqrt(d[j])), (int(xs[j]), int(ys[j]))
