// Which components of the walk grid do the door nodes of each track belong to?
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { StationPart } from '../app/src/station.js';
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'app', 'data', 'stations');
for (const f of fs.readdirSync(root)) {
  const j = JSON.parse(fs.readFileSync(path.join(root, f), 'utf8'));
  for (const pp of j.parts) {
    const p = new StationPart(pp);
    const levels = new Set(p.tracks.map((t) => t.level));
    for (const level of levels) {
      const g = p.gridFor(level);
      if (!g) continue;
      const comp = new Int32Array(g.w * g.h).fill(-1);
      const info = [];
      for (let s = 0; s < g.w * g.h; s++) {
        if (!g.walk[s] || comp[s] >= 0) continue;
        const id = info.length; let n = 0, sx = 0, sy = 0;
        const q = [s]; comp[s] = id;
        for (let qi = 0; qi < q.length; qi++) {
          const c = q[qi], x = c % g.w, y = (c / g.w) | 0;
          n++; sx += x; sy += y;
          for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
            const X = x + dx, Y = y + dy;
            if (X < 0 || Y < 0 || X >= g.w || Y >= g.h) continue;
            const d = Y * g.w + X;
            if (!g.walk[d] || comp[d] >= 0) continue;
            comp[d] = id; q.push(d);
          }
        }
        info.push({ n, x: g.x0 + (sx / n + 0.5) * g.cell, y: g.y0 + (sy / n + 0.5) * g.cell });
      }
      const out = [];
      for (const t of p.tracks.filter((t) => t.level === level)) {
        const cs = {};
        for (const d of t.doors) {
          if (d.node == null) continue;
          const c = comp[p.cellOf(level, p.nodes[d.node].x, p.nodes[d.node].y)];
          if (c < 0) { cs.none = (cs.none || 0) + 1; continue; }
          cs[c] = (cs[c] || 0) + 1;
        }
        out.push(`${t.id.split(':').pop()} ${t.dir}: ` + Object.entries(cs).map(([c, n]) => (c === 'none' ? `off-floor x${n}` : `comp${c}(x${Math.round(info[c].x)},y${Math.round(info[c].y)},${n} doors)`)).join(' '));
      }
      console.log(pp.sid, level, '|', out.join(' | '));
    }
  }
}
