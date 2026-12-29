#!/usr/bin/env python3
"""Build the network graph for the app from the official API dumps.

Output: app/data/network.json
  lines    : line number -> name / colour / formation
  stations : canonical stations (by name) with lines, stop ids, exits
  stops    : sid -> {name, line, idx}
  edges    : [sidA, sidB, seconds]   (adjacent stops, A before B in line order)
  dirs     : sid -> {+1: description, -1: description}   (official labels)
"""
import collections
import json
import os
import statistics

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
RAW = os.path.join(ROOT, "data", "raw")
OUT = os.path.join(ROOT, "app", "data")
LINES = json.load(open(os.path.join(ROOT, "data", "lines.json"), encoding="utf-8"))
IDX = json.load(open(os.path.join(RAW, "stations_index.json"), encoding="utf-8"))

# transfers that need leaving the paid area (official notes / separate fare systems)
OUT_OF_STATION = {
    ("陕西南路", 1, 10), ("陕西南路", 10, 1),
    ("虹桥2号航站楼", 2, 10), ("虹桥2号航站楼", 10, 2),
}
for st in ("虹桥2号航站楼", "中春路", "景洪路", "浦东1号2号航站楼", "浦东国际机场"):
    OUT_OF_STATION.add((st, 51, 2)); OUT_OF_STATION.add((st, 2, 51))
    OUT_OF_STATION.add((st, 51, 9)); OUT_OF_STATION.add((st, 9, 51))
    OUT_OF_STATION.add((st, 51, 15)); OUT_OF_STATION.add((st, 15, 51))
    OUT_OF_STATION.add((st, 51, 10)); OUT_OF_STATION.add((st, 10, 51))
    OUT_OF_STATION.add((st, 51, 17)); OUT_OF_STATION.add((st, 17, 51))


def line_of(sid):
    return IDX[sid]["lines"][0]


def main():
    os.makedirs(OUT, exist_ok=True)
    # ---- stop order per line
    order = {}
    for f in os.listdir(RAW):
        if f.startswith("lineStations_"):
            ln = int(f[len("lineStations_"):-len(".json")])
            d = json.load(open(os.path.join(RAW, f), encoding="utf-8"))
            order[ln] = [s["id"].replace("station", "") for s in d["levels"][0]["locations"]]
    idx_of = {sid: i for ln, sids in order.items() for i, sid in enumerate(sids)}
    same_line = lambda a, b: line_of(a) == line_of(b)  # noqa: E731

    # ---- adjacency + hop times from the official planner
    times = collections.defaultdict(list)
    for f in os.listdir(os.path.join(RAW, "plantrip")):
        d = json.load(open(os.path.join(RAW, "plantrip", f), encoding="utf-8"))
        if not isinstance(d, dict):
            continue
        for p in d.get("pathList") or []:
            ps = p.get("passStationList") or []
            for x, y in zip(ps, ps[1:]):
                a, b = x["stationId"], y["stationId"]
                if not same_line(a, b) or a not in idx_of or b not in idx_of:
                    continue
                t = x and y.get("waitTime")
                try:
                    t = float(t)
                except (TypeError, ValueError):
                    continue
                key = (a, b) if idx_of[a] < idx_of[b] else (b, a)
                times[key].append(t * 60)
    # missing links (the planner never returned them, e.g. the Line 4 loop seam)
    for ln, sids in order.items():
        med = statistics.median([t for (a, b), ts in times.items() if line_of(a) == ln for t in ts] or [150])
        # only the loop seam is known to be missing from the planner data;
        # (list order is NOT the topology on lines with branches)
        pairs = list(zip(sids, sids[1:])) + [(sids[-1], sids[0])] if ln == 4 else []
        for a, b in pairs:
            key = (a, b) if idx_of[a] < idx_of[b] else (b, a)
            if key not in times:
                times[key] = [med]
                print("added missing link", ln, a, IDX[a]["name"], b, IDX[b]["name"], med)
    # per-hop values reported by the planner are rounded differently per query;
    # the mean over all queries is the unbiased estimate of the real hop time
    edges = [[a, b, int(round(statistics.fmean(ts)))] for (a, b), ts in sorted(times.items())]

    # ---- official direction labels
    dirs = {}
    for sid in IDX:
        p = os.path.join(RAW, "fltime", sid + ".json")
        if not os.path.exists(p):
            continue
        dd = {}
        for e in json.load(open(p, encoding="utf-8")):
            s = str(e.get("direction"))
            desc = (e.get("description") or "").strip()
            if s not in dd or ("全程" in desc) or ("始发" in desc and "始发" not in dd[s]):
                dd[s] = desc
        dirs[sid] = dd

    # ---- stations
    by_name = collections.defaultdict(list)
    for sid, v in IDX.items():
        by_name[v["name"]].append(sid)
    stations = []
    for name, sids in sorted(by_name.items()):
        sids = sorted(sids, key=lambda s: (line_of(s), idx_of[s]))
        lines = sorted({line_of(s) for s in sids})
        exits, seen = [], set()
        lon = lat = None
        for sid in sids:
            p = os.path.join(RAW, f"stationInfo_{sid}.json")
            if not os.path.exists(p):
                continue
            try:
                info = json.load(open(p, encoding="utf-8"))[0]
            except Exception:
                print("no station info for", sid)
                continue
            lon, lat = info.get("longitude"), info.get("latitude")
            try:
                ent = json.loads(info.get("entrance_info") or "{}")
            except Exception:
                ent = {}
            for blk in ent.get("line", []):
                for e in blk.get("entrance", []):
                    alias = (e.get("id_alias") or f"{e.get('id')}号出入口").strip()
                    key = alias.replace("出入口", "口")
                    if key in seen:
                        continue
                    seen.add(key)
                    exits.append({"id": str(e.get("id")), "label": key, "desc": (e.get("description") or "").strip(),
                                  "open": e.get("status", 1) == 1})
        stations.append({"name": name, "lines": lines, "sids": sids, "lon": lon, "lat": lat, "exits": exits,
                         "transfers": [[a, b] for a in lines for b in lines if a != b
                                       and (name, a, b) in OUT_OF_STATION]})
    net = {
        "lines": {k: {"name": v["name"], "color": c["color"], "cars": v["cars"], "headway_s": v["headway_s"]}
                  for k, v in LINES.items() if not k.startswith("_")
                  for c in [next(x for x in json.load(open(os.path.join(RAW, "lines.json"), encoding="utf-8"))
                                 if str(x["line_no"]) == k)]},
        "stations": stations,
        "stops": {sid: {"name": v["name"], "line": line_of(sid), "idx": idx_of[sid]} for sid, v in IDX.items()},
        "edges": edges,
        "dirs": dirs,
    }
    p = os.path.join(OUT, "network.json")
    json.dump(net, open(p, "w", encoding="utf-8"), ensure_ascii=False, separators=(",", ":"))
    print("stations", len(stations), "stops", len(IDX), "edges", len(edges), "->", p, os.path.getsize(p) // 1024, "KB")


if __name__ == "__main__":
    main()
