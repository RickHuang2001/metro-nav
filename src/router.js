// Two-phase routing:
//   1. coarse: Dijkstra over stops (state = stop + previous stop) with
//      precomputed station walking times (station_index.json)
//   2. fine:   door-level dynamic programme on the chosen route using the
//      compiled station packages (which car / door to stand at)

import { Heap } from './net.js';

export const DEFAULTS = {
  board: 90,        // s, no model: entrance -> platform
  alight: 90,       // s, no model: platform -> exit
  xfer: 180,        // s, no model: platform -> platform
  xferOut: 420,     // s, out-of-station transfer
  xferPenalty: 45,  // s, extra reluctance to change trains
  originWeight: 0.02, // weight of the walk before boarding (the wait can be used for it)
  destWeight: 20,     // the last train's car must be the one nearest the destination exit
  door1AtHead: true,  // platform door numbering runs from the head of the train
  security: 20,     // s, queueing at the security check (estimated)
  gate: 5,          // s, passing a fare gate (estimated)
};

const key = (sid, via) => sid + '|' + (via || '');
const edgeKey = (a, via, b) => key(a, via) + '>' + b;

function tracksOfSid(entry, sid) {
  if (!entry) return [];
  const out = [];
  for (const p of entry.parts) for (const t of p.tracks) if (t.sid === sid) out.push(t);
  return out;
}

function isOut(net, name, la, lb) {
  const st = net.stationByName.get(name);
  return !!(st && st.transfers && st.transfers.some(([a, b]) => a === la && b === lb));
}

function xferCost(net, index, name, a, via, b) {
  const entry = index[name];
  const la = net.line(a), lb = net.line(b);
  const fallback = isOut(net, name, la, lb) ? DEFAULTS.xferOut : DEFAULTS.xfer;
  const arr = tracksOfSid(entry, a).filter((t) => !via || net.trackMatches(t, via, a));
  const dep = tracksOfSid(entry, b);
  if (!arr.length || !dep.length) return { t: fallback, modeled: false };
  let best = Infinity;
  for (const ta of arr) {
    for (const td of dep) {
      const x = entry.xfer[ta.id + '>' + td.id];
      if (x && x[0] < best) best = x[0];
    }
  }
  return best < Infinity ? { t: best, modeled: true } : { t: fallback, modeled: false };
}

function exitCost(net, index, name, sid, exitId, other, exitToOther) {
  // walking time between `exitId` and the platform of `sid` used for the ride
  // between `sid` and `other` (exitToOther = true: boarding at sid)
  const entry = index[name];
  const fallback = exitToOther ? DEFAULTS.board : DEFAULTS.alight;
  if (!entry) return { t: fallback, modeled: false };
  const tr = tracksOfSid(entry, sid).filter((t) =>
    !other || (exitToOther ? net.trackMatches(t, sid, other) : net.trackMatches(t, other, sid)));
  const rows = exitId ? (entry.exitwalk[exitId] ? [entry.exitwalk[exitId]] : []) : Object.values(entry.exitwalk);
  if (!rows.length) return { t: fallback, modeled: false };
  let best = Infinity;
  for (const row of rows) {
    for (const t of tr) {
      const v = row[t.id];
      if (v && v[0] < best) best = v[0];
    }
  }
  return best < Infinity ? { t: best, modeled: true } : { t: fallback, modeled: false };
}

// Walking between two different drawings (parts) of one station through the
// transfer passages ("link" nodes). Returns null when either part has none.
function crossTime(A, na, B, nb) {
  if (!A.links.length || !B.links.length) return Infinity;
  let best = Infinity;
  for (const la of A.links) {
    const va = A.time(na, la.node);
    if (!(va < Infinity)) continue;
    for (const lb of B.links) {
      if (la.key && lb.key && la.key !== lb.key) continue;      // two ends of the same passage only
      const v = va + la.est_s + lb.est_s + B.time(lb.node, nb);
      if (v < best) best = v;
    }
  }
  return best;
}

