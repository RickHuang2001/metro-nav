import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { StationPart } from '../app/src/station.js';
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'app', 'data', 'stations');
const j = JSON.parse(fs.readFileSync(path.join(root, '马当路.json'), 'utf8'));
const A = new StationPart(j.parts.find((x) => x.sid === '1337'));
const t = A.tracks.find((x) => x.id === '1337:T2');
const idx = (ref) => A.nodes.findIndex((n) => n.ref === ref);
for (const k of [20, 21, 22, 23]) {
  const na = t.doors[k].node;
  const n = A.nodes[na];
  const c = A.cellOf('B3', n.x, n.y), g = A.gridFor('B3');
  console.log(`door ${k}: node ${na} (${n.x}, ${n.y}) px ${JSON.stringify(n.px)} cell ${c} walk ${g.walk[c]} slow ${g.slow[c]}`);
  for (const ref of ['C3d:l', 'C3a:l', 'C1d:l']) {
    const nb = idx(ref);
    const p = A.pathNodes(na, nb);
    console.log(`   -> ${ref}: ${Math.round(A.time(na, nb))}s  ${p.map((i) => `${A.nodes[i].ref}(${A.nodes[i].x},${A.nodes[i].y})`).join(' > ')}`);
  }
}
const d = A.nodes[t.doors[21].node], f = A.nodes[idx('C3d:l')];
console.log('grid path door21 -> C3d:l', JSON.stringify(A.gridPath('B3', d.x, d.y, f.x, f.y).map(([x, y]) => [+x.toFixed(1), +y.toFixed(1)])));
