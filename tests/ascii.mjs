// ASCII map of one level of a compiled station part (1 cell = 0.5 m, printed 1 m per char).
//   node tests/ascii.mjs <station> <sid> <level>
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { StationPart } from '../app/src/station.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'app', 'data', 'stations');
const [name, sid, level] = process.argv.slice(2);
const j = JSON.parse(fs.readFileSync(path.join(root, name + '.json'), 'utf8'));
const p = new StationPart(j.parts.find((x) => x.sid === sid));
const g = p.gridFor(level);
const marks = new Map();   // "x,y" -> char
const put = (x, y, ch) => marks.set(`${Math.floor((x - g.x0) / g.cell / 2)},${Math.floor((y - g.y0) / g.cell / 2)}`, ch);
for (const t of p.tracks.filter((t) => t.level === level)) {
  const n = 60;
  for (let i = 0; i <= n; i++) {
    const f = i / n;
    put(t.ax + (t.bx - t.ax) * f, t.ay + (t.by - t.ay) * f, t.id.endsWith('T1') ? '1' : '2');
  }
}
for (const c of p.connectors) {
  if (c.upper === level) put(c.ux, c.uy, 'u');
  if (c.lower === level) put(c.lx, c.ly, 'v');
}
for (const e of p.exits) if (e.level === level) put(e.x, e.y, 'E');
for (const t of p.tracks.filter((t) => t.level === level)) {
  t.doors.forEach((d, k) => { if (d.node != null) { const n = p.nodes[d.node]; put(n.x, n.y, 'd'); } });
}
const W = Math.ceil(g.w / 2), H = Math.ceil(g.h / 2);
const rows = [];
for (let y = 0; y < H; y++) {
  let s = '';
  for (let x = 0; x < W; x++) {
    const m = marks.get(`${x},${y}`);
    if (m) { s += m; continue; }
    let w = 0;
    for (const [dx, dy] of [[0, 0], [1, 0], [0, 1], [1, 1]]) {
      const cx = x * 2 + dx, cy = y * 2 + dy;
      if (cx < g.w && cy < g.h && g.walk[cy * g.w + cx]) w++;
    }
    s += w === 4 ? '#' : w > 0 ? '+' : '.';
  }
  rows.push(s);
}
// trim empty rows / columns
const used = rows.map((r, i) => [i, r]).filter(([, r]) => /[^.]/.test(r));
const y0 = used[0][0], y1 = used[used.length - 1][0];
let x0 = W, x1 = 0;
for (const [, r] of used) { const a = r.search(/[^.]/); const b = r.length - 1 - [...r].reverse().join('').search(/[^.]/); x0 = Math.min(x0, a); x1 = Math.max(x1, b); }
console.log(`${name} ${sid} ${level}: x ${g.x0 + x0 * 1}..${g.x0 + x1 * 1} m, y ${g.y0 + y0}..${g.y0 + y1} m  (1 char = 1 m; # walkable, + edge, 1/2 track, d door, v/u connector end, E exit)`);
for (let y = y0; y <= y1; y++) console.log(String(Math.round(g.y0 + y)).padStart(5) + ' ' + rows[y].slice(x0, x1 + 1));
