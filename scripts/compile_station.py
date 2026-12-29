#!/usr/bin/env python3
"""Compile station model(s) into a station package for the app.

  python3 scripts/compile_station.py SID [SID ...]     (drawing ids)
  python3 scripts/compile_station.py --all

Input : data/models/<SID>.json, work/<SID>/{plan_clean,regions}.png
Output: app/data/stations/<name>.json  (one package per station name; a
        station whose lines have separate drawings gets several parts)

Coordinates in the package are metres in a station frame: x right, y "down"
on the plan, z = level height.  The reference level is the one with the most
tracks; other levels are aligned to it through the connectors that link them.
"""
import base64
import json
import os
import re
import sys

import cv2
import numpy as np
from scipy.sparse import coo_matrix
from scipy.sparse.csgraph import dijkstra

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "tools"))
from masks import build, load_model  # noqa: E402

MODELS = os.path.join(ROOT, "data", "models")
OUT = os.path.join(ROOT, "app", "data", "stations")
LINES = json.load(open(os.path.join(ROOT, "data", "lines.json"), encoding="utf-8"))
CELL_M = 0.5            # nav grid cell (m)
WALK_SPEED = 1.25       # m/s on flat floor
SLOW_FACTOR = 2.2       # cost multiplier on stair symbols inside floors
DOOR_OFFSET_M = 1.9     # door node distance from track centre line
INF = 65535


# ----------------------------------------------------------------- helpers
def formation(line, sid, direction):
    f = LINES[str(line)]
    cars = f["cars"]
    br = f.get("branch")
    if br:
        names = [n.strip() for n in br.get("stations", [])]
        if sid in names or any(n and n in direction for n in names):
            cars = br["cars"]
    return {"cars": cars, "doors": f["doors"], "pitch": f["pitch"], "door_pitch": f["door_pitch"]}


def pca_extent(xs, ys):
    pts = np.stack([xs, ys], 1).astype(np.float64)
    c = pts.mean(0)
    _, _, vt = np.linalg.svd(pts - c, full_matrices=False)
    axis = vt[0]
    proj = (pts - c) @ axis
    return c, axis, float(proj.min()), float(proj.max())


def umeyama(src, dst, scale=None):
    """2-D similarity src -> dst (least squares). Returns (a, R, t)."""
    src = np.asarray(src, float)
    dst = np.asarray(dst, float)
    ms, md = src.mean(0), dst.mean(0)
    s0, d0 = src - ms, dst - md
    H = s0.T @ d0 / len(src)
    U, S, Vt = np.linalg.svd(H)
    D = np.eye(2)
    if np.linalg.det(Vt.T @ U.T) < 0:
        D[1, 1] = -1
    R = Vt.T @ D @ U.T
    if scale is None:
        var = (s0 ** 2).sum() / len(src)
        scale = float((S * np.diag(D)).sum() / var) if var > 0 else 1.0
    t = md - scale * R @ ms
    return float(scale), R, t


def apply_tf(T, p):
    a, R, t = T
    p = np.asarray(p, float)
    return a * (R @ p) + t if p.ndim == 1 else a * (p @ R.T) + t


# ----------------------------------------------------------------- compile
def _md5(path):
    import hashlib
    return hashlib.md5(open(path, "rb").read()).hexdigest()


def station_sids(name):
    idx = json.load(open(os.path.join(ROOT, "data", "raw", "stations_index.json"), encoding="utf-8"))
    return sorted(s for s, v in idx.items() if v["name"] == name)


