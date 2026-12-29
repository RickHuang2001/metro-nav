// Node smoke test for the router on real data.
//   node tests/route.test.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Net } from '../app/src/net.js';
import { StationPart } from '../app/src/station.js';
import { coarseRoutes, refine } from '../app/src/router.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'app', 'data');
const net = new Net(JSON.parse(fs.readFileSync(path.join(root, 'network.json'), 'utf8')));
const index = JSON.parse(fs.readFileSync(path.join(root, 'station_index.json'), 'utf8'));
const loadPart = (name) => {
  const p = path.join(root, 'stations', name + '.json');
  if (!fs.existsSync(p)) return [];
  return JSON.parse(fs.readFileSync(p, 'utf8')).parts.map((x) => new StationPart(x));
};

function show(from, to) {
  const routes = coarseRoutes(net, index, from, to, { maxRoutes: 2 });
  console.log(`\n=== ${from.station} ${from.exit}号口 -> ${to.station} ${to.exit}号口 : ${routes.length} route(s)`);
  for (const r of routes) {
    const names = new Set();
    for (const leg of r.legs) for (const s of [leg.from, leg.to]) names.add(net.name(s));
    const parts = new Map();
    for (const n of names) parts.set(n, loadPart(n));
    const d = refine(net, index, r, from, to, parts);
    console.log(`  cost ${Math.round(d.totals.total)}s  ride ${Math.round(d.totals.ride)}s  walk o/x/d ${Math.round(d.totals.walkOrigin)}/${Math.round(d.totals.walkXfer)}/${Math.round(d.totals.walkDest)}  wait ${Math.round(d.totals.wait)}s`);
    for (const leg of d.legs) {
      const b = leg.board, a = leg.alight;
      console.log(`   ${leg.lineName} ${leg.from.name} -> ${leg.to.name} (${leg.dir}, ${leg.stopCount} stops, ${Math.round(leg.ride)}s)`);
      if (b && b.modeled) {
        const st = b.path ? b.path.map((i) => b.part.nodes[i].ref).join(' > ') : '';
        console.log(`      board: ${leg.from.name} track ${b.track.dir} door#${b.doorIndex} car ${b.car} (from head) psd~${b.psd} walk ${Math.round(b.walk)}s  [${st}]`);
      }
      if (leg.transfer) console.log(`      transfer at ${leg.transfer.at}: walk ${Math.round(leg.transfer.walk)}s ${leg.transfer.modeled ? leg.transfer.path.map((i) => leg.transfer.part.nodes[i].ref).join(' > ') : '(no model)'}`);
      if (a && a.modeled) {
        const st = a.path ? a.path.map((i) => a.part.nodes[i].ref).join(' > ') : '';
        console.log(`      alight: ${leg.to.name} track ${a.track.dir} door#${a.doorIndex} car ${a.car} psd~${a.psd} walk ${Math.round(a.walk)}s  [${st}]`);
      }
    }
  }
}

show({ station: '上海火车站', exit: '1' }, { station: '人民广场', exit: '5' });
show({ station: '人民广场', exit: '5' }, { station: '上海火车站', exit: '5' });
show({ station: '上海火车站', exit: '3' }, { station: '陆家嘴', exit: '1' });
show({ station: '上海火车站', exit: '5' }, { station: '虹桥火车站', exit: 'A' });

// ride-time cross-check against the official planner (人民广场 -> 虹桥火车站 = 29-31 min)
{
  const r = coarseRoutes(net, index, { station: '人民广场', exit: '1' }, { station: '虹桥火车站', exit: 'A' });
  const ride = r[0].legs.reduce((s, l) => s + l.ride, 0);
  console.log('\n人民广场 -> 虹桥火车站 ride', Math.round(ride / 60), 'min (official planner: 29 min), legs', r[0].legs.map((l) => l.line).join(','));
  if (Math.abs(ride / 60 - 30) > 3) throw new Error('ride time mismatch');
}
console.log('\nOK');
