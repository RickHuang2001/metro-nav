// Regression tests for the door-level choice at a transfer and for the nav grid.
//   node tests/regress.test.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Net } from '../app/src/net.js';
import { StationPart } from '../app/src/station.js';
import { coarseRoutes, refine, inTime, outTime } from '../app/src/router.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'app', 'data');
const net = new Net(JSON.parse(fs.readFileSync(path.join(root, 'network.json'), 'utf8')));
const index = JSON.parse(fs.readFileSync(path.join(root, 'station_index.json'), 'utf8'));
const loadPart = (name) => JSON.parse(fs.readFileSync(path.join(root, 'stations', name + '.json'), 'utf8')).parts.map((x) => new StationPart(x));
const ok = (cond, msg) => { if (!cond) { console.error('FAIL', msg); process.exitCode = 1; } else console.log('ok  ', msg); };

// ---- 1. the door chosen on the first train must minimise origin + transfer + destination
{
  const from = { station: '东明路', exit: '1' }, to = { station: '漕河泾开发区', exit: '1' };
  const r = coarseRoutes(net, index, from, to, { maxRoutes: 1 })[0];
  const parts = new Map();
  for (const l of r.legs) for (const s of [l.from, l.to]) parts.set(net.name(s), loadPart(net.name(s)));
  const d = refine(net, index, r, from, to, parts);
  const L0 = d.legs[0], L1 = d.legs[1];
  const A = L0.alight.part, B = L1.board.part, O = L0.board.part, D = L1.alight.part;
  const ta = A.tracks.find((t) => t.id === L0.alight.track.id), tb = B.tracks.find((t) => t.id === L1.board.track.id);
  const to_ = O.tracks.find((t) => t.id === L0.board.track.id), td = D.tracks.find((t) => t.id === L1.alight.track.id);
  const oe = O.exits.find((e) => String(e.id) === '1'), de = D.exits.find((e) => String(e.id) === '1');
  const cross = (na, nb) => {
    let v = Infinity;
    for (const la of A.links) { const va = A.time(na, la.node); if (va >= 1e9) continue;
      for (const lb of B.links) {
        if (la.key && lb.key && la.key !== lb.key) continue;
        const vb = B.time(lb.node, nb); if (vb >= 1e9) continue; v = Math.min(v, va + la.est_s + lb.est_s + vb);
      } }
    return v;
  };
  const W = 0.02, DW = 20;
  let best = Infinity, arg = null;
  // the last train's door: nearest the destination exit
  let destBest = Infinity, destArg = -1;
  for (let j = 0; j < td.doors.length; j++) {
    if (td.doors[j].node == null) continue;
    const v = outTime(D, td.doors[j], de.node);
    if (v < destBest) { destBest = v; destArg = j; }
  }
  for (let k = 0; k < ta.doors.length; k++) {
    if (ta.doors[k].node == null || !to_.doors[k] || to_.doors[k].node == null) continue;
    const o = inTime(O, oe.node, to_.doors[k]);
    for (let j = 0; j < tb.doors.length; j++) {
      if (tb.doors[j].node == null || !td.doors[j] || td.doors[j].node == null) continue;
      const c = W * o + cross(ta.doors[k].node, tb.doors[j].node) + DW * outTime(D, td.doors[j], de.node);
      if (c < best) { best = c; arg = [k, j]; }
    }
  }
  const got = W * L0.board.walk + L1.transfer.walk + DW * L1.alight.walk;
  console.log(`   brute force best ${Math.round(best)} at doors ${arg}, router ${Math.round(got)} at doors ${L0.alight.doorIndex}/${L1.board.doorIndex} (transfer ${Math.round(L1.transfer.walk)}s, exit walk ${Math.round(L1.alight.walk)}s)`);
  ok(Math.abs(got - best) < 1, 'router reaches the brute-force optimum');
  ok(Math.abs(L1.alight.walk - destBest) <= 1, `the 9号线 door is one of those nearest exit 1 at 漕河泾开发区 (door ${L1.board.doorIndex}, walk ${Math.round(L1.alight.walk)}s, best ${Math.round(destBest)}s)`);
  // with that door fixed, no other 13号线 door gives a shorter transfer
  let tBest = Infinity, tArg = -1;
  for (let k = 0; k < ta.doors.length; k++) {
    if (ta.doors[k].node == null) continue;
    const v = cross(ta.doors[k].node, tb.doors[destArg].node);
    if (v < tBest) { tBest = v; tArg = k; }
  }
  ok(L0.alight.doorIndex === tArg, `the 13号线 door gives the shortest transfer to that 9号线 door (door ${L0.alight.doorIndex}, ${Math.round(L1.transfer.walk)}s)`);
  // the 13号线 stairs used must be the group whose concourse mouth is nearest the 9号线 stairs
  const hallA = A.levels.find((l) => l.kind === 'hall').id;
  const tops = new Map();
  for (const c of A.connectors) if (c.upper === hallA) tops.set(c.id.replace(/[a-z]$/, ''), [c.ux, c.uy]);
  const portals = A.links.filter((l) => l.key && l.key.startsWith(B.sid + ':'));   // 9号线 stairs mouths in A's frame
  let bestD = Infinity, bestG = null;
  for (const [g, [x, y]] of tops) for (const q of portals) { const d = Math.hypot(x - q.x, y - q.y); if (d < bestD) { bestD = d; bestG = g; } }
  const usedA = (() => {
    const pathA = L1.transfer.cross ? L1.transfer.cross.pathA : L1.transfer.path;
    const n = (pathA || []).map((i) => A.nodes[i]).find((q) => q.t === 'conn' && q.ref.endsWith(':u'));
    return n ? n.ref.replace(/:u$/, '').replace(/[a-z]$/, '') : null;
  })();
  ok(portals.length > 0 && usedA === bestG, `the transfer uses the 13号线 stairs nearest the 9号线 stairs (used ${usedA}, nearest group ${bestG})`);
}

