// Which connectors does a route use?  node tests/probe2.mjs <from> <exit> <to> <exit>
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
const names = new Set(); for (const l of r.legs) { names.add(net.name(l.from)); names.add(net.name(l.to)); }
const parts = new Map(); for (const n of names) parts.set(n, loadPart(n));
const d = refine(net, index, r, from, to, parts);
const show = (p, pathNodes) => (pathNodes || []).map((i) => { const n = p.nodes[i]; if (n.t !== 'conn') return n.ref; const c = p.connectors.find((x) => x.id === n.ref.replace(/:[ul]$/, '')); return `${c.id}:${c.type}${c.dir ? '(' + c.dir + ')' : ''}${n.ref.endsWith(':u') ? '^' : 'v'}`; }).join(' > ');
for (const leg of d.legs) {
  if (leg.board && leg.board.modeled) console.log('board', leg.from.name, leg.board.track.dir, 'door', leg.board.doorIndex, 'walk', Math.round(leg.board.walk), '|', show(leg.board.part, leg.board.path));
  if (leg.transfer && leg.transfer.modeled) console.log('xfer ', leg.transfer.at, Math.round(leg.transfer.walk), '|', show(leg.transfer.part, leg.transfer.path));
  if (leg.alight && leg.alight.modeled) console.log('alight', leg.to.name, leg.alight.track.dir, 'door', leg.alight.doorIndex, 'walk', Math.round(leg.alight.walk), '|', show(leg.alight.part, leg.alight.path));
}