function crossDetail(A, na, B, nb) {
  if (!A.links.length || !B.links.length) return null;
  let best = null;
  for (const la of A.links) {
    for (const lb of B.links) {
      if (la.key && lb.key && la.key !== lb.key) continue;
      const v = A.time(na, la.node) + la.est_s + lb.est_s + B.time(lb.node, nb);
      if (!(v < Infinity) || (best && best.time <= v)) continue;
      best = { time: v, la, lb, pathA: A.pathNodes(na, la.node), pathB: B.pathNodes(lb.node, nb) };
    }
  }
  return best;
}

// Walking time between a node and a door (or between two doors). A door may
// have platforms on both sides (node / node2): use whichever is closer.
function dTime(part, fromNode, door, toNode) {
  let best = Infinity;
  for (const s of [door.node, door.node2]) {
    if (s === null || s === undefined) continue;
    const v = (fromNode === null ? 0 : part.time(fromNode, s)) + (toNode === null ? 0 : part.time(s, toNode));
    if (v < best) best = v;
  }
  return best;
}

function dSide(part, fromNode, door, toNode) {
  // like dTime but also returns the platform side used
  let best = Infinity, side = door.node;
  for (const s of [door.node, door.node2]) {
    if (s === null || s === undefined) continue;
    const v = (fromNode === null ? 0 : part.time(fromNode, s)) + (toNode === null ? 0 : part.time(s, toNode));
    if (v < best) { best = v; side = s; }
  }
  return { time: best, side };
}

// ---- fare gates and security checks --------------------------------------
// Entering the paid area: walk to the security check in front of a gate array
// (when the station has one) and through the gates.  Leaving: through the gates.
export function gateEntry(part, aNode) {
  if (!part.gates || !part.gates.length) return null;
  const lv = part.nodes[aNode].level;
  let best = null;
  for (const g of part.gates) {
    if (part.nodes[g.node].level !== lv) continue;
    const sec = (part.security || []).find((s) => s.gate === g.id && part.nodes[s.node].level === lv);
    let t, path;
    if (sec) {
      const t1 = part.time(aNode, sec.node), t2 = part.time(sec.node, g.node);
      if (!(t1 < Infinity) || !(t2 < Infinity)) continue;
      t = t1 + DEFAULTS.security + t2;
      path = [...part.pathNodes(aNode, sec.node), ...part.pathNodes(sec.node, g.node).slice(1)];
    } else {
      t = part.time(aNode, g.node);
      if (!(t < Infinity)) continue;
      path = part.pathNodes(aNode, g.node);
    }
    t += DEFAULTS.gate;
    if (!best || t < best.time) best = { time: t, node: g.node, gate: g, sec: sec || null, path };
  }
  return best;
}
export function gateExit(part, bNode) {
  if (!part.gates || !part.gates.length) return null;
  const lv = part.nodes[bNode].level;
  let best = null;
  for (const g of part.gates) {
    if (part.nodes[g.node].level !== lv) continue;
    const t = part.time(g.node, bNode);
    if (!(t < Infinity)) continue;
    if (!best || t + DEFAULTS.gate < best.time) best = { time: t + DEFAULTS.gate, node: g.node, gate: g, sec: null, path: part.pathNodes(g.node, bNode) };
  }
  return best;
}
export function inTime(part, aNode, door) {
  const g = gateEntry(part, aNode);
  return g ? g.time + dTime(part, g.node, door, null) : dTime(part, aNode, door, null);
}
export function outTime(part, door, bNode) {
  const g = gateExit(part, bNode);
  return g ? dTime(part, null, door, g.node) + g.time : dTime(part, null, door, bNode);
}
function crossInTime(A, aNode, B, door) {
  const g = gateEntry(A, aNode);
  return g ? g.time + crossTime(A, g.node, B, door.node) : crossTime(A, aNode, B, door.node);
}
function crossOutTime(A, door, B, bNode) {
  const g = gateExit(B, bNode);
  return g ? crossTime(A, door.node, B, g.node) + g.time : crossTime(A, door.node, B, bNode);
}

function headway(net, sid) {
  const l = net.lines[String(net.line(sid))];
  return l ? l.headway_s : 240;
}

