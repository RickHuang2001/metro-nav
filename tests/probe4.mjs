// Objective of the door-level choice for one route: origin walk, transfer, destination walk per door.
//   node tests/probe4.mjs <from> <exit> <to> <exit>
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
const f = (v) => (v >= 1e9 ? 'INF' : Math.round(v));
const L0 = d.legs[0], L1 = d.legs[1];
const A = L0.alight.part, B = L1.board.part;
const ta = A.tracks.find((t) => t.id === L0.alight.track.id), tb = B.tracks.find((t) => t.id === L1.board.track.id);
const cross = (na, nb) => {
  if (A === B) return A.time(na, nb);
  let v = Infinity;
  for (const la of A.links) { const va = A.time(na, la.node); if (va >= 1e9) continue;
    for (const lb of B.links) { const vb = B.time(lb.node, nb); if (vb >= 1e9) continue; v = Math.min(v, va + la.est_s + lb.est_s + vb); } }
  return v;
};
// origin walk: exit -> door k on the first leg's boarding track
const O = L0.board.part, to_ = O.tracks.find((t) => t.id === L0.board.track.id);
const oe = O.exits.find((e) => String(e.id) === String(from.exit));
// destination walk: door j on the last leg's alighting track -> exit
const D = L1.alight.part, td = D.tracks.find((t) => t.id === L1.alight.track.id);
const de = D.exits.find((e) => String(e.id) === String(to.exit));
console.log('origin', L0.from.name, 'part', O.sid, 'track', to_.id, 'exit', oe ? oe.label : '-');
console.log('dest  ', L1.to.name, 'part', D.sid, 'track', td.id, 'exit', de ? de.label : '-');
console.log('k  car  origin  | transfer to 9号线 door j (j=best / j=chosen) | dest walk for j');
const rows = [];
for (let k = 0; k < ta.doors.length; k++) {
  const na = ta.doors[k].node;
  if (na == null) continue;
  const ob = to_.doors[k] && to_.doors[k].node != null ? O.time(oe.node, to_.doors[k].node) : Infinity;
  let best = Infinity, bj = -1;
  const per = [];
  for (let j = 0; j < tb.doors.length; j++) {
    const nb = tb.doors[j].node; if (nb == null) continue;
    const v = cross(na, nb); per.push([j, v]);
    if (v < best) { best = v; bj = j; }
  }
  const dj = (j) => (td.doors[j] && td.doors[j].node != null ? D.time(td.doors[j].node, de.node) : Infinity);
  // best j by total (transfer + dest walk)
  let bestTot = Infinity, bj2 = -1;
  for (const [j, v] of per) { const tot = v + dj(j); if (tot < bestTot) { bestTot = tot; bj2 = j; } }
  rows.push({ k, car: ta.doors[k].car_head, origin: f(ob), xferBest: f(best), bj, xferAtChosenJ: f((per.find((q) => q[0] === L1.board.doorIndex) || [0, Infinity])[1]),
    destChosen: f(dj(L1.board.doorIndex)), bestJ: bj2, xferBestJ: f((per.find((q) => q[0] === bj2) || [0, Infinity])[1]), destBestJ: f(dj(bj2)), totalBestJ: f(bestTot) });
}
for (const q of rows) console.log(`${String(q.k).padStart(2)}  ${q.car}   ${String(q.origin).padStart(4)}   | best ${q.xferBest}s @door${q.bj}   chosen-door ${q.xferAtChosenJ}s   | dest(chosen) ${q.destChosen}s   best-total door ${q.bestJ}: xfer ${q.xferBestJ} + dest ${q.destBestJ} = ${q.totalBestJ}`);
console.log('DP chose arrival door', L0.alight.doorIndex, 'departure door', L1.board.doorIndex, 'transfer', Math.round(L1.transfer.walk), 'dest', Math.round(L1.alight.walk), 'origin', Math.round(L0.board.walk));
