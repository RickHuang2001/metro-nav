#!/usr/bin/env python3
"""Summarise compiled station packages for the coarse router.

Output: app/data/station_index.json
  { "<station name>": {
      "parts": [{"sid": "0126", "tracks": [{"id","line","dir","n"}], "exits": [{"id","label","desc"}]}],
      "xfer": {"T1>T2": [seconds, door1, door2], ...},        (same part only)
      "exitwalk": {"<exit id>": {"T1": [seconds, door], ...}}  (same part only)
  } }
"""
import base64
import json
import os

import numpy as np

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PKG = os.path.join(ROOT, "app", "data", "stations")
OUT = os.path.join(ROOT, "app", "data", "station_index.json")
INF = 1e9


def closure(part):
    n = len(part["nodes"])
    W = np.frombuffer(base64.b64decode(part["walk"]), np.uint16).reshape(n, n).astype(np.float64)
    W[W >= 65535] = INF
    for c in part["connectors"]:
        u, l = c["u"], c["l"]
        W[u, l] = min(W[u, l], c["t_dn"])
        W[l, u] = min(W[l, u], c["t_up"])
    for k in range(n):
        W = np.minimum(W, W[:, k:k + 1] + W[k:k + 1, :])
    return W


def cross(A, na, B, nb, linksA, linksB):
    """Walking time between node na of part A and node nb of part B through the
    transfer passages (link nodes). Returns INF when either part has no link."""
    if not linksA or not linksB:
        return INF
    if na < 0 or nb < 0:
        return INF
    best = INF
    for la in linksA:
        va = A[na, la["node"]]
        if va >= INF:
            continue
        for lb in linksB:
            vb = B[lb["node"], nb]
            if vb >= INF:
                continue
            v = va + la["est_s"] + lb["est_s"] + vb
            if v < best:
                best = v
    return best


def main():
    index = {}
    for f in sorted(os.listdir(PKG)):
        st = json.load(open(os.path.join(PKG, f), encoding="utf-8"))
        entry = {"parts": [], "xfer": {}, "exitwalk": {}, "links": []}
        W, links, door_nodes = {}, {}, {}
        for part in st["parts"]:
            W[part["sid"]] = closure(part)
            links[part["sid"]] = part.get("links", [])
            tracks = []
            for t in part["tracks"]:
                # index = train door number - 1; doors without a platform get node -1
                dn = [d["node"] if d.get("node") is not None else -1 for d in t["doors"]]
                door_nodes[t["id"]] = dn
                door_nodes[t["id"] + "#2"] = [d.get("node2") if d.get("node2") is not None else -1 for d in t["doors"]]
                tracks.append({"id": t["id"], "line": t["line"], "dir": t["dir"], "n": len(dn), "sid": t.get("sid", part["sid"])})
            entry["parts"].append({"sid": part["sid"], "tracks": tracks,
                                   "exits": [{"id": e["id"], "label": e["label"], "desc": e.get("desc", ""),
                                              "x": e["x"], "y": e["y"]} for e in part["exits"]]})
            for l in part.get("links", []):
                entry["links"].append({"part": part["sid"], "id": l["id"], "to": l.get("to", ""), "est_s": l["est_s"]})
        all_tracks = [t for p in entry["parts"] for t in p["tracks"]]
        part_of_track = {t["id"]: p["sid"] for p in entry["parts"] for t in p["tracks"]}
        for part in st["parts"]:
            A = W[part["sid"]]
            for e in part["exits"]:
                row = {}
                for t in all_tracks:
                    dn = door_nodes[t["id"]]
                    if not dn:
                        continue
                    B = W[part_of_track[t["id"]]]
                    if part_of_track[t["id"]] == part["sid"]:
                        v = np.where(np.array(dn) < 0, INF, A[e["node"], np.maximum(dn, 0)])
                        d2 = door_nodes[t["id"] + "#2"]
                        if any(x >= 0 for x in d2):
                            v = np.minimum(v, np.where(np.array(d2) < 0, INF, A[e["node"], np.maximum(d2, 0)]))
                    else:
                        v = np.array([cross(A, e["node"], B, n, links[part["sid"]], links[part_of_track[t["id"]]]) for n in dn])
                    j = int(np.argmin(v))
                    if v[j] < INF:
                        row[t["id"]] = [int(round(v[j])), j]
                entry["exitwalk"].setdefault(e["id"], {}).update(row)
        for t1 in all_tracks:
            for t2 in all_tracks:
                if t1["id"] == t2["id"] or not door_nodes[t1["id"]] or not door_nodes[t2["id"]]:
                    continue
                pa, pb = part_of_track[t1["id"]], part_of_track[t2["id"]]
                A, B = W[pa], W[pb]
                d1, d2 = door_nodes[t1["id"]], door_nodes[t2["id"]]
                if pa == pb:
                    def mat(x, y):
                        m = A[np.ix_(np.maximum(x, 0), np.maximum(y, 0))]
                        m[np.array(x) < 0, :] = INF
                        m[:, np.array(y) < 0] = INF
                        return m
                    sub = mat(d1, d2)
                    e1, e2 = door_nodes[t1["id"] + "#2"], door_nodes[t2["id"] + "#2"]
                    if any(x >= 0 for x in e1) or any(x >= 0 for x in e2):
                        sub = np.minimum.reduce([sub, mat(e1, d2), mat(d1, e2), mat(e1, e2)])
                else:
                    sub = np.array([[cross(A, a, B, b, links[pa], links[pb]) for b in d2] for a in d1])
                j = np.unravel_index(int(np.argmin(sub)), sub.shape)
                if sub[j] < INF:
                    entry["xfer"][f"{t1['id']}>{t2['id']}"] = [int(round(sub[j])), int(j[0]), int(j[1])]
        index[st["name"]] = entry
    json.dump(index, open(OUT, "w", encoding="utf-8"), ensure_ascii=False, separators=(",", ":"))
    print("stations with models:", len(index), "->", OUT, os.path.getsize(OUT) // 1024, "KB")


if __name__ == "__main__":
    main()
