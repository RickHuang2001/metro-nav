// A compiled station part: walking-time closure over its nodes, path
// reconstruction and grid A* for drawing routes.

const INF = 1e9;

function b64ToBytes(b64) {
  if (typeof atob === 'function') {
    const s = atob(b64);
    const u = new Uint8Array(s.length);
    for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i);
    return u;
  }
  return new Uint8Array(Buffer.from(b64, 'base64'));
}

export class StationPart {
  constructor(pkg) {
    this.pkg = pkg;
    this.name = pkg.name;
    this.sid = pkg.sid;
    this.levels = pkg.levels;
    this.levelZ = new Map(pkg.levels.map((l) => [l.id, l.z]));
    this.nodes = pkg.nodes;
    this.n = pkg.nodes.length;
    const w = b64ToBytes(pkg.walk);
    this.walk = new Uint16Array(w.buffer, w.byteOffset, w.byteLength / 2);
    this.exits = pkg.exits;
    this.connectors = pkg.connectors;
    this.tracks = pkg.tracks;
    this.floors = pkg.floors;
    this.pois = pkg.pois || [];
    this.links = pkg.links || [];
    this.gates = pkg.gates || [];
    this.security = pkg.security || [];
    this.blocks = pkg.blocks || [];      // rooms, shafts, columns (3-D only)
    this.grid = null;
    this._closure = null;
    this._stairPenalty = 0;
  }

  // extra seconds added to every staircase (accessible / luggage mode)
  setStairPenalty(sec) {
    if (sec !== this._stairPenalty) { this._stairPenalty = sec; this._closure = null; }
  }

  // All-pairs times (seconds) over nodes, including stairs / lifts.
  closure() {
    if (this._closure) return this._closure;
    const n = this.n;
    const T = new Float32Array(n * n);
    const nx = new Int16Array(n * n).fill(-1);
    for (let i = 0; i < n; i++) {
      for (let j = 0; j < n; j++) {
        const v = this.walk[i * n + j];
        T[i * n + j] = v >= 65535 ? INF : v;
        nx[i * n + j] = v >= 65535 ? -1 : j;
      }
    }
    for (const c of this.connectors) {
      const pen = c.type === 'stairs' ? this._stairPenalty : 0;
      const dn = c.t_dn + pen, up = c.t_up + pen;
      // a one-way escalator cannot be ridden against its direction
      const dir = c.dir || '';
      if (dir !== 'up' && dn < T[c.u * n + c.l]) { T[c.u * n + c.l] = dn; nx[c.u * n + c.l] = c.l; }
      if (dir !== 'down' && up < T[c.l * n + c.u]) { T[c.l * n + c.u] = up; nx[c.l * n + c.u] = c.u; }
    }
    for (let k = 0; k < n; k++) {
      const kn = k * n;
      for (let i = 0; i < n; i++) {
        const ik = T[i * n + k];
        if (ik >= INF) continue;
        const row = i * n;
        for (let j = 0; j < n; j++) {
          const v = ik + T[kn + j];
          if (v < T[row + j]) { T[row + j] = v; nx[row + j] = nx[row + k]; }
        }
      }
    }
    this._closure = { T, nx };
    return this._closure;
  }

  time(a, b) { return this.closure().T[a * this.n + b]; }

  // Node sequence a -> b (a, b included).
  pathNodes(a, b) {
    const { T, nx } = this.closure();
    if (T[a * this.n + b] >= INF) return null;
    const out = [a];
    let cur = a;
    const n = this.n;
    for (let guard = 0; guard < 4 * n && cur !== b; guard++) {
      cur = nx[cur * n + b];
      if (cur < 0) return null;
      out.push(cur);
    }
    return out;
  }

