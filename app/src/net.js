// Network graph: stops, ride edges, transfers, direction ("towards") logic.

export class Net {
  constructor(data) {
    this.data = data;
    this.stops = data.stops;
    this.lines = data.lines;
    this.adj = new Map();
    for (const [a, b, t] of data.edges) {
      if (!this.adj.has(a)) this.adj.set(a, []);
      if (!this.adj.has(b)) this.adj.set(b, []);
      this.adj.get(a).push({ to: b, t });
      this.adj.get(b).push({ to: a, t });
    }
    this.stationByName = new Map(data.stations.map((s) => [s.name, s]));
    this.sidsByName = new Map();
    for (const s of data.stations) this.sidsByName.set(s.name, s.sids);
  }

  name(sid) { return this.stops[sid].name; }
  line(sid) { return this.stops[sid].line; }
  idx(sid) { return this.stops[sid].idx; }

  // Line-end stops reachable from `from` without passing `avoid`.
  // Returns { ends: [sid...], loop: bool }.
  endsBeyond(from, avoid) {
    const seen = new Set([from]);
    const q = [from];
    const ends = [];
    while (q.length) {
      const s = q.pop();
      const nb = this.adj.get(s) || [];
      if (nb.length <= 1 && s !== from) { ends.push(s); continue; }
      if (nb.length <= 1 && s === from) { ends.push(s); continue; }
      for (const e of nb) {
        if (e.to === avoid || seen.has(e.to)) continue;
        seen.add(e.to);
        q.push(e.to);
      }
    }
    return { ends, loop: ends.length === 0 };
  }

  // Human label of the direction of a ride a -> b, e.g. "往莘庄" / "内圈".
  directionLabel(a, b) {
    const info = this.endsBeyond(b, a);
    if (info.loop) return (this.idx(b) > this.idx(a) ? 1 : -1) === 1 ? '内圈' : '外圈';
    const names = info.ends.map((s) => this.name(s));
    return '往' + names.join(' / ');
  }

  // Does a track label (from a drawing, e.g. "往莘庄") match the ride a -> b?
  trackMatches(track, a, b) {
    const dir = (track.dir || '').replace(/\s+/g, '');
    if (!dir) return false;
    const info = this.endsBeyond(b, a);
    if (info.loop) {
      const want = (this.idx(b) > this.idx(a) ? 1 : -1) === 1 ? '内圈' : '外圈';
      return dir.includes(want) || (want === '内圈' ? dir.includes('外圈') === false && dir.includes('逆') : dir.includes('顺'));
    }
    for (const e of info.ends) {
      const n = this.name(e);
      if (dir.includes(n)) return true;
      // terminus names may be abbreviated on drawings (e.g. "往浦东机场")
      if (n.length >= 3 && dir.includes(n.slice(0, 2)) && dir.includes(n.slice(-2))) return true;
    }
    return false;
  }
}

// Minimal binary heap for Dijkstra.
export class Heap {
  constructor() { this.k = []; this.v = []; }
  get size() { return this.k.length; }
  push(key, val) {
    const k = this.k, v = this.v;
    let i = k.length;
    k.push(key); v.push(val);
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (k[p] <= key) break;
      k[i] = k[p]; v[i] = v[p];
      i = p;
    }
    k[i] = key; v[i] = val;
  }
  pop() {
    const k = this.k, v = this.v;
    const topV = v[0];
    const lastK = k.pop(), lastV = v.pop();
    const n = k.length;
    if (n > 0) {
      let i = 0;
      for (;;) {
        let c = 2 * i + 1;
        if (c >= n) break;
        if (c + 1 < n && k[c + 1] < k[c]) c++;
        if (k[c] >= lastK) break;
        k[i] = k[c]; v[i] = v[c];
        i = c;
      }
      k[i] = lastK; v[i] = lastV;
    }
    return topV;
  }
}