def compile_part(sid, portals=None, drop_links=False):
    m = load_model(sid)
    # other stops of the same station whose drawing is the identical image
    mine = _md5(os.path.join(ROOT, "data", "img", sid + ".jpg"))
    shared = [s for s in station_sids(m.get("name", "")) if _md5(os.path.join(ROOT, "data", "img", s + ".jpg")) == mine]
    line_of = {s: json.load(open(os.path.join(ROOT, "data", "raw", "stations_index.json"), encoding="utf-8"))[s]["lines"][0]
               for s in shared}
    mk = build(sid, m)
    lab, walk, slow = mk["lab"], mk["walk"], mk["slow"]
    H, W = lab.shape
    levels = m["levels"]
    lv_ids = [l["id"] for l in levels]
    z = {l["id"]: float(l.get("z", 0)) for l in levels}
    warn = []

    # ---- tracks: geometry in plan px
    tracks = []
    for t in m.get("tracks", []):
        a = np.array(t["a"], float)
        b = np.array(t["b"], float)
        reg = t.get("region")
        if reg is not None and (lab == reg).sum() > 50:
            ys, xs = np.where(lab == reg)
            c, axis, lo, hi = pca_extent(xs, ys)
            length = hi - lo + 1
            if np.dot(axis, b - a) < 0:
                axis = -axis
            centre = c + axis * (lo + hi) / 2.0
        else:
            axis = (b - a) / np.linalg.norm(b - a)
            centre = (a + b) / 2.0
            length = float(np.linalg.norm(b - a))
            if not t.get("from_iso"):
                warn.append(f"track {t['id']}: no region, using a/b")
        fm = formation(t["line"], sid, t.get("dir", ""))
        train_len = fm["cars"] * fm["pitch"]
        tracks.append({"id": t["id"], "level": t["level"], "line": t["line"], "dir": t.get("dir", ""),
                       "centre": centre, "axis": axis, "len_px": length, "fm": fm, "train_len": train_len,
                       "a": a, "b": b, "scale": train_len / length, "has_region": reg is not None})
    # per-level scale (m per px)
    scale = {}
    for tr in tracks:
        scale.setdefault(tr["level"], []).append(tr["train_len"] / tr["len_px"])
    scale = {k: float(np.median(v)) for k, v in scale.items()}
    if not scale:
        return None, ["no track found: cannot calibrate scale"]
    ref = max(scale, key=lambda k: scale[k] * sum(1 for t in tracks if t["level"] == k))
    s_ref = scale[ref]

    # ---- a track given only by a/b still needs its strip: block a band along
    #      it, otherwise a strip the segmentation missed is treated as floor and
    #      the router walks across the rails
    for tr in tracks:
        if tr["has_region"] or tr["level"] not in scale:
            continue
        hw = 1.4 / scale[tr["level"]]                 # half width in px
        n = np.array([-tr["axis"][1], tr["axis"][0]])
        p0 = tr["centre"] - tr["axis"] * tr["len_px"] / 2.0
        p1 = tr["centre"] + tr["axis"] * tr["len_px"] / 2.0
        poly = np.array([p0 + n * hw, p1 + n * hw, p1 - n * hw, p0 - n * hw], np.int32).reshape(-1, 1, 2)
        cv2.fillPoly(walk[tr["level"]], [poly], 0)
        cv2.fillPoly(slow[tr["level"]], [poly], 0)

    # ---- align levels to the reference level
    T = {ref: (1.0, np.eye(2), np.zeros(2))}
    conn_by_pair = {}
    for c in m.get("connectors", []):
        conn_by_pair.setdefault((c["upper"], c["lower"]), []).append(c)
        conn_by_pair.setdefault((c["lower"], c["upper"]), []).append(c)
    def robust_rigid(src, dst, tol=30.0):
        """Rigid fit (fixed scale already applied to src) that ignores mispaired
        connectors: try every pair of correspondences, keep the transform with
        the most inliers, refit on them.  Returns (R, t, inliers) or None."""
        n = len(src)
        best = None
        for i in range(n):
            for j in range(i + 1, n):
                dp, dq = src[j] - src[i], dst[j] - dst[i]
                if np.hypot(*dp) < 20 or np.hypot(*dq) < 20:
                    continue
                ang = np.arctan2(dq[1], dq[0]) - np.arctan2(dp[1], dp[0])
                c_, s_ = np.cos(ang), np.sin(ang)
                R_ = np.array([[c_, -s_], [s_, c_]])
                t_ = dst[i] - R_ @ src[i]
                res = np.linalg.norm((src @ R_.T + t_) - dst, axis=1)
                inl = res < tol
                score = (int(inl.sum()), -float(res[inl].sum()) if inl.any() else 0.0)
                if best is None or score > best[0]:
                    best = (score, inl)
        if best is None or best[1].sum() < 2:
            return None
        inl = best[1]
        _, R_, t_ = umeyama(src[inl], dst[inl], scale=1.0)
        return R_, t_, inl

    todo = [ref]
    parent = {}
    while todo:
        lv = todo.pop(0)
        for (a_lv, b_lv), cs in conn_by_pair.items():
            if a_lv != lv or b_lv in T:
                continue
            src, dst, ids = [], [], []
            for c in cs:
                if c["upper"] == lv:
                    src.append(c["lower_pos"])
                    dst.append(c["upper_pos"])
                else:
                    src.append(c["upper_pos"])
                    dst.append(c["lower_pos"])
                ids.append(c["id"])
            src, dst = np.array(src, float), np.array(dst, float)
            a_fix = scale[b_lv] / scale[lv] if (b_lv in scale and lv in scale) else 1.0
            off = dst - src * a_fix
            med = np.median(off, axis=0)
            spread = float(np.abs(off - med).max()) if len(off) else 0.0
            if len(src) >= 2 and spread > 45:
                if a_fix != 1.0 or (b_lv in scale and lv in scale):
                    a = a_fix                       # both levels calibrated by tracks
                    rr = robust_rigid(src * a, dst)
                    if rr is not None:
                        R, t, inl = rr
                        bad = [ids[k] for k in range(len(ids)) if not inl[k]]
                        if bad:
                            warn.append(f"levels {a_lv}/{b_lv}: connector(s) {', '.join(bad)} do not fit the others "
                                        f"(mispaired? ignored in the alignment)")
                    else:
                        _, R, t = umeyama(src * a, dst, scale=1.0)
                else:
                    a, R, t = umeyama(src, dst)
                res = np.linalg.norm(apply_tf((a, R, t), src) - dst, axis=1)
                warn.append(f"levels {a_lv}/{b_lv}: similarity fit (scale {a:.2f}, "
                            f"rot {np.degrees(np.arctan2(R[1, 0], R[0, 0])):.0f} deg), "
                            f"residual {res.max():.0f}px")
                T[b_lv] = (a, R, t)
            else:
                if spread > 45:
                    warn.append(f"levels {a_lv}/{b_lv}: connector offsets differ by {spread:.0f}px")
                T[b_lv] = (a_fix, np.eye(2), med)
            parent[b_lv] = lv
            todo.append(b_lv)
    for lv in lv_ids:
        if lv not in T:
            T[lv] = (1.0, np.eye(2), np.zeros(2))
            warn.append(f"level {lv} not connected to {ref}: not aligned")

    # T[lv] maps lv px into its parent level; compose along the chain so that
    # every level is expressed in the reference level's px
    def _compose(T1, T2):
        a1, R1, t1 = T1
        a2, R2, t2 = T2
        return (a1 * a2, R1 @ R2, a1 * (R1 @ t2) + t1)

    T_abs = {ref: T[ref]}
    todo = [ref]
    while todo:
        lv = todo.pop(0)
        for b_lv, par in parent.items():
            if par == lv and b_lv not in T_abs:
                T_abs[b_lv] = _compose(T_abs[lv], T[b_lv])
                todo.append(b_lv)
    for lv in lv_ids:
        T[lv] = T_abs.get(lv, T[lv])

    def to_m(lv, p):
        q = apply_tf(T[lv], p) * s_ref
        return float(q[0]), float(q[1])

    # centre the station frame on the walkable area of the reference level
    ys, xs = np.where(walk[ref] > 0)
    cx, cy = to_m(ref, (xs.mean(), ys.mean()))
    allm = []
    for lv in lv_ids:
        ys, xs = np.where(walk[lv] > 0)
        if len(xs):
            allm.append(np.array([to_m(lv, (x, y)) for x, y in zip(xs[::50], ys[::50])]))
    allm = np.vstack(allm)
    cx, cy = allm.mean(axis=0)

    def to_m(lv, p):  # noqa: F811  (redefined with centring)
        q = apply_tf(T[lv], p) * s_ref
        return float(q[0] - cx), float(q[1] - cy)

    # ---- nav grid per level (in level px space, cell = CELL_M metres)
    grids = {}
    for lv in lv_ids:
        a = T[lv][0] * s_ref                      # metres per px on this level
        cs = CELL_M / a                            # cell size in px
        gw, gh = int(np.ceil(W / cs)), int(np.ceil(H / cs))
        jx = np.clip((np.arange(gw) * cs + cs / 2).astype(int), 0, W - 1)
        jy = np.clip((np.arange(gh) * cs + cs / 2).astype(int), 0, H - 1)
        g = walk[lv][np.ix_(jy, jx)].astype(np.uint8)
        sl = slow[lv][np.ix_(jy, jx)].astype(np.uint8)
        # a cell is walkable if any of the pixels it covers is walkable
        k = max(1, int(cs))
        if k > 1:
            g = cv2.dilate(g, np.ones((k, k), np.uint8)) & (cv2.erode(g, np.ones((k, k), np.uint8)) | g)
        ncomp, cclab = cv2.connectedComponents(g, connectivity=4)
        areas = np.bincount(cclab.ravel())
        areas[0] = 0
        main = cclab == int(areas.argmax())
        grids[lv] = {"g": g, "slow": sl, "cs": cs, "a": a, "main": main, "lab": cclab}

    # ---- nodes
    nodes = []

    def add_node(kind, ref_, lv, p, max_snap=12.0, **extra):
        d, q = (0.0, (int(round(p[0])), int(round(p[1]))))
        gr = grids[lv]
        gx, gy = int(p[0] / gr["cs"]), int(p[1] / gr["cs"])
        if not (0 <= gy < gr["g"].shape[0] and 0 <= gx < gr["g"].shape[1] and gr["g"][gy, gx]):
            d, q = _nearest_cell(gr, p)
            if q is None or d * gr["a"] > max_snap:
                if kind != "door":
                    warn.append(f"{kind} {ref_}: {d * gr['a']:.1f} m from walkable floor on {lv}")
                return None
        x, y = to_m(lv, q)
        nodes.append({"t": kind, "ref": ref_, "level": lv, "px": [q[0], q[1]], "x": round(x, 2), "y": round(y, 2), **extra})
        return len(nodes) - 1

    def _nearest_cell(gr, p):
        """Nearest walkable cell.  Levels can have several separate floors (two
        side platforms, several islands): prefer the main floor only when it is
        about as close as the nearest floor of any kind, so a point that sits
        on another platform is not dragged across the tracks."""
        cs = gr["cs"]
        best = (1e9, None)
        for mask in (gr["main"], None):
            ys, xs = np.where(gr["g"] > 0 if mask is None else mask)
            if len(xs) == 0:
                continue
            d = (xs * cs + cs / 2 - p[0]) ** 2 + (ys * cs + cs / 2 - p[1]) ** 2
            j = int(np.argmin(d))
            dd = float(np.sqrt(d[j]))
            q = (int(xs[j] * cs + cs / 2), int(ys[j] * cs + cs / 2))
            if mask is None:
                if dd + 2.0 / gr["a"] < best[0]:
                    best = (dd, q)
            else:
                best = (dd, q)
        return best

    exits = []
    for e in m.get("exits", []):
        i = add_node("exit", str(e["id"]), e["level"], e["pos"], label=e.get("label") or (str(e["id"]) + "号口"))
        if i is None:
            continue
        exits.append({"id": str(e["id"]), "label": e.get("label") or (str(e["id"]) + "号口"), "desc": e.get("desc", ""),
                      "level": e["level"], "node": i, "x": nodes[i]["x"], "y": nodes[i]["y"]})

    conns = []
    stairs_masks = mk.get("stairs", {})

    def snap_m(lv, q, max_m=3.0):
        """Nearest walkable point of level lv to a position given in metres."""
        a_, R, t = T[lv]
        p = R.T @ ((np.array(q, float) + np.array([cx, cy])) / s_ref - t) / a_
        gr = grids[lv]
        gx, gy = int(p[0] / gr["cs"]), int(p[1] / gr["cs"])
        if 0 <= gy < gr["g"].shape[0] and 0 <= gx < gr["g"].shape[1] and gr["g"][gy, gx]:
            return (float(q[0]), float(q[1]))
        d, c = _nearest_cell(gr, p)
        if c is None or d * gr["a"] > max_m:
            return (float(q[0]), float(q[1]))
        return to_m(lv, c)

    def _symbol_ends(c):
        """Ends of the stair / escalator symbol nearest to a connector, for models
        that give only one point per level: principal axis of the stair-symbol
        mask on the upper level.  Returns ([top, bottom] in metres, width) or
        (None, None)."""
        lv = c["upper"]
        S = stairs_masks.get(lv)
        up = np.array(c["upper_pos"], float)
        if S is not None and S.sum() > 0:
            n, cc, stats, _ = cv2.connectedComponentsWithStats(S, connectivity=8)
            best, bd = None, 1e18
            for i in range(1, n):
                x, y, bw, bh, area = stats[i]
                if area < 40:
                    continue
                dx = max(x - up[0], 0, up[0] - (x + bw))
                dy = max(y - up[1], 0, up[1] - (y + bh))
                if dx > 80 or dy > 80:
                    continue
                ys, xs = np.where(cc[y:y + bh, x:x + bw] == i)
                d = float(np.min((xs + x - up[0]) ** 2 + (ys + y - up[1]) ** 2))
                if d < bd:
                    bd, best = d, (xs + x, ys + y)
            if best is not None:
                xs, ys = best[0].astype(float), best[1].astype(float)
                mx, my = xs.mean(), ys.mean()
                cov = np.cov(np.vstack([xs - mx, ys - my]))
                w_, v_ = np.linalg.eigh(cov)
                a_ = v_[:, int(np.argmax(w_))]            # major axis
                b_ = v_[:, int(np.argmin(w_))]
                pa, pb = (xs - mx) * a_[0] + (ys - my) * a_[1], (xs - mx) * b_[0] + (ys - my) * b_[1]
                e0 = np.array([mx, my]) + a_ * pa.min()
                e1 = np.array([mx, my]) + a_ * pa.max()
                tp, bp = to_m(lv, e0), to_m(lv, e1)
                width = float(np.clip((pb.max() - pb.min()) * grids[lv]["a"], 1.0, 2.4))
                # a merged blob can be far longer or shorter than a real flight:
                # keep the run between 1.25 and 2.0 times the height (39..27 deg)
                dz_ = abs(z[c["upper"]] - z[c["lower"]])
                run = float(np.hypot(bp[0] - tp[0], bp[1] - tp[1]))
                if run > 0:
                    mx_, my_ = (tp[0] + bp[0]) / 2, (tp[1] + bp[1]) / 2
                    tp = (mx_ + (tp[0] - mx_) * k_, my_ + (tp[1] - my_) * k_)
                    bp = (mx_ + (bp[0] - mx_) * k_, my_ + (bp[1] - my_) * k_)
                return [[round(tp[0], 2), round(tp[1], 2)], [round(bp[0], 2), round(bp[1], 2)]], width
        # nothing recognisable: run toward the middle of the floor below
        w_ = walk[c["lower"]]
        ys, xs = np.where(w_ > 0)
        if len(xs) == 0:
            return None, None
        cen = np.array(to_m(c["lower"], (xs.mean(), ys.mean())))
        lo = np.array([nodes[il]["x"], nodes[il]["y"]])
        d = cen - lo
        n_ = float(np.hypot(d[0], d[1]))
        d = d / n_ if n_ > 1 else np.array([1.0, 0.0])
        run = max(1.2 * abs(z[c["upper"]] - z[c["lower"]]), 2.0)
        un = np.array([nodes[iu]["x"], nodes[iu]["y"]])
        tp, bp = un - d * run / 2, un + d * run / 2
        return [[round(float(tp[0]), 2), round(float(tp[1]), 2)], [round(float(bp[0]), 2), round(float(bp[1]), 2)]], 1.6

    for c in m.get("connectors", []):
        iu = add_node("conn", c["id"] + ":u", c["upper"], c["upper_pos"])
        il = add_node("conn", c["id"] + ":l", c["lower"], c["lower_pos"])
        if iu is None or il is None:
            warn.append(f"connector {c['id']} dropped")
            continue
        dz = abs(z[c["upper"]] - z[c["lower"]])
        if c["type"] == "elevator":
            t_up = t_dn = 35 + 1.5 * dz
        elif c["type"] == "escalator":
            t_up = t_dn = 14 + 1.5 * dz
        else:
            t_up, t_dn = 10 + 2.6 * dz, 10 + 2.0 * dz
        ends, top, width = None, False, None
        if c["type"] != "elevator":
            ue, le = c.get("upper_ends"), c.get("lower_ends")
            if ue and len(ue) == 2:
                if le and len(le) == 2:
                    bot_px, bot_lv = np.array(le[1], float), c["lower"]
                else:
                    bot_px, bot_lv = np.array(ue[1], float), c["upper"]
                tp, bp = snap_m(c["upper"], to_m(c["upper"], np.array(ue[0], float))), snap_m(bot_lv, to_m(bot_lv, bot_px))
                run = float(np.hypot(bp[0] - tp[0], bp[1] - tp[1]))
                if run >= 0.3:
                    # keep the angle plausible: run between 1.25 and 2.2 x the height
                    # (39..24 deg).  The symbol is schematic; a drawn flight much
                    # shorter than the rise would look like a ladder.
                    k_ = float(np.clip(run, 1.25 * dz, 2.2 * dz)) / run
                    mx_, my_ = (tp[0] + bp[0]) / 2, (tp[1] + bp[1]) / 2
                    tp = (mx_ + (tp[0] - mx_) * k_, my_ + (tp[1] - my_) * k_)
                    bp = (mx_ + (bp[0] - mx_) * k_, my_ + (bp[1] - my_) * k_)
                    ends = [[round(tp[0], 2), round(tp[1], 2)], [round(bp[0], 2), round(bp[1], 2)]]
                    top = bool(c.get("top", False))
                    width = 1.2 if c["type"] == "escalator" else 1.8
                else:
                    ends, width = _symbol_ends(c)       # the two ends do not agree: use the symbol
            else:
                ends, width = _symbol_ends(c)
        conns.append({"id": c["id"], "type": c["type"], "upper": c["upper"], "lower": c["lower"],
                      "u": iu, "l": il, "t_up": round(t_up, 1), "t_dn": round(t_dn, 1),
                      "ux": nodes[iu]["x"], "uy": nodes[iu]["y"], "lx": nodes[il]["x"], "ly": nodes[il]["y"],
                      "ends": ends, "top": top, "dir": c.get("dir") or None, "w": width})

    gates = []
    for k, g in enumerate(m.get("gates", [])):
        gid = g.get("id") or f"G{k + 1}"
        i = add_node("gate", gid, g["level"], g["pos"])
        if i is None:
            continue
        item = {"id": gid, "level": g["level"], "node": i, "x": nodes[i]["x"], "y": nodes[i]["y"]}
        if g.get("out_pos"):                       # a point just outside the gates, in the unpaid area
            j = add_node("gate_out", gid, g["level"], g["out_pos"], max_snap=6.0)
            if j is not None:
                item["out_node"] = j
                item["out_x"], item["out_y"] = nodes[j]["x"], nodes[j]["y"]
        gates.append(item)

    security = []
    for k, sc in enumerate(m.get("security", [])):
        sid = sc.get("id") or f"S{k + 1}"
        i = add_node("security", sid, sc["level"], sc["pos"])
        if i is not None:
            security.append({"id": sid, "level": sc["level"], "node": i, "x": nodes[i]["x"], "y": nodes[i]["y"],
                             "gate": sc.get("gate"), "inferred": False})
    links = []
    for l in ([] if drop_links else m.get("links", [])):
        i = add_node("link", l["id"], l["level"], l["pos"], to=l.get("to", ""), est_s=float(l.get("est_s", 90)))
        if i is not None:
            links.append({"id": l["id"], "key": l.get("key") or l["id"], "to": l.get("to", ""), "level": l["level"], "node": i,
                          "est_s": float(l.get("est_s", 90)), "x": nodes[i]["x"], "y": nodes[i]["y"]})

    # ---- portals: places where a passenger can change from this drawing to
    #      another drawing of the same station (the mouth of a stairs group in
    #      the concourse).  Positions are given in this part's metres.
    if portals:
        for pt in portals:
            lv = pt["level"]
            q = np.array([pt["x"] + cx, pt["y"] + cy]) / s_ref
            a_, R, t = T[lv]
            pp = R.T @ (q - t) / a_
            i = add_node("link", pt["id"], lv, pp, max_snap=3.0, to=pt.get("to", ""), est_s=float(pt.get("est_s", 0.0)))
            if i is not None:
                links.append({"id": pt["id"], "key": pt["key"], "to": pt.get("to", ""), "level": lv, "node": i,
                              "est_s": float(pt.get("est_s", 0.0)), "x": nodes[i]["x"], "y": nodes[i]["y"]})
            else:
                warn.append(f"portal {pt['id']}: not on the concourse floor of {lv}")

    pois = []
    for p in m.get("pois", []):
        x, y = to_m(p["level"], p["pos"])
        pois.append({"type": p.get("type", "poi"), "level": p["level"], "x": round(x, 2), "y": round(y, 2)})

    # ---- doors
    out_tracks = []
    for tr in tracks:
        lv = tr["level"]
        gr = grids[lv]
        a = gr["a"]
        fm = tr["fm"]
        n_cars, n_doors = fm["cars"], fm["doors"]
        u = tr["axis"]
        nrm = np.array([-u[1], u[0]])            # right-hand side of a->b
        # which side is the platform?  side = +1: right of travel, -1: left of travel
        # march outward from the track centre: the platform edge is the first
        # walkable floor within 4 m.  (Sampling at one fixed distance is wrong on
        # squeezed drawings: it lands on the far platform of a narrow layout.)
        edge = [None, None]
        lab = gr["lab"]
        votes = [{}, {}]

        def lab_at(pt, sgn, d):
            q = pt + nrm * sgn * (d / a)
            gx, gy = int(q[0] / gr["cs"]), int(q[1] / gr["cs"])
            if 0 <= gy < lab.shape[0] and 0 <= gx < lab.shape[1]:
                return int(lab[gy, gx])
            return 0

        def floor_at(pt, sgn, d):
            q = pt + nrm * sgn * (d / a)
            xi, yi = int(round(q[0])), int(round(q[1]))
            return 0 <= yi < H and 0 <= xi < W and bool(walk[lv][yi, xi])

        for f in np.linspace(0.2, 0.8, 7):
            p = tr["centre"] + u * (f - 0.5) * tr["len_px"]
            for si, sgn in enumerate((1, -1)):
                for d in np.arange(0.5, 4.01, 0.5):
                    # a platform is floor at least 1.5 m deep; a thin gap between
                    # two track strips is not
                    if all(floor_at(p, sgn, d + k) for k in (0.0, 0.5, 1.0, 1.5)):
                        if edge[si] is None or d < edge[si]:
                            edge[si] = float(d)
                        l_ = lab_at(p, sgn, d + 1.0)
                        if l_:
                            votes[si][l_] = votes[si].get(l_, 0) + 1
                        break
        plat = [max(v, key=v.get) if v else None for v in votes]

        def on_platform(p_, sgn):
            """A door must stand on the floor of its own platform: when the
            nominal point lands on a sliver beside the edge (or the edge is not
            parallel to the track), step inward until it is on that floor."""
            want = plat[0 if sgn == 1 else 1]
            if not want:
                return p_
            for extra in np.arange(0.0, 3.01, 0.25):
                q = p_ + nrm * sgn * (extra / a)
                gx, gy = int(q[0] / gr["cs"]), int(q[1] / gr["cs"])
                if 0 <= gy < lab.shape[0] and 0 <= gx < lab.shape[1] and int(lab[gy, gx]) == want:
                    return q
            return p_

        both_sides = (edge[0] is not None and edge[1] is not None
                      and max(edge) <= 1.6 * min(edge) + 0.5)
        if edge[0] is None and edge[1] is None:
            warn.append(f"track {tr['id']}: no platform floor found beside it")
            side = 1
            d_off = DOOR_OFFSET_M
        else:
            if edge[1] is None or (edge[0] is not None and edge[0] <= edge[1]):
                side = 1
            else:
                side = -1
            e = edge[0] if side == 1 else edge[1]
            d_off = float(np.clip(e - 0.5, 0.9, 2.2))
            if both_sides:
                warn.append(f"track {tr['id']}: platforms on both sides ({edge}); doors are placed on both")
        tr["_side"] = side
        tr["_edge"] = edge
        if os.environ.get("METRONAV_DEBUG"):
            print(f"   [dbg] track {tr['id']}: centre {tr['centre'].round(1).tolist()} axis {tr['axis'].round(3).tolist()} "
                  f"edge {edge} side {side} d_off {d_off:.2f} a {a:.4f}")
        # ---- layout check (right-hand running): a shared island platform is on
        #      the LEFT of the direction of travel, a side platform on the RIGHT
        others = [o for o in tracks if o is not tr and o["level"] == lv]
        if others and not both_sides:
            island = any(float(np.dot(nrm * side, o["centre"] - tr["centre"])) > 0 for o in others)
            if island and side != -1:
                warn.append(f"track {tr['id']}: island platform should be on the LEFT of a->b; check direction")
            if not island and side != 1:
                warn.append(f"track {tr['id']}: side platform should be on the RIGHT of a->b; check direction")
        end = (fm["pitch"] - (n_doors - 1) * fm["door_pitch"]) / 2.0
        doors = []
        first = len(nodes)
        for c in range(n_cars):               # c = car index from the tail
            for j in range(n_doors):
                xm = c * fm["pitch"] + end + j * fm["door_pitch"] - tr["train_len"] / 2.0
                # the train always spans its own strip (tracks of different lines
                # on one level may be drawn at different scales)
                base = tr["centre"] + u * (xm / tr["scale"])
                # the platform edge is not always parallel to the track: find it
                # at this door and stand 0.5 m inside it
                d_loc = d_off
                for d in np.arange(0.5, 4.01, 0.25):
                    if all(floor_at(base, side, d + k_) for k_ in (0.0, 0.5, 1.0, 1.5)):
                        d_loc = float(np.clip(d + 0.5, 0.9, 3.0))
                        break
                p = on_platform(base + nrm * side * (d_loc / a), side)
                k = c * n_doors + j + 1         # door number counted from the tail
                i = add_node("door", f"{sid}:{tr['id']}:{k}", lv, p, max_snap=6.0, track=f"{sid}:{tr['id']}", door=k,
                             car_tail=c + 1, car_head=n_cars - c, door_in_car=j + 1)
                i2 = None
                if both_sides:
                    d_loc2 = d_off
                    for d in np.arange(0.5, 4.01, 0.25):
                        if all(floor_at(base, -side, d + k_) for k_ in (0.0, 0.5, 1.0, 1.5)):
                            d_loc2 = float(np.clip(d + 0.5, 0.9, 3.0))
                            break
                    p2 = on_platform(base - nrm * side * (d_loc2 / a), -side)
                    i2 = add_node("door", f"{sid}:{tr['id']}:{k}:b", lv, p2, max_snap=6.0,
                                  track=f"{sid}:{tr['id']}", door=k, car_tail=c + 1, car_head=n_cars - c, door_in_car=j + 1)
                if i is None and i2 is not None:
                    i, i2 = i2, None
                if i is None:
                    warn.append(f"track {tr['id']}: door {k} has no platform within 6 m (train longer than the platform?)")
                doors.append({"k": k, "car_head": n_cars - c, "car_tail": c + 1, "door_in_car": j + 1,
                              "node": i, "node2": i2, "along_m": round(xm + tr["train_len"] / 2.0, 2)})
        ca, cb = to_m(lv, tr["centre"] - u * tr["len_px"] / 2), to_m(lv, tr["centre"] + u * tr["len_px"] / 2)
        tsid = next((s for s in shared if line_of[s] == tr["line"]), sid)
        out_tracks.append({
            "id": f"{sid}:{tr['id']}", "tid": tr["id"], "sid": tsid, "line": tr["line"], "dir": tr["dir"], "level": lv,
            "ax": round(ca[0], 2), "ay": round(ca[1], 2), "bx": round(cb[0], 2), "by": round(cb[1], 2),
            "length_m": round(tr["train_len"], 1), "strip_m": round(tr["len_px"] * tr["scale"], 1),
            "cars": n_cars, "doors_per_car": n_doors, "side": side, "platform_on_left": side == -1,
            "first_door_node": first, "doors": doors})

    # ---- walking times between nodes (same level, grid shortest paths)
    n = len(nodes)
    walk_t = np.full((n, n), INF, np.uint16)
    by_level = {}
    for i, nd in enumerate(nodes):
        by_level.setdefault(nd["level"], []).append(i)
    for lv, idxs in by_level.items():
        gr = grids[lv]
        g = gr["g"]
        gh, gw = g.shape
        cid = -np.ones((gh, gw), np.int64)
        ys, xs = np.where(g > 0)
        cid[ys, xs] = np.arange(len(xs))
        slowc = gr["slow"][ys, xs] > 0
        rows, cols, vals = [], [], []
        cs = gr["cs"] * gr["a"]
        for dy, dx, d in ((0, 1, 1.0), (1, 0, 1.0), (1, 1, 2 ** 0.5), (1, -1, 2 ** 0.5)):
            y0, x0 = max(0, -dy), max(0, -dx)
            y1, x1 = min(gh, gh - dy), min(gw, gw - dx)
            a_ = cid[y0:y1, x0:x1]
            b_ = cid[y0 + dy:y1 + dy, x0 + dx:x1 + dx]
            ok = (a_ >= 0) & (b_ >= 0)
            if d > 1.0:   # no corner cutting
                ok &= (cid[y0:y1, x0 + dx:x1 + dx] >= 0) & (cid[y0 + dy:y1 + dy, x0:x1] >= 0)
            sa = slowc[np.clip(a_, 0, len(slowc) - 1)]
            sb = slowc[np.clip(b_, 0, len(slowc) - 1)]
            mult = np.where(sa | sb, SLOW_FACTOR, 1.0)
            rows.append(a_[ok])
            cols.append(b_[ok])
            vals.append(d * cs * mult[ok])
        rows, cols, vals = np.concatenate(rows), np.concatenate(cols), np.concatenate(vals)
        G = coo_matrix((vals, (rows, cols)), shape=(len(xs), len(xs))).tocsr()
        cell_of = {}
        for i in idxs:
            px, py = nodes[i]["px"]
            gx, gy = int(px / gr["cs"]), int(py / gr["cs"])
            cell_of[i] = int(cid[gy, gx])
        D = dijkstra(G, directed=False, indices=[cell_of[i] for i in idxs])
        for a_i, i in enumerate(idxs):
            for b_i, j in enumerate(idxs):
                d = D[a_i, cell_of[j]]
                if np.isfinite(d):
                    walk_t[i, j] = int(min(INF - 1, round(d / WALK_SPEED)))
    for i in range(n):
        walk_t[i, i] = 0

    # ---- anchors: official lift descriptions mention platform door numbers
    anchors = []
    try:
        lifts_all = []
        for s_ in shared:
            p_ = os.path.join(ROOT, "data", "raw", f"stationInfo_{s_}.json")
            if not os.path.exists(p_):
                continue
            info = json.load(open(p_, encoding="utf-8"))[0]
            lv_ = json.loads(info.get("elevator") or "{}")
            for blk in lv_.get("line", []):
                for e in blk.get("elevator", []):
                    lifts_all.append((s_, blk.get("lineno"), e))
        for s_, lineno, e in lifts_all:
                mt = re.search(r"往(.+?)方向\s*(\d+)\s*号门", e.get("description", ""))
                if not mt or "站台" not in e.get("description", ""):
                    continue
                dname, dno = mt.group(1).strip(), int(mt.group(2))
                cand = [t for t in out_tracks if t["line"] == lineno and dname in t["dir"]]
                for t in cand:
                    # nearest lift lower end on this level
                    best = None
                    for c in conns:
                        if c["type"] != "elevator" or c["lower"] != t["level"]:
                            continue
                        if best is None or (c["lx"] - t["ax"]) ** 2 + (c["ly"] - t["ay"]) ** 2 < best[0]:
                            best = ((c["lx"] - t["ax"]) ** 2 + (c["ly"] - t["ay"]) ** 2, c)
                    if best is None:
                        continue
                    c = best[1]
                    ax, ay = t["ax"], t["ay"]
                    ux, uy = (t["bx"] - ax), (t["by"] - ay)
                    L = (ux * ux + uy * uy) ** 0.5
                    along = ((c["lx"] - ax) * ux + (c["ly"] - ay) * uy) / L * tr["scale"] / a   # m from the tail end of strip
                    k = dno
                    if 1 <= k <= len(t["doors"]):
                        half = (t["strip_m"] - t["length_m"]) / 2.0
                        pos_tail = t["doors"][k - 1]["along_m"] + half      # door 1 at the tail
                        pos_head = t["strip_m"] - pos_tail                  # door 1 at the head
                        anchors.append({"track": t["id"], "door": k, "text": e.get("description", ""), "sid": s_,
                                        "lift": c["id"], "lift_m": round(along, 1),
                                        "diff_if_door1_at_tail": round(along - pos_tail, 1),
                                        "diff_if_door1_at_head": round(along - pos_head, 1)})
                        if min(abs(along - pos_tail), abs(along - pos_head)) > 7:
                            warn.append(f"anchor: lift {c['id']} at {along:.1f} m, door {k} of {t['id']} "
                                        f"expected at {pos_tail:.1f} m (door 1 at tail) or {pos_head:.1f} m "
                                        f"(door 1 at head): check door numbering / pairing / lift position")
    except Exception as ex:  # noqa
        warn.append(f"anchor check failed: {ex!r}")

    # ---- floors for display (outline polygons in metres)
    floors = []
    for lv in lv_ids:
        w = walk[lv]
        cs, hier = cv2.findContours(w, cv2.RETR_CCOMP, cv2.CHAIN_APPROX_SIMPLE)
        polys = []
        for i, cnt in enumerate(cs):
            if hier[0][i][3] != -1 or cv2.contourArea(cnt) < 200:
                continue
            outer = [to_m(lv, q) for q in cv2.approxPolyDP(cnt, 1.6, True).reshape(-1, 2)]
            holes = []
            for j, c2 in enumerate(cs):
                if hier[0][j][3] == i and cv2.contourArea(c2) > 400:
                    holes.append([to_m(lv, q) for q in cv2.approxPolyDP(c2, 1.6, True).reshape(-1, 2)])
            polys.append({"outer": [[round(x, 2), round(y, 2)] for x, y in outer],
                          "holes": [[[round(x, 2), round(y, 2)] for x, y in h] for h in holes]})
        floors.append({"level": lv, "polys": polys})

    # ---- solid blocks: what the model marks as non-walkable on this level
    #      (rooms, shafts, plant rooms) and small holes enclosed by the floor
    #      (columns, equipment).  Drawn as walls / pillars in the 3-D view.
    blocks = []
    bgmask = mk["bg"]
    for lv in lv_ids:
        above = sorted(v for v in z.values() if v > z[lv])
        h = float(np.clip((above[0] - z[lv]) - 0.35, 2.2, 5.0)) if above else 3.0
        hh, ww = walk[lv].shape
        ob = np.zeros_like(walk[lv])
        ids = [r["id"] for r in m.get("regions", []) if r.get("kind") == "nonwalk" and r.get("level") == lv]
        if ids:
            ob |= np.isin(mk["lab"], ids).astype(np.uint8)      # (the name `lab` is reused for grid labels above)
        # small holes enclosed by the floor that are not page background (columns, equipment)
        free = ((walk[lv] == 0) & (~bgmask)).astype(np.uint8)
        n, cc, stats, _ = cv2.connectedComponentsWithStats(free, connectivity=4)
        for i in range(1, n):
            x, y, bw, bh, a = stats[i]
            if a < 30 or a > 1500 or x == 0 or y == 0 or x + bw >= ww or y + bh >= hh:
                continue
            comp = (cc[y:y + bh, x:x + bw] == i).astype(np.uint8)
            ring = cv2.dilate(comp, np.ones((5, 5), np.uint8)) - comp
            yy, xx = np.where(ring > 0)
            if len(yy) == 0 or float(walk[lv][yy + y, xx + x].mean()) < 0.9:
                continue
            ob[y:y + bh, x:x + bw] |= comp
        ob = cv2.morphologyEx(ob, cv2.MORPH_CLOSE, np.ones((3, 3), np.uint8))
        n, cc, stats, _ = cv2.connectedComponentsWithStats(ob, connectivity=8)
        near = cv2.dilate(walk[lv], np.ones((5, 5), np.uint8))
        for i in range(1, n):
            x, y, bw, bh, a = stats[i]
            # only what bounds the walkable floor: not the page margin or a mass
            # of building outside the station
            if a < 30 or x == 0 or y == 0 or x + bw >= ww or y + bh >= hh:
                continue
            if a * grids[lv]["a"] ** 2 > 500:          # larger than any room: a mass of building or track bed, not a wall
                continue
            if not near[y:y + bh, x:x + bw][cc[y:y + bh, x:x + bw] == i].any():
                continue
            comp = (cc[y:y + bh, x:x + bw] == i).astype(np.uint8)
            cs_, _ = cv2.findContours(comp, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
            for cnt in cs_:
                if cv2.contourArea(cnt) < 25:
                    continue
                poly = [to_m(lv, q + np.array([x, y])) for q in cv2.approxPolyDP(cnt, 1.5, True).reshape(-1, 2)]
                blocks.append({"level": lv, "kind": "column" if a < 1200 else "room", "h": round(h, 2),
                               "outer": [[round(px, 2), round(py, 2)] for px, py in poly]})

    # ---- nav grid for the app (station frame, CELL_M cells, bit-packed)
    xs_all, ys_all = [], []
    for lv in lv_ids:
        ys, xs = np.where(walk[lv] > 0)
        for x, y in zip(xs[::40], ys[::40]):
            mx, my = to_m(lv, (x, y))
            xs_all.append(mx)
            ys_all.append(my)
    x0, x1 = min(xs_all) - 2, max(xs_all) + 2
    y0, y1 = min(ys_all) - 2, max(ys_all) + 2
    gw, gh = int(np.ceil((x1 - x0) / CELL_M)), int(np.ceil((y1 - y0) / CELL_M))
    app_grid = []
    for lv in lv_ids:
        a_, R, t = T[lv]
        gy, gx = np.mgrid[0:gh, 0:gw]
        mx = x0 + (gx + 0.5) * CELL_M + cx
        my = y0 + (gy + 0.5) * CELL_M + cy
        # inverse of to_m:  q = a*(R p) + t  ->  p = R^T (q - t)/a   (q in ref px)
        qx = mx / s_ref
        qy = my / s_ref
        px = (R[0, 0] * (qx - t[0]) + R[1, 0] * (qy - t[1])) / a_
        py = (R[0, 1] * (qx - t[0]) + R[1, 1] * (qy - t[1])) / a_
        xi = np.clip(px.astype(int), 0, W - 1)
        yi = np.clip(py.astype(int), 0, H - 1)
        inside = (px >= 0) & (px < W) & (py >= 0) & (py < H)
        g = (walk[lv][yi, xi] & inside).astype(np.uint8)
        s_ = (slow[lv][yi, xi] & inside).astype(np.uint8)
        bits = np.packbits(g, axis=1)
        sbits = np.packbits(s_, axis=1)
        app_grid.append({"level": lv, "bits": base64.b64encode(bits.tobytes()).decode(),
                         "slow": base64.b64encode(sbits.tobytes()).decode()})

    pkg = {
        "sid": sid, "sids": shared, "name": m.get("name", sid), "style": m.get("style"),
        "scale_m_per_px": round(s_ref, 4), "ref_level": ref,
        "levels": [{"id": l["id"], "label": l.get("label", l["id"]), "kind": l.get("kind", ""),
                    "z": z[l["id"]]} for l in levels],
        "grid": {"cell": CELL_M, "x0": round(x0, 2), "y0": round(y0, 2), "w": gw, "h": gh, "levels": app_grid},
        "floors": floors, "blocks": blocks,
        "exits": exits, "connectors": conns, "gates": gates, "security": security, "pois": pois, "links": links,
        "tracks": out_tracks, "anchors": anchors,
        "nodes": [{"t": nd["t"], "ref": nd["ref"], "level": nd["level"], "x": nd["x"], "y": nd["y"]} for nd in nodes],
        "walk": base64.b64encode(walk_t.tobytes()).decode(),
        "warnings": warn,
    }
    return pkg, warn


def main():
    os.makedirs(OUT, exist_ok=True)
    if "--all" in sys.argv:
        sids = sorted(f[:-5] for f in os.listdir(MODELS) if f.endswith(".json"))
    else:
        sids = sys.argv[1:]
    by_name = {}
    for sid in sids:
        m = load_model(sid)
        by_name.setdefault(m.get("name", sid), []).append(sid)
    for name, first_sids in by_name.items():
        parts, warn_all = [], []
        # every drawing of this station that has a model (not only the ones asked for)
        for sid in sorted(set(first_sids) | {s for s in station_sids(name)
                                            if os.path.exists(os.path.join(MODELS, s + ".json"))}):
            try:
                pkg, warn = compile_part(sid)
            except Exception as ex:  # noqa
                print(sid, name, "FAILED:", repr(ex))
                continue
            if pkg is None:
                print(sid, name, "FAILED:", warn)
                continue
            warn = warn + [f"iso: {w}" for w in load_model(sid).get("_warnings", [])]
            parts.append(pkg)
            warn_all += [f"{sid}: {w}" for w in warn]
            print(sid, name, "nodes", len(pkg["nodes"]), "exits", len(pkg["exits"]),
                  "conns", len(pkg["connectors"]), "tracks", len(pkg["tracks"]),
                  "anchors", len(pkg["anchors"]), "warnings", len(warn))
            for w in warn:
                print("   !", w)
        if not parts:
            continue
        # ---- put the parts into one frame: similarity transform from the exits
        #      that exist in both parts (the parts share a concourse)
        align = {}
        if len(parts) > 1:
            base = parts[0]
            be = {str(e["id"]): (e["x"], e["y"]) for e in base["exits"]}
            for pkg in parts[1:]:
                pairs = [(be[str(e["id"])], (e["x"], e["y"])) for e in pkg["exits"] if str(e["id"]) in be]
                if len(pairs) < 2:
                    print(f"   ! {pkg['sid']}: only {len(pairs)} common exit(s) with {base['sid']}, cannot align")
                    continue
                P = np.array([q for _, q in pairs], float)      # in this part
                Q = np.array([q for q, _ in pairs], float)      # in the base part
                pm, qm = P.mean(axis=0), Q.mean(axis=0)
                H = (P - pm).T @ (Q - qm)
                U, _, Vt = np.linalg.svd(H)
                d = float(np.sign(np.linalg.det(Vt.T @ U.T))) or 1.0
                R = Vt.T @ np.diag([1.0, d]) @ U.T
                var = float(((P - pm) ** 2).sum())
                a = float(np.sqrt(((Q - qm) ** 2).sum() / var)) if var > 1e-6 else 1.0
                t = qm - a * R @ pm
                rms = float(np.sqrt((((a * (P @ R.T) + t) - Q) ** 2).sum(axis=1).mean()))
                align[pkg["sid"]] = {"a": round(a, 5), "c": round(float(R[0, 0]), 6), "s": round(float(R[1, 0]), 6),
                                     "tx": round(float(t[0]), 3), "ty": round(float(t[1]), 3),
                                     "n": len(pairs), "rms": round(rms, 2)}
                print(f"   align {pkg['sid']} -> {base['sid']}: {len(pairs)} exits, scale {a:.3f}, "
                      f"rot {np.degrees(np.arctan2(R[1, 0], R[0, 0])):.1f} deg, rms {rms:.1f} m")
        if len(parts) > 1:
            # Every stairs group that lands in the concourse is a place where a
            # passenger can change from one drawing to the other, not only the
            # one passage modelled by hand.  Recompile each part with a link at
            # its own stairs mouths and a portal where the other parts' stairs
            # mouths fall in its frame.
            def to_base(i, x, y):
                t = align.get(parts[i]["sid"])
                if not t:
                    return x, y
                return t["a"] * (t["c"] * x - t["s"] * y) + t["tx"], t["a"] * (t["s"] * x + t["c"] * y) + t["ty"]

            def from_base(i, X, Y):
                t = align.get(parts[i]["sid"])
                if not t:
                    return X, Y
                a_ = 1.0 / t["a"]
                dx, dy = X - t["tx"], Y - t["ty"]
                return a_ * (t["c"] * dx + t["s"] * dy), a_ * (-t["s"] * dx + t["c"] * dy)

            def hall_of(pkg):
                return next((l["id"] for l in pkg["levels"] if l.get("kind") == "hall"), None)

            def hall_groups(pkg):
                hall = hall_of(pkg)
                gs = []
                if hall is None:
                    return gs
                groups = {}
                for c in pkg["connectors"]:
                    if c["upper"] != hall:
                        continue
                    gid = re.sub(r"[a-z]$", "", c["id"]) or c["id"]      # C1a, C1b, C1c -> C1
                    g = groups.setdefault(gid, {"id": gid, "x": 0.0, "y": 0.0, "n": 0})
                    g["n"] += 1
                    g["x"] += (c["ux"] - g["x"]) / g["n"]
                    g["y"] += (c["uy"] - g["y"]) / g["n"]
                return list(groups.values())

            sids = [q["sid"] for q in parts]
            new_parts = []
            for i, pkg in enumerate(parts):
                hall = hall_of(pkg)
                pts = []
                if hall is not None:
                    for j, other in enumerate(parts):
                        if i == j or (j > 0 and sids[j] not in align):
                            continue
                        for g in hall_groups(pkg):
                            pts.append({"id": f"L:{sids[i]}:{g['id']}", "key": f"{sids[i]}:{g['id']}", "level": hall,
                                        "x": g["x"], "y": g["y"], "to": sids[j], "est_s": 0.0})
                        for g in hall_groups(other):
                            X, Y = to_base(j, g["x"], g["y"])
                            x, y = from_base(i, X, Y)
                            pts.append({"id": f"L:{sids[j]}:{g['id']}", "key": f"{sids[j]}:{g['id']}", "level": hall,
                                        "x": x, "y": y, "to": sids[j], "est_s": 0.0})
                try:
                    pkg2, warn2 = compile_part(sids[i], portals=pts, drop_links=True)
                except Exception as ex:  # noqa
                    print(sids[i], name, "portal recompile FAILED:", repr(ex))
                    pkg2 = None
                if pkg2 is None:
                    new_parts.append(pkg)
                else:
                    new_parts.append(pkg2)
                    for w in warn2:
                        if w.startswith("portal "):
                            print(f"   ! {sids[i]}: {w}")
                    print(f"   portals {sids[i]}: {len(pkg2['links'])} links")
            parts = new_parts
        p = os.path.join(OUT, name + ".json")
        json.dump({"name": name, "parts": parts, "align": align}, open(p, "w", encoding="utf-8"),
                  ensure_ascii=False, separators=(",", ":"))
        print("->", p, os.path.getsize(p) // 1024, "KB", f"({len(parts)} part(s))")


if __name__ == "__main__":
    main()
