// Zoomed nav grid (one char per cell) with marks.  node tests/ascii2.mjs <station> <sid> <level> x1 y1 x2 y2
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { StationPart } from '../app/src/station.js';
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'app', 'data', 'stations');
const [name, sid, level, x1, y1, x2, y2] = process.argv.slice(2).map((v, i) => (i < 3 ? v : Number(v)));
const j = JSON.parse(fs.readFileSync(path.join(root, name + '.json'), 'utf8'));
const p = new StationPart(j.parts.find((x) => x.sid === sid));
const g = p.gridFor(level);
const X1 = Math.floor((x1 - g.x0) / g.cell), X2 = Math.ceil((x2 - g.x0) / g.cell), Y1 = Math.floor((y1 - g.y0) / g.cell), Y2 = Math.ceil((y2 - g.y0) / g.cell);
const marks = new Map();
const put = (x, y, ch) => { const cx = Math.floor((x - g.x0) / g.cell), cy = Math.floor((y - g.y0) / g.cell); if (cx >= X1 && cx <= X2 && cy >= Y1 && cy <= Y2) marks.set(cx + ',' + cy, ch); };
for (const c of p.connectors) { if (c.upper === level) put(c.ux, c.uy, 'u'); if (c.lower === level) put(c.lx, c.ly, 'v'); }
for (const t of p.tracks.filter((t) => t.level === level)) t.doors.forEach((d, k) => { if (d.node != null) { const n = p.nodes[d.node]; put(n.x, n.y, String(k % 10)); } if (d.node2 != null) { const n = p.nodes[d.node2]; put(n.x, n.y, String(k % 10)); } });
for (let cy = Y1; cy <= Y2; cy++) {
  let s = '';
  for (let cx = X1; cx <= X2; cx++) {
    const m = marks.get(cx + ',' + cy);
    const w = cx >= 0 && cy >= 0 && cx < g.w && cy < g.h ? g.walk[cy * g.w + cx] : 0;
    s += m ? m : w ? (g.slow[cy * g.w + cx] ? ':' : '#') : '.';
  }
  console.log((g.y0 + cy * g.cell).toFixed(1).padStart(7) + ' ' + s);
}
console.log('x from', (g.x0 + X1 * g.cell).toFixed(1), 'to', (g.x0 + X2 * g.cell).toFixed(1), ' # walk, : slow, . blocked, digits = door index, v connector foot');
