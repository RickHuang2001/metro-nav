// Transfer time at a station as a function of the arrival door.
//   node tests/probe3.mjs <from> <exit> <to> <exit>
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Net } from '../app/src/net.js';
import { StationPart } from '../app/src/station.js';
import { coarseRoutes, refine } from '../app/src/router.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'app', 'data');
const net = new Net(JSON.parse(fs.readFileSync(path.join(root, 'network.json'), 'utf8')));
const index = JSON.parse(fs.readFileSync(path.join(root, 'station_index.json'), 'utf8'));
const loadPart = (name) => JSON.parse(fs.readFileSync(path.join(root, 'stations', name + '.json'), 'utf8')).parts.map((x) => new StationPart(x));
const [a, ae, b, be] = process.argv.slice(2);
const from = { station: a, exit: ae }, to = { station: b, exit: be };
const r = coarseRoutes(net, index, from, to, { maxRoutes: 1 })[0];
const names = new Set();
for (const l of r.legs) { names.add(net.name(l.from)); names.add(net.name(l.to)); }
const parts = new Map();
for (const n of names) parts.set(n, loadPart(n));
const d = refine(net, index, r, from, to, parts);
console.log('legs:', d.legs.map((l) => `${l.lineName} ${l.from.name}->${l.to.name} ${l.dir}`).join(' | '));
d.legs.forEach((leg, i) => {
  const bd = leg.board, al = leg.alight, x = leg.transfer;
  if (bd && bd.modeled) console.log(` leg${i} board ${leg.from.name}: track ${bd.track.id} ${bd.track.dir} door#${bd.doorIndex} car ${bd.car} walk ${Math.round(bd.walk)}s`);
  if (x) console.log(` leg${i} xfer ${x.at}: ${Math.round(x.walk)}s modeled=${x.modeled} samePart=${x.fromPart === x.part} path=${x.path ? x.path.map((k) => x.part.nodes[k].ref).join('>') : '-'}`);
  if (al && al.modeled) console.log(` leg${i} alight ${leg.to.name}: track ${al.track.id} ${al.track.dir} door#${al.doorIndex} car ${al.car} walk ${Math.round(al.walk)}s`);
});
// every arrival door of leg 0 -> best transfer time to any departure door of leg 1
const L0 = d.legs[0], L1 = d.legs[1];
if (L0 && L1 && L0.alight && L0.alight.modeled && L1.board && L1.board.modeled) {
  const A = L0.alight.part, B = L1.board.part;
  const ta = A.tracks.find((t) => t.id === L0.alight.track.id), tb = B.tracks.find((t) => t.id === L1.board.track.id);
  const rows = [];
  for (let k = 0; k < ta.doors.length; k++) {
    const na = ta.doors[k].node;
    if (na == null) continue;
    let best = Infinity, bk = -1;
    for (let j = 0; j < tb.doors.length; j++) {
      const nb = tb.doors[j].node;
      if (nb == null) continue;
      let v;
      if (A === B) v = A.time(na, nb);
      else {
        v = Infinity;
        for (const la of A.links) {
          const va = A.time(na, la.node);
          if (va >= 1e9) continue;
          for (const lb of B.links) {
            const vb = B.time(lb.node, nb);
            if (vb >= 1e9) continue;
            v = Math.min(v, va + la.est_s + lb.est_s + vb);
          }
        }
      }
      if (v < best) { best = v; bk = j; }
    }
    rows.push({ k, car: ta.doors[k].car_head, xfer: Math.round(best), toDoor: bk });
  }
  console.log('arrival door -> best transfer (s):', rows.map((q) => `${q.k}(car${q.car}):${q.xfer}`).join('  '));
  const pick = L0.alight.doorIndex;
  console.log('chosen arrival door', pick, '->', rows.find((q) => q.k === pick));
  console.log('best arrival door', rows.reduce((m, q) => (q.xfer < m.xfer ? q : m), rows[0]));
}
