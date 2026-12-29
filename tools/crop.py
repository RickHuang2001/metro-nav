#!/usr/bin/env python3
"""Zoom into a part of a prepared plan (same coordinate system, labelled grid).

  python3 tools/crop.py SID x0 y0 x1 y1 [scale] [plan|iso]
  -> work/<SID>/crop_<x0>_<y0>.png
"""
import json
import os
import sys

import cv2
import numpy as np

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
WORK = os.path.join(ROOT, "work")


def main():
    sid = sys.argv[1]
    x0, y0, x1, y1 = [int(round(float(v))) for v in sys.argv[2:6]]
    scale = float(sys.argv[6]) if len(sys.argv) > 6 else 2.0
    kind = sys.argv[7] if len(sys.argv) > 7 else "plan"
    base = "plan_clean" if kind == "plan" else "iso_clean"
    img = cv2.imread(os.path.join(WORK, sid, base + ".png"))
    H, W = img.shape[:2]
    x0, y0 = max(0, x0), max(0, y0)
    x1, y1 = min(W, x1), min(H, y1)
    c = img[y0:y1, x0:x1]
    c = cv2.resize(c, None, fx=scale, fy=scale, interpolation=cv2.INTER_CUBIC)
    # grid every 50 source px, labels every 100
    for gx in range((x0 // 50) * 50, x1 + 1, 50):
        X = int((gx - x0) * scale)
        if X < 0 or X >= c.shape[1]:
            continue
        major = gx % 100 == 0
        cv2.line(c, (X, 0), (X, c.shape[0] - 1), (255, 0, 255) if major else (255, 190, 255), 1)
        if major:
            cv2.putText(c, str(gx), (X + 2, 12), cv2.FONT_HERSHEY_SIMPLEX, 0.42, (0, 0, 0), 1, cv2.LINE_AA)
    for gy in range((y0 // 50) * 50, y1 + 1, 50):
        Y = int((gy - y0) * scale)
        if Y < 0 or Y >= c.shape[0]:
            continue
        major = gy % 100 == 0
        cv2.line(c, (0, Y), (c.shape[1] - 1, Y), (255, 0, 255) if major else (255, 190, 255), 1)
        if major:
            cv2.putText(c, str(gy), (2, Y - 3), cv2.FONT_HERSHEY_SIMPLEX, 0.42, (0, 0, 0), 1, cv2.LINE_AA)
    p = os.path.join(WORK, sid, f"crop_{x0}_{y0}.png")
    cv2.imwrite(p, c)
    print(p, c.shape)


if __name__ == "__main__":
    main()
