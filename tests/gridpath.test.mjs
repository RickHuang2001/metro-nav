// gridPath must terminate on every station package (regression: Float32 A* loop).
//   node tests/gridpath.test.mjs [station]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { StationPart } from '../app/src/station.js';
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'app', 'data', 'stations');
const only = process.argv[2];
const keep = (n) => ['conn', 'exit', 'door', 'link'].includes(n.t);
let n = 0, bad = 0;
for (const f of fs.readdirSync(root)) {
  if (only && !f.includes(only)) continue;
  const j = JSON.parse(fs.readFileSync(path.join(root, f), 'utf8'));
  const t0 = Date.now();
  let calls = 0, slow = 0;
  for (const p of j.parts.map((x) => new StationPart(x))) {
    // every door / exit / connector end to every connector end and exit of the same level
    const src = p.nodes.filter((x) => x.t === 'door' || x.t === 'exit' || x.t === 'link');
    const dst = p.nodes.filter((x) => x.t === 'conn' || x.t === 'exit' || x.t === 'link');
    for (const a of src) for (const b of dst) {
      if (a.level !== b.level || a === b) continue;
      const t1 = Date.now();
      p.gridPath(a.level, a.x, a.y, b.x, b.y);
      calls++; n++;
      if (Date.now() - t1 > 300) slow++;
    }
  }
  bad += slow;
  console.log(`${f}: ${calls} calls, ${slow} slow, ${Date.now() - t0} ms`);
}
console.log(`gridPath calls ${n}, slow ${bad}`);
