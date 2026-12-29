// Audit of the modelled stairs / escalators: are their ends on the floor, is
// the upper end known, is the direction known.
//   node tests/audit.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { StationPart } from '../app/src/station.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'app', 'data', 'stations');
const near = (p, level, x, y, maxM = 10) => {
  const g = p.gridFor(level);
  if (!g) return NaN;
  const cx = Math.floor((x - g.x0) / g.cell), cy = Math.floor((y - g.y0) / g.cell);
  const R = Math.ceil(maxM / g.cell);
  let best = Infinity;
  for (let dy = -R; dy <= R; dy++) for (let dx = -R; dx <= R; dx++) {
    const X = cx + dx, Y = cy + dy;
    if (X < 0 || Y < 0 || X >= g.w || Y >= g.h || !g.walk[Y * g.w + X]) continue;
    const d = Math.hypot(g.x0 + (X + 0.5) * g.cell - x, g.y0 + (Y + 0.5) * g.cell - y);
    if (d < best) best = d;
  }
  return best;
};
let tot = { stairs: 0, escalator: 0, elevator: 0, topKnown: 0, dirKnown: 0, ends: 0, endsOff: 0, nodesOff: 0, steep: 0, flat: 0 };
for (const f of fs.readdirSync(root)) {
  const j = JSON.parse(fs.readFileSync(path.join(root, f), 'utf8'));
  for (const pp of j.parts) {
    const p = new StationPart(pp);
    const rows = [];
    for (const c of p.connectors) {
      tot[c.type]++;
      if (c.type === 'elevator') continue;
      if (c.top) tot.topKnown++;
      if (c.dir) tot.dirKnown++;
      const dU = near(p, c.upper, c.ux, c.uy), dL = near(p, c.lower, c.lx, c.ly);
      if (dU > 1.5 || dL > 1.5) { tot.nodesOff++; rows.push(`   ${c.id} centre off floor: upper ${dU.toFixed(1)} m, lower ${dL.toFixed(1)} m`); }
      if (!c.ends) continue;
      tot.ends++;
      const a = c.ends[0], b = c.ends[1];
      const da = near(p, c.upper, a[0], a[1]), db = near(p, c.lower, b[0], b[1]);
      if (da > 1.5 || db > 1.5) { tot.endsOff++; rows.push(`   ${c.id} ramp end off floor: top end ${da.toFixed(1)} m, bottom end ${db.toFixed(1)} m`); }
      const run = Math.hypot(a[0] - b[0], a[1] - b[1]);
      const drop = Math.abs(p.levels.find((l) => l.id === c.upper).z - p.levels.find((l) => l.id === c.lower).z);
      const ang = Math.atan2(drop, run) * 180 / Math.PI;
      if (ang > 45) { tot.steep++; rows.push(`   ${c.id} steep: run ${run.toFixed(1)} m, drop ${drop} m, ${ang.toFixed(0)} deg`); }
      if (ang < 22) { tot.flat++; rows.push(`   ${c.id} flat: run ${run.toFixed(1)} m, drop ${drop} m, ${ang.toFixed(0)} deg`); }
    }
    const n = p.connectors.filter((c) => c.type !== 'elevator').length;
    console.log(`${pp.sid} ${pp.name}: ${n} stairs/escalators, upper end known ${p.connectors.filter((c) => c.type !== 'elevator' && c.top).length}, direction known ${p.connectors.filter((c) => c.dir).length}`);
    for (const r of rows) console.log(r);
  }
}
console.log(JSON.stringify(tot));
