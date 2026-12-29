// Ad-hoc probe: node tests/probe.mjs "东明路" "1" "马当路" "3"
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
const [a, ae, b, be] = process.argv.slice(2);
const from = { station: a, exit: ae }, to = { station: b, exit: be };
console.log('coarse...');
const routes = coarseRoutes(net, index, from, to, { maxRoutes: 3 });
console.log('routes', routes.length);
for (const r of routes) {
  const names = new Set();
  for (const leg of r.legs) for (const s of [leg.from, leg.to]) names.add(net.name(s));
  const parts = new Map();
  for (const n of names) parts.set(n, loadPart(n));
  console.log('refine', r.legs.map((l) => net.name(l.from) + '-' + net.name(l.to)).join(' '));
  const d = refine(net, index, r, from, to, parts);
  console.log('  cost', Math.round(d.totals.total), 'legs', d.legs.length);
  for (const leg of d.legs) {
    const bd = leg.board, al = leg.alight;
    console.log('   ', leg.lineName, leg.from.name, '->', leg.to.name, leg.dir, leg.stopCount, 'stops',
      '| board', bd && bd.modeled ? `${bd.track.dir} door#${bd.doorIndex} car ${bd.car} walk ${Math.round(bd.walk)}s` : '(no model)',
      '| alight', al && al.modeled ? `${al.track.dir} door#${al.doorIndex} car ${al.car} walk ${Math.round(al.walk)}s` : '(no model)',
      leg.transfer ? `| xfer ${leg.transfer.at} ${Math.round(leg.transfer.walk)}s ${leg.transfer.modeled ? 'modeled' : 'default'}` : '');
  }
}
console.log('done');
