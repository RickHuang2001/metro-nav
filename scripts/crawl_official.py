#!/usr/bin/env python3
"""Crawl Shanghai Metro official service site data.

Sources (all public, service.shmetro.com / m.shmetro.com):
  - lines list            : metromap.aspx?func=lines
  - stations of a line    : metromap.aspx?func=lineStations&line=N
  - station detail        : metromap.aspx?func=stationInfo&stat_id=NNNN
                            (entrances, lifts, toilets, first/last train)
  - station floor drawing : https://service.shmetro.com/skin/zct/NNNN.jpg

Output: data/raw/*.json, data/img/NNNN.jpg  (cached; re-run is incremental)
"""
import json
import os
import sys
import time
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
RAW = os.path.join(ROOT, "data", "raw")
IMG = os.path.join(ROOT, "data", "img")
API = "https://m.shmetro.com/interface/metromap/metromap.aspx"
IMG_URL = "https://service.shmetro.com/skin/zct/{sid}.jpg"
UA = {"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64)",
      "Referer": "https://service.shmetro.com/czxx/index.htm"}


def fetch(url, tries=4, timeout=40):
    last = None
    for i in range(tries):
        try:
            req = urllib.request.Request(url, headers=UA)
            with urllib.request.urlopen(req, timeout=timeout) as r:
                return r.read()
        except Exception as e:  # noqa
            last = e
            time.sleep(1.5 * (i + 1))
    raise last


def api(params):
    return json.loads(fetch(API + "?" + params).decode("utf-8"))


def main():
    os.makedirs(RAW, exist_ok=True)
    os.makedirs(IMG, exist_ok=True)

    lines = api("func=lines")
    json.dump(lines, open(os.path.join(RAW, "lines.json"), "w", encoding="utf-8"),
              ensure_ascii=False, indent=1)

    index = {}
    for l in lines:
        ln = l["line_no"]
        d = api(f"func=lineStations&line={ln}")
        json.dump(d, open(os.path.join(RAW, f"lineStations_{ln}.json"), "w", encoding="utf-8"),
                  ensure_ascii=False)
        for s in d["levels"][0]["locations"]:
            sid = s["id"].replace("station", "")
            e = index.setdefault(sid, {"stat_id": sid, "name": s["title"], "lines": []})
            e["lines"].append(ln)
    json.dump(index, open(os.path.join(RAW, "stations_index.json"), "w", encoding="utf-8"),
              ensure_ascii=False, indent=1)
    print("stations:", len(index))

    # station detail
    def detail(sid):
        p = os.path.join(RAW, f"stationInfo_{sid}.json")
        if os.path.exists(p) and os.path.getsize(p) > 50:
            return sid, "cached"
        try:
            d = api(f"func=stationInfo&stat_id={sid}")
            if not (isinstance(d, list) and d and isinstance(d[0], dict)):
                raise ValueError("unexpected response")
            json.dump(d, open(p, "w", encoding="utf-8"), ensure_ascii=False)
            return sid, "ok"
        except Exception as e:  # noqa
            return sid, f"ERR {e}"

    with ThreadPoolExecutor(6) as ex:
        res = list(ex.map(detail, sorted(index)))
    bad = [r for r in res if r[1].startswith("ERR")]
    print("detail ok:", len(res) - len(bad), "bad:", bad[:10])

    # floor drawings
    def image(sid):
        p = os.path.join(IMG, f"{sid}.jpg")
        if os.path.exists(p) and os.path.getsize(p) > 5000:
            return sid, "cached"
        try:
            b = fetch(IMG_URL.format(sid=sid))
            open(p, "wb").write(b)
            return sid, f"ok {len(b)}"
        except Exception as e:  # noqa
            return sid, f"ERR {e}"

    if "--no-images" not in sys.argv:
        with ThreadPoolExecutor(6) as ex:
            res = list(ex.map(image, sorted(index)))
        bad = [r for r in res if r[1].startswith("ERR")]
        print("images ok:", len(res) - len(bad), "bad:", len(bad), bad[:10])


if __name__ == "__main__":
    main()
