import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { StationPart } from '../app/src/station.js';
import { outTime } from '../app/src/router.js';
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'app', 'data', 'stations');
const load = (name, sid) => new StationPart(JSON.parse(fs.readFileSync(path.join(root, name + '.json'), 'utf8')).parts.find((x) => x.sid === sid));
const D = load('漕河泾开发区', '0931'), B = load('马当路', '0938'), A = load('马当路', '1337');
const td = D.tracks.find((t) => t.id === '0931:T1'), tb = B.tracks.find((t) => t.id === '0938:T2'), ta = A.tracks.find((t) => t.id === '1337:T2');
const de = D.exits.find((e) => String(e.id) === '1');
const f = (v) => (v >= 1e9 ? 'INF' : Math.round(v));
console.log('gates', D.gates.map((g) => `${g.id}(${g.x},${g.y})`).join(' '), 'exit1', de.x, de.y, de.level);
for (let j = 0; j < td.doors.length; j++) {
  if (td.doors[j].node == null) { console.log(j, 'no node'); continue; }
  const n = D.nodes[td.doors[j].node];
  // which gate
  let bg = null, bt = Infinity;
  for (const g of D.gates) { if (D.nodes[g.node].level !== de.level) continue; const t = D.time(n.ref ? td.doors[j].node : 0, g.node); if (t < bt) { bt = t; bg = g.id; } }
  let x = Infinity;
  const na = ta.doors[9].node;
  for (const la of A.links) { const va = A.time(na, la.node); if (va >= 1e9) continue; for (const lb of B.links) { if (la.key && lb.key && la.key !== lb.key) continue; if (tb.doors[j].node == null) continue; const v = va + la.est_s + lb.est_s + B.time(lb.node, tb.doors[j].node); if (v < x) x = v; } }
  console.log(`door ${String(j).padStart(2)} (${n.x},${n.y}) exit walk ${f(outTime(D, td.doors[j], de.node))}s via ${bg} | transfer from 13号线 door 9: ${f(x)}s`);
}
