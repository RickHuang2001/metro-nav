// Geometry of a transfer between two parts: links, connectors, and the time
// from every arrival door to every link / connector.
//   node tests/probe5.mjs <station> <fromSid> <fromTrackId> <toSid> <toTrackId> <doorIndex on toTrack>
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { StationPart } from '../app/src/station.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'app', 'data', 'stations');
const [name, sidA, tidA, sidB, tidB, jStr] = process.argv.slice(2);
const j = JSON.parse(fs.readFileSync(path.join(root, name + '.json'), 'utf8'));
const A = new StationPart(j.parts.find((x) => x.sid === sidA)), B = new StationPart(j.parts.find((x) => x.sid === sidB));
const f = (v) => (v >= 1e9 ? 'INF' : Math.round(v));
for (const [P, tag] of [[A, 'A ' + sidA], [B, 'B ' + sidB]]) {
  console.log(`== ${tag}: levels ${P.levels.map((l) => l.id + '@' + l.z).join(' ')}`);
  for (const fl of P.floors) {
    const xs = fl.polys.flatMap((q) => q.outer.map((o) => o[0])), ys = fl.polys.flatMap((q) => q.outer.map((o) => o[1]));
    console.log(`   floor ${fl.level}: x ${Math.round(Math.min(...xs))}..${Math.round(Math.max(...xs))} y ${Math.round(Math.min(...ys))}..${Math.round(Math.max(...ys))} (${fl.polys.length} polys)`);
  }
  for (const l of P.links) console.log(`   link ${l.id} -> ${l.to} level ${l.level} at (${l.x}, ${l.y}) est ${l.est_s}s node ${l.node}`);
  for (const c of P.connectors) console.log(`   ${c.id.padEnd(4)} ${c.type.padEnd(9)} ${c.upper} (${c.ux}, ${c.uy}) -> ${c.lower} (${c.lx}, ${c.ly})${c.dir ? ' ' + c.dir : ''}`);
  for (const e of P.exits) console.log(`   exit ${e.id} ${e.label} ${e.level} (${e.x}, ${e.y})`);
}
const ta = A.tracks.find((t) => t.id === tidA), tb = B.tracks.find((t) => t.id === tidB);
const jd = Number(jStr);
console.log(`\nB: from each link to door ${jd} of ${tidB} (which stairs):`);
for (const lb of B.links) {
  let best = Infinity, via = '';
  for (const c of B.connectors) {
    if (c.upper !== lb.level) continue;
    const t = B.time(lb.node, B.nodes.findIndex((n) => n.t === 'conn' && n.ref === c.id + ':u'));
    if (t < best) { best = t; via = c.id; }
  }
  console.log(`   link ${lb.id}: nearest upper connector ${via} ${f(best)}s; to door ${jd}: ${f(B.time(lb.node, tb.doors[jd].node))}s`);
}
console.log(`\nA: arrival door k on ${tidA}: time to each link, best connector used, total transfer to B door ${j}`);
for (let k = 0; k < ta.doors.length; k++) {
  const na = ta.doors[k].node;
  if (na == null) { console.log(`   k=${k}: no node`); continue; }
  const row = [];
  let best = Infinity;
  for (const la of A.links) {
    const va = A.time(na, la.node);
    let bc = Infinity, bid = '';
    for (const c of A.connectors) {
      if (c.lower !== ta.level) continue;
      const t = A.time(na, A.nodes.findIndex((n) => n.t === 'conn' && n.ref === c.id + ':l'));
      if (t < bc) { bc = t; bid = c.id; }
    }
    for (const lb of B.links) {
      const v = va + la.est_s + lb.est_s + B.time(lb.node, tb.doors[jd].node);
      if (v < best) best = v;
    }
    row.push(`${la.id}:${f(va)}s via ${bid}(${f(bc)}s to its foot)`);
  }
  const n = A.nodes[na];
  console.log(`   k=${String(k).padStart(2)} (${n.x}, ${n.y}) ${row.join(' | ')}  => transfer ${f(best)}s`);
}
