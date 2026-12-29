#!/usr/bin/env python3
"""Locate the 疏散平面图 (evacuation plan) box inside an official station drawing.

The drawing background is light blue (sometimes white on top), the plan box is a
pure-white rectangle enclosed by a thin dark frame.  We take connected white
components and keep the largest bounding box that is fully inside the image.
"""
import os
import sys

import cv2
import numpy as np

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
IMG = os.path.join(ROOT, "data", "img")


def find_plan_box(bgr):
    h, w = bgr.shape[:2]
    white = (bgr.min(axis=2) >= 246).astype(np.uint8)
    white = cv2.morphologyEx(white, cv2.MORPH_OPEN, np.ones((3, 3), np.uint8))
    n, lab, stats, _ = cv2.connectedComponentsWithStats(white, connectivity=4)
    best = None
    for i in range(1, n):
        x, y, bw, bh, area = stats[i]
        if x <= 2 or y <= 2 or x + bw >= w - 2 or y + bh >= h - 2:
            continue
        if bw < 500 or bh < 350:
            continue
        fill = area / float(bw * bh)
        if fill < 0.45:
            continue
        # the frame: dark pixels just outside the white box
        pad = 12
        x0, y0 = max(0, x - pad), max(0, y - pad)
        x1, y1 = min(w, x + bw + pad), min(h, y + bh + pad)
        ring = bgr[y0:y1, x0:x1].max(axis=2) < 190
        dark = ring.sum()
        score = bw * bh * (1.0 if dark > 0.004 * bw * bh else 0.3)
        if best is None or score > best[0]:
            best = (score, (int(x), int(y), int(x + bw), int(y + bh)), float(fill))
    return best[1] if best else None


if __name__ == "__main__":
    for sid in sys.argv[1:]:
        bgr = cv2.imread(os.path.join(IMG, sid + ".jpg"))
        print(sid, bgr.shape[:2], find_plan_box(bgr))
