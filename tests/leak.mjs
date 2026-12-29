// Does the walkable grid of any level connect the two sides of a track?
//   node tests/leak.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { StationPart } from '../app/src/station.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'app', 'data', 'stations');
let leaks = 0, checked = 0;
for (const f of fs.readdirSync(root)) {
  const j = JSON.parse(fs.readFileSync(path.join(root, f), 'utf8'));
  for (const pp of j.parts) {
    const p = new StationPart(pp);
    for (const t of p.tracks) {
      const g = p.gridFor(t.level);
      if (!g) continue;
      const L = Math.hypot(t.bx - t.ax, t.by - t.ay);
      const ux = (t.bx - t.ax) / L, uy = (t.by - t.ay) / L, nx = -uy, ny = ux;
      for (const f2 of [0.2, 0.5, 0.8]) {
        const cx = t.ax + (t.bx - t.ax) * f2, cy = t.ay + (t.by - t.ay) * f2;
        const a = p.cellOf(t.level, cx + nx * 4, cy + ny * 4), b = p.cellOf(t.level, cx - nx * 4, cy - ny * 4);
        if (a < 0 || b < 0 || !g.walk[a] || !g.walk[b]) continue;      // no floor on one side
        checked++;
        const seen = new Uint8Array(g.w * g.h);
        const q = [a]; seen[a] = 1;
        let found = false;
        for (let qi = 0; qi < q.length && !found; qi++) {
          const c = q[qi], x = c % g.w, y = (c / g.w) | 0;
          for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
            const X = x + dx, Y = y + dy;
            if (X < 0 || Y < 0 || X >= g.w || Y >= g.h) continue;
            const d = Y * g.w + X;
            if (!g.walk[d] || seen[d]) continue;
            seen[d] = 1;
            if (d === b) { found = true; break; }
            q.push(d);
          }
        }
        if (found) { leaks++; console.log('LEAK', f, pp.sid, t.level, t.id, 'at', Math.round(f2 * 100) + '%', 'x', Math.round(cx), 'y', Math.round(cy)); }
      }
    }
  }
}
console.log(`checked ${checked} track crossings, leaks ${leaks}`);