// ------------------------------------------------------------------ coarse
export function coarseRoutes(net, index, from, to, opts = {}) {
  const maxRoutes = opts.maxRoutes || 3;
  // route variants: default, strongly preferring fewer changes, and one that
  // also avoids the lines of the best route
  const variants = [
    { xferPenalty: DEFAULTS.xferPenalty },
    { xferPenalty: 900 },
    { xferPenalty: DEFAULTS.xferPenalty, avoidLines: true },
  ];
  const found = [];
  for (const v of variants) {
    if (found.length >= maxRoutes) break;
    const res = dijkstra(net, index, from, to, v, found);
    if (!res) continue;
    const sig = res.legs.map((l) => l.line + ':' + l.from + '>' + l.to).join('|');
    if (!found.some((r) => r.sig === sig)) found.push({ ...res, sig });
  }
  found.sort((a, b) => a.cost - b.cost);
  return found.slice(0, maxRoutes);
}

function dijkstra(net, index, from, to, variant, previous) {
  const xferPenalty = variant.xferPenalty;
  const avoid = new Set();
  if (variant.avoidLines) for (const r of previous) for (const l of r.legs) avoid.add(l.line);
  const fromName = from.station, toName = to.station;
  const fromSids = net.sidsByName.get(fromName) || [];
  const toSids = new Set(net.sidsByName.get(toName) || []);
  if (!fromSids.length || !toSids.size) return null;
  const heap = new Heap();
  const dist = new Map();
  const parent = new Map();
  const push = (k, c, par, info) => {
    const cur = dist.get(k);
    if (cur !== undefined && cur <= c) return;
    dist.set(k, c);
    parent.set(k, { par, info });
    heap.push(c, k);
  };
  for (const a of fromSids) {
    for (const e of net.adj.get(a) || []) {
      const bc = exitCost(net, index, fromName, a, from.exit, e.to, true);
      const c = bc.t * DEFAULTS.originWeight + headway(net, a) / 2 + e.t;
      push(key(e.to, a), c, null, { type: 'board', a, exit: from.exit, modeled: bc.modeled, t: e.t });
    }
  }
  let goal = null;
  while (heap.size) {
    const k = heap.pop();
    const c = dist.get(k);
    const [sid, via] = k.split('|');
    if (toSids.has(sid)) {
      const ac = exitCost(net, index, toName, sid, to.exit, via || '', false);
      const total = c + ac.t;
      if (!goal || total < goal.cost) goal = { cost: total, k, alight: ac };
      // a destination stop is terminal
      continue;
    }
    // ride on
    for (const e of net.adj.get(sid) || []) {
      if (e.to === via) continue;
      const nk = key(e.to, sid);
      const pen = avoid.has(net.line(e.to)) ? 0.5 : 0;
      push(nk, c + e.t * (1 + pen), k, { type: 'ride', t: e.t });
    }
    // change lines at this station
    const name = net.name(sid);
    for (const b of net.sidsByName.get(name) || []) {
      if (b === sid) continue;
      const xc = xferCost(net, index, name, sid, via || null, b);
      const pen = avoid.has(net.line(b)) ? 0.5 : 0;
      const nk = key(b, '');
      push(nk, c + (xc.t + headway(net, b) / 2 + xferPenalty) * (1 + pen), k,
        { type: 'xfer', a: sid, b, t: xc.t, modeled: xc.modeled });
    }
  }
  if (!goal) return null;
  // rebuild
  const steps = [];
  let k = goal.k;
  for (;;) {
    const p = parent.get(k);
    steps.push({ k, ...p.info });
    if (!p.par) break;
    k = p.par;
  }
  steps.reverse();
  const legs = [];
  for (const s of steps) {
    if (s.type === 'board') {
      legs.push({ line: net.line(s.a), from: s.a, to: s.k.split('|')[0], stops: [s.a, s.k.split('|')[0]], ride: s.t });
    } else if (s.type === 'ride') {
      const leg = legs[legs.length - 1];
      const to = s.k.split('|')[0];
      leg.stops.push(to);
      leg.to = to;
      leg.ride += s.t;
    } else if (s.type === 'xfer') {
      legs.push({ line: net.line(s.b), from: s.b, to: s.b, stops: [s.b], ride: 0, xferFrom: s.a, xferWalk: s.t, xferModeled: s.modeled });
    }
  }
  return { cost: goal.cost, legs, alightModeled: goal.alight.modeled };
}