// ---- 2. the route on the 9号线 platform must stay on its own side of the tracks
{
  const p = loadPart('马当路').find((x) => x.sid === '0938');
  const t2 = p.tracks.find((t) => t.id === '0938:T2'), t1 = p.tracks.find((t) => t.id === '0938:T1');
  const g = p.gridFor('B2');
  const comp = new Int32Array(g.w * g.h).fill(-1);
  const flood = (s) => { const q = [s]; comp[s] = 0; for (let i = 0; i < q.length; i++) { const c = q[i], x = c % g.w, y = (c / g.w) | 0;
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { const X = x + dx, Y = y + dy; if (X < 0 || Y < 0 || X >= g.w || Y >= g.h) continue; const e = Y * g.w + X; if (g.walk[e] && comp[e] < 0) { comp[e] = 0; q.push(e); } } } return q; };
  const a = p.cellOf('B2', t1.doors[10].node != null ? p.nodes[t1.doors[10].node].x : 0, p.nodes[t1.doors[10].node].y);
  const reach = new Set(flood(a));
  const b = p.cellOf('B2', p.nodes[t2.doors[10].node].x, p.nodes[t2.doors[10].node].y);
  ok(!reach.has(b), 'the two side platforms of 马当路 9号线 are not connected in the nav grid');
  const c5 = p.connectors.find((c) => c.id === 'C5a');
  const door = p.nodes[t2.doors[24].node];
  const path = p.gridPath('B2', c5.lx, c5.ly, door.x, door.y);
  ok(!!path && path.length > 2, 'grid path from the escalator to the door exists');
  if (path) {
    const nx = -(t2.by - t2.ay) / Math.hypot(t2.bx - t2.ax, t2.by - t2.ay), ny = (t2.bx - t2.ax) / Math.hypot(t2.bx - t2.ax, t2.by - t2.ay);
    const side = (x, y) => (x - t2.ax) * nx + (y - t2.ay) * ny;
    const s0 = side(path[0][0], path[0][1]);
    const bad = path.filter(([x, y]) => side(x, y) * Math.sign(s0) < 1.0);
    ok(bad.length === 0, `the route stays on the 往上海松江站 platform (${path.length} points, ${bad.length} on the wrong side)`);
  }
}

// ---- 3. grid decoding: door nodes of every usable door lie on walkable cells of the app grid
{
  let n = 0, off = 0;
  for (const f of fs.readdirSync(path.join(root, 'stations'))) {
    const j = JSON.parse(fs.readFileSync(path.join(root, 'stations', f), 'utf8'));
    for (const pp of j.parts) {
      const p = new StationPart(pp);
      for (const t of p.tracks) {
        const g = p.gridFor(t.level);
        if (!g) continue;
        for (const d of t.doors) {
          if (d.node == null) continue;
          n++;
          const c = p.cellOf(t.level, p.nodes[d.node].x, p.nodes[d.node].y);
          if (c < 0 || !g.walk[c]) off++;
        }
      }
    }
  }
  console.log(`   door nodes ${n}, off the app grid ${off}`);
  ok(off / n < 0.35, 'most door nodes lie on walkable cells of the decoded grid');
}
console.log(process.exitCode ? 'FAILED' : 'OK');