  // ---- nav grid (station frame) ------------------------------------------------
  gridFor(levelId) {
    if (!this.grid) this.grid = new Map();
    if (this.grid.has(levelId)) return this.grid.get(levelId);
    const g = this.pkg.grid;
    const lv = g.levels.find((l) => l.level === levelId);
    if (!lv) return null;
    const w = g.w, h = g.h;
    const bits = b64ToBytes(lv.bits);
    const slow = b64ToBytes(lv.slow);
    const walk = new Uint8Array(w * h);
    const sl = new Uint8Array(w * h);
    // rows are packed to whole bytes (np.packbits along x): row y starts at bit y * stride
    const stride = Math.ceil(w / 8) * 8;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = y * stride + x;
        walk[y * w + x] = (bits[i >> 3] >> (7 - (i & 7))) & 1;
        sl[y * w + x] = (slow[i >> 3] >> (7 - (i & 7))) & 1;
      }
    }
    const o = { w, h, cell: g.cell, x0: g.x0, y0: g.y0, walk, slow: sl };
    this.grid.set(levelId, o);
    return o;
  }

  cellOf(levelId, x, y) {
    const g = this.gridFor(levelId);
    if (!g) return -1;
    const cx = Math.floor((x - g.x0) / g.cell), cy = Math.floor((y - g.y0) / g.cell);
    if (cx < 0 || cy < 0 || cx >= g.w || cy >= g.h) return -1;
    return cy * g.w + cx;
  }

  // A* on the level grid between two points (metres). Returns [[x,y],...] or null.
  gridPath(levelId, ax, ay, bx, by) {
    const g = this.gridFor(levelId);
    if (!g) return null;
    let s = this.cellOf(levelId, ax, ay), t = this.cellOf(levelId, bx, by);
    if (s < 0 || t < 0) return null;
    if (!g.walk[s]) s = this._nearestWalk(g, s);
    if (!g.walk[t]) t = this._nearestWalk(g, t);
    if (s < 0 || t < 0) return null;
    const { w, h, cell } = g;
    const N = w * h;
    // Float64 + a closed set: with Float32 the stored cost can round up, so a
    // neighbour looks "improvable" again and again and A* never terminates
    const dist = new Float64Array(N).fill(Infinity);
    const prev = new Int32Array(N).fill(-1);
    const closed = new Uint8Array(N);
    const tx = t % w, ty = (t / w) | 0;
    const heur = (i) => {
      const dx = Math.abs((i % w) - tx), dy = Math.abs(((i / w) | 0) - ty);
      return (Math.max(dx, dy) + 0.4142 * Math.min(dx, dy)) * cell;
    };
    // simple binary heap of [f, idx]
    const hk = [], hv = [];
    const push = (k, v) => {
      let i = hk.length; hk.push(k); hv.push(v);
      while (i > 0) { const p = (i - 1) >> 1; if (hk[p] <= k) break; hk[i] = hk[p]; hv[i] = hv[p]; i = p; }
      hk[i] = k; hv[i] = v;
    };
    const pop = () => {
      const top = hv[0]; const lk = hk.pop(), lv = hv.pop(); const n = hk.length;
      if (n > 0) {
        let i = 0;
        for (;;) { let c = 2 * i + 1; if (c >= n) break; if (c + 1 < n && hk[c + 1] < hk[c]) c++; if (hk[c] >= lk) break; hk[i] = hk[c]; hv[i] = hv[c]; i = c; }
        hk[i] = lk; hv[i] = lv;
      }
      return top;
    };
    dist[s] = 0; push(heur(s), s);
    const D = [[1, 0, 1], [-1, 0, 1], [0, 1, 1], [0, -1, 1], [1, 1, 1.4142], [1, -1, 1.4142], [-1, 1, 1.4142], [-1, -1, 1.4142]];
    while (hk.length) {
      const cur = pop();
      if (closed[cur]) continue;
      closed[cur] = 1;
      if (cur === t) break;
      const cx = cur % w, cy = (cur / w) | 0;
      for (const [dx, dy, d] of D) {
        const nx = cx + dx, ny = cy + dy;
        if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
        const ni = ny * w + nx;
        if (!g.walk[ni]) continue;
        if (d > 1 && (!g.walk[cy * w + nx] || !g.walk[ny * w + cx])) continue;
        const c = d * cell * (g.slow[ni] ? 2.2 : 1);
        const nd = dist[cur] + c;
        if (nd < dist[ni]) { dist[ni] = nd; prev[ni] = cur; push(nd + heur(ni), ni); }
      }
    }
    if (dist[t] === Infinity) return null;
    const pts = [];
    for (let c = t; c >= 0; c = prev[c]) {
      pts.push([g.x0 + ((c % w) + 0.5) * cell, g.y0 + (((c / w) | 0) + 0.5) * cell]);
      if (c === s) break;
    }
    pts.reverse();
    pts[0] = [ax, ay]; pts[pts.length - 1] = [bx, by];
    return simplify(pts, cell * 0.6);
  }

  _nearestWalk(g, i) {
    const { w, h } = g;
    const cx = i % w, cy = (i / w) | 0;
    for (let r = 1; r < 40; r++) {
      let best = -1, bd = 1e9;
      for (let y = cy - r; y <= cy + r; y++) {
        for (let x = cx - r; x <= cx + r; x++) {
          if (x < 0 || y < 0 || x >= w || y >= h) continue;
          if (Math.max(Math.abs(x - cx), Math.abs(y - cy)) !== r) continue;
          const j = y * w + x;
          if (!g.walk[j]) continue;
          const d = (x - cx) * (x - cx) + (y - cy) * (y - cy);
          if (d < bd) { bd = d; best = j; }
        }
      }
      if (best >= 0) return best;
    }
    return -1;
  }
}

function simplify(pts, tol) {
  if (pts.length <= 2) return pts;
  const keep = new Uint8Array(pts.length);
  keep[0] = keep[pts.length - 1] = 1;
  const stack = [[0, pts.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop();
    let md = 0, mi = -1;
    const [ax, ay] = pts[a], [bx, by] = pts[b];
    const dx = bx - ax, dy = by - ay, L = Math.hypot(dx, dy) || 1;
    for (let i = a + 1; i < b; i++) {
      const d = Math.abs((pts[i][0] - ax) * dy - (pts[i][1] - ay) * dx) / L;
      if (d > md) { md = d; mi = i; }
    }
    if (md > tol && mi > 0) { keep[mi] = 1; stack.push([a, mi], [mi, b]); }
  }
  return pts.filter((_, i) => keep[i]);
}