// -------------------------------------------------------------------- fine
// parts: Map(stationName -> [StationPart, ...]) for the stations on the route.
// A leg is "modelled" on the boarding side and/or the alighting side; the
// door index k of a leg is shared by both sides (same train, same door).
export function refine(net, index, route, from, to, parts) {
  const legs = route.legs;
  const partOf = (name, sid) => (parts.get(name) || []).find((p) => p.tracks.some((t) => t.sid === sid)) || null;
  const info = legs.map((leg) => {
    const fromName = net.name(leg.from), toName = net.name(leg.to);
    const pb = partOf(fromName, leg.from), pa = partOf(toName, leg.to);
    const bt = pb ? pb.tracks.filter((t) => t.sid === leg.from && net.trackMatches(t, leg.from, leg.to)) : [];
    const at = pa ? pa.tracks.filter((t) => t.sid === leg.to && net.trackMatches(t, leg.from, leg.to)) : [];
    return { leg, fromName, toName, dir: net.directionLabel(leg.from, leg.to), pb, pa, bt, at,
      xferWalk: leg.xferWalk !== undefined ? leg.xferWalk : DEFAULTS.xfer };
  });
  const INF = Infinity;
  const exitCands = (name, part, want) => {
    let all = [];
    for (const p of parts.get(name) || []) for (const e of p.exits) all.push({ p, e });
    if (want) {
      const f = all.filter((c) => String(c.e.id) === String(want));
      if (f.length) return f;
    }
    return all;
  };
  const layers = [];
  let prev = null;
  for (let i = 0; i < info.length; i++) {
    const L = info[i];
    const states = [];
    const bis = L.bt.length ? L.bt.map((_, j) => j) : [-1];
    const ais = L.at.length ? L.at.map((_, j) => j) : [-1];
    for (const bi of bis) {
      for (const ai of ais) {
        // k = train door number - 1 (same door at both ends of the ride);
        // doors that do not open onto a platform are not usable
        let nd = 1;
        if (bi >= 0 && ai >= 0) nd = Math.min(L.bt[bi].doors.length, L.at[ai].doors.length);
        else if (bi >= 0) nd = L.bt[bi].doors.length;
        else if (ai >= 0) nd = L.at[ai].doors.length;
        const usable = (k) => (bi < 0 || L.bt[bi].doors[k].node != null) && (ai < 0 || L.at[ai].doors[k].node != null);
        const ks = bi < 0 && ai < 0 ? [-1] : Array.from({ length: nd }, (_, k) => k).filter(usable);
        for (const k of ks) {
          let c = 0, back = null, fromExit = null, toExit = null, fromPart = null, toPart = null;
          if (i === 0) {
            if (bi >= 0) {
              let cands = exitCands(L.fromName, L.pb, from.exit);
              let bv = INF;
              for (const cd of cands) {
                const v = cd.p === L.pb ? inTime(L.pb, cd.e.node, L.bt[bi].doors[k])
                  : crossInTime(cd.p, cd.e.node, L.pb, L.bt[bi].doors[k]);
                if (v < bv) { bv = v; fromExit = cd.e; fromPart = cd.p; }
              }
              c = bv < INF ? bv * DEFAULTS.originWeight : DEFAULTS.board * DEFAULTS.originWeight;
            } else c = DEFAULTS.board * DEFAULTS.originWeight;
          } else if (bi >= 0) {
            // cost so far + the walk between the previous train's door and this
            // train's door; the coarse estimate is only a fallback when no pair
            // of doors can be connected inside the station
            const P = info[i - 1];
            let best = INF;
            for (const p of prev) {
              if (p.ai < 0) continue;
              const v = P.pa === L.pb
                ? dTime(L.pb, P.at[p.ai].doors[p.k], L.bt[bi].doors[k], null)
                : crossTime(P.pa, P.at[p.ai].doors[p.k].node, L.pb, L.bt[bi].doors[k].node);
              if (v < INF && p.cost + v < best) { best = p.cost + v; back = p; }
            }
            if (!back) {
              for (const p of prev) {
                if (p.cost + P.xferWalk < best) { best = p.cost + P.xferWalk; back = p; }
              }
            }
            c = best;
          } else {
            // boarding side unmodelled: no choice here, keep the best so far
            let bp = prev[0];
            for (const p of prev) if (p.cost < bp.cost) bp = p;
            c = bp.cost + L.xferWalk;
            back = bp;
          }
          if (i === info.length - 1) {
            if (ai >= 0) {
              const cands = exitCands(L.toName, L.pa, to.exit);
              let bv = INF;
              for (const cd of cands) {
                const v = cd.p === L.pa ? outTime(L.pa, L.at[ai].doors[k], cd.e.node)
                  : crossOutTime(L.pa, L.at[ai].doors[k], cd.p, cd.e.node);
                if (v < bv) { bv = v; toExit = cd.e; toPart = cd.p; }
              }
              c += (bv < INF ? bv : DEFAULTS.alight) * DEFAULTS.destWeight;
            } else c += DEFAULTS.alight * DEFAULTS.destWeight;
          }
          if (c < INF) states.push({ i, bi, ai, k, cost: c, back, fromExit, toExit, fromPart, toPart });
        }
      }
    }
    if (!states.length) {
      let bp = prev ? prev[0] : null;
      if (prev) for (const p of prev) if (p.cost < bp.cost) bp = p;
      states.push({ i, bi: -1, ai: -1, k: -1, cost: (bp ? bp.cost : 0) + (i === 0 ? DEFAULTS.board * DEFAULTS.originWeight : L.xferWalk),
        back: bp, unmodeled: true });
    }
    layers.push(states);
    prev = states;
  }
  let best = layers[layers.length - 1][0];
  for (const s of layers[layers.length - 1]) if (s.cost < best.cost) best = s;
  const chosen = [];
  for (let s = best; s; s = s.back) chosen.push(s);
  chosen.reverse();

  // ---- assemble the answer
  const out = { from: { station: from.station, exit: from.exit }, to: { station: to.station, exit: to.exit }, legs: [] };
  let ride = 0, walkOrigin = 0, walkXfer = 0, walkDest = 0, wait = 0;
  const doorInfo = (track, k) => {
    const d = track.doors[k];
    const n = track.doors.length;
    return { track, doorIndex: k, car: d.car_head, carTail: d.car_tail, doorInCar: d.door_in_car,
      psd: DEFAULTS.door1AtHead ? n - d.k + 1 : d.k, door: d, doors: n };
  };
  for (let i = 0; i < info.length; i++) {
    const L = info[i];
    const st = chosen[i] || { bi: -1, ai: -1, k: -1 };
    const lineInfo = net.lines[String(L.leg.line)] || {};
    const o = {
      line: L.leg.line, lineName: lineInfo.name || L.leg.line + '号线', color: lineInfo.color || '#888',
      from: { name: L.fromName, sid: L.leg.from }, to: { name: L.toName, sid: L.leg.to },
      dir: L.dir, stops: L.leg.stops.map((s) => net.name(s)), stopCount: L.leg.stops.length - 1,
      ride: L.leg.ride, board: null, alight: null, transfer: null,
    };
    ride += L.leg.ride;
    wait += headway(net, L.leg.from) / 2;
    if (st.bi >= 0) {
      o.board = { modeled: true, part: L.pb, ...doorInfo(L.bt[st.bi], st.k), walk: 0, path: null, exit: null };
      if (i === 0) {
        const e = st.fromExit || null;
        o.board.exit = e;
        if (e && st.fromPart === L.pb) {
          const g = gateEntry(L.pb, e.node);
          if (g) {
            const ds = dSide(L.pb, g.node, o.board.door, null);
            o.board.walk = g.time + ds.time;
            o.board.path = [...g.path, ...L.pb.pathNodes(g.node, ds.side).slice(1)];
            o.board.sideNode = ds.side;
            o.board.gate = g.gate;
            o.board.security = g.sec;
          } else {
            const ds = dSide(L.pb, e.node, o.board.door, null);
            o.board.walk = ds.time;
            o.board.path = L.pb.pathNodes(e.node, ds.side);
            o.board.sideNode = ds.side;
          }
        } else if (e) {
          const g = gateEntry(st.fromPart, e.node);
          const d = crossDetail(st.fromPart, g ? g.node : e.node, L.pb, o.board.door.node);
          if (d) {
            const pathA = g ? [...g.path, ...d.pathA.slice(1)] : d.pathA;
            o.board.cross = { la: d.la, lb: d.lb, pathA, pathB: d.pathB, time: (g ? g.time : 0) + d.time };
            o.board.fromPart = st.fromPart;
            o.board.walk = o.board.cross.time;
            o.board.path = d.pathB;
            o.board.gate = g ? g.gate : null;
            o.board.security = g ? g.sec : null;
          } else o.board.walk = DEFAULTS.board;
        } else o.board.walk = DEFAULTS.board;
        walkOrigin += o.board.walk;
      } else {
        const P = info[i - 1], pc = chosen[i - 1];
        const samePart = pc.ai >= 0 && P.pa === L.pb;
        const fromDoor = pc.ai >= 0 ? P.at[pc.ai].doors[pc.k] : null;
        o.transfer = {
          at: L.fromName, modeled: samePart, part: L.pb,
          walk: L.xferWalk,
          fromTrack: pc.ai >= 0 ? P.at[pc.ai] : null, fromPart: pc.ai >= 0 ? P.pa : null, fromDoor,
          toTrack: o.board.track, toDoor: o.board.door,
          path: null,
        };
        if (samePart) {
          const ds = dSide(L.pb, fromDoor, o.board.door, null);
          o.transfer.walk = ds.time;
          o.transfer.path = L.pb.pathNodes(ds.side, o.board.door.node);
          o.transfer.sideNode = ds.side;
        } else if (fromDoor) {
          const d = crossDetail(P.pa, fromDoor.node, L.pb, o.board.door.node);
          if (d) { o.transfer.modeled = true; o.transfer.cross = d; o.transfer.walk = d.time; o.transfer.path = d.pathB; }
        }
        walkXfer += o.transfer.walk;
      }
    } else {
      if (i === 0) { o.board = { modeled: false, walk: DEFAULTS.board }; walkOrigin += DEFAULTS.board; }
      else { o.transfer = { at: L.fromName, modeled: false, walk: L.xferWalk }; walkXfer += L.xferWalk; }
    }
    if (st.ai >= 0) {
      o.alight = { modeled: true, part: L.pa, ...doorInfo(L.at[st.ai], st.k), walk: 0, path: null, exit: null };
      if (i === info.length - 1) {
        const e = st.toExit || null;
        o.alight.exit = e;
        if (e && st.toPart === L.pa) {
          const g = gateExit(L.pa, e.node);
          if (g) {
            const ds = dSide(L.pa, null, o.alight.door, g.node);
            o.alight.walk = ds.time + g.time;
            o.alight.path = [...L.pa.pathNodes(ds.side, g.node), ...g.path.slice(1)];
            o.alight.sideNode = ds.side;
            o.alight.gate = g.gate;
          } else {
            const ds = dSide(L.pa, null, o.alight.door, e.node);
            o.alight.walk = ds.time;
            o.alight.path = L.pa.pathNodes(ds.side, e.node);
            o.alight.sideNode = ds.side;
          }
        } else if (e) {
          const g = gateExit(st.toPart, e.node);
          const d = crossDetail(L.pa, o.alight.door.node, st.toPart, g ? g.node : e.node);
          if (d) {
            const pathB = g ? [...d.pathB, ...g.path.slice(1)] : d.pathB;
            o.alight.cross = { la: d.la, lb: d.lb, pathA: d.pathA, pathB, time: d.time + (g ? g.time : 0) };
            o.alight.toPart = st.toPart;
            o.alight.walk = o.alight.cross.time;
            o.alight.path = d.pathA;
            o.alight.gate = g ? g.gate : null;
          } else o.alight.walk = DEFAULTS.alight;
        } else o.alight.walk = DEFAULTS.alight;
        walkDest += o.alight.walk;
      }
    } else if (i === info.length - 1) {
      o.alight = { modeled: false, walk: DEFAULTS.alight };
      walkDest += DEFAULTS.alight;
    }
    out.legs.push(o);
  }
  out.totals = {
    ride, walkOrigin, walkXfer, walkDest, wait,
    total: ride + walkOrigin + walkXfer + walkDest + wait,
    afterRide: walkXfer + walkDest,
  };
  return out;
}
