// UI: pick origin entrance / destination exit, plan, show door-level advice + 3D.
import { Net } from './net.js';
import { StationPart } from './station.js';
import { coarseRoutes, refine, DEFAULTS } from './router.js';
import { StationView } from './view3d.js';

const $ = (id) => document.getElementById(id);
const state = { net: null, index: {}, from: { station: '', exit: '' }, to: { station: '', exit: '' }, routes: [], tab: 0, views: [], pkgs: new Map(), explode: 1.0 };
const partCache = new Map();
const fmt = (s) => {
  s = Math.round(s);
  return s >= 60 ? `${Math.floor(s / 60)}分${String(s % 60).padStart(2, '0')}秒` : `${s}秒`;
};
const esc = (t) => String(t).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

async function getJSON(url) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(url + ' ' + r.status);
  return r.json();
}

async function loadPkg(name) {
  if (partCache.has(name)) return partCache.get(name);
  let out = { parts: [], align: {} };
  try {
    const j = await getJSON(`data/stations/${encodeURIComponent(name)}.json`);
    out = { parts: j.parts.map((p) => new StationPart(p)), align: j.align || {} };
  } catch (e) { /* station not modelled */ }
  partCache.set(name, out);
  return out;
}

// similarity transforms between the parts of one station
const I_TF = { a: 1, c: 1, s: 0, tx: 0, ty: 0 };
function tfInv(t) {
  const a = 1 / t.a;
  return { a, c: t.c, s: -t.s, tx: -a * (t.c * t.tx + t.s * t.ty), ty: -a * (-t.s * t.tx + t.c * t.ty) };
}
function tfMul(t1, t2) {   // t1 after t2
  return {
    a: t1.a * t2.a, c: t1.c * t2.c - t1.s * t2.s, s: t1.s * t2.c + t1.c * t2.s,
    tx: t1.a * (t1.c * t2.tx - t1.s * t2.ty) + t1.tx, ty: t1.a * (t1.s * t2.tx + t1.c * t2.ty) + t1.ty,
  };
}
function relTf(pkg, a, b) {   // part b expressed in the frame of part a
  return tfMul(tfInv(pkg.align[a.sid] || I_TF), pkg.align[b.sid] || I_TF);
}
// one 3-D view per station: both parts go into one frame when the package
// aligns them (a transfer is then shown inside one model), else one view each
function singleView(part, leg) {
  return { pkg: state.pkgs.get(part.name), parts: [part], legs: [leg] };
}
function stationViews(a, b, legs) {
  const pkg = state.pkgs.get(a.name);
  const ok = pkg && (a.sid === pkg.parts[0].sid || pkg.align[a.sid]) && (b.sid === pkg.parts[0].sid || pkg.align[b.sid]);
  if (ok) return [{ pkg, parts: [a, b], legs }];
  return legs.map((l) => ({ pkg, parts: [l.part], legs: [l] }));
}

// ------------------------------------------------------------------ picker
function openPicker(role) {
  const modal = $('picker');
  modal.hidden = false;
  modal.dataset.role = role;
  $('pickerSearch').value = '';
  state.lineFilter = 0;
  renderChips();
  renderList();
  setTimeout(() => $('pickerSearch').focus(), 50);
}

function renderChips() {
  const lines = Object.entries(state.net.lines).sort((a, b) => Number(a[0]) - Number(b[0]));
  $('lineChips').innerHTML = lines.map(([no, l]) =>
    `<button type="button" data-line="${no}" class="${state.lineFilter === Number(no) ? 'on' : ''}" style="background:${l.color}">${esc(l.name)}</button>`).join('');
}

function renderList() {
  const q = $('pickerSearch').value.trim().toLowerCase();
  const lf = state.lineFilter;
  const list = state.net.data.stations.filter((s) => {
    if (lf && !s.lines.includes(lf)) return false;
    if (!q) return true;
    return s.name.toLowerCase().includes(q) || s.name.includes(q);
  });
  const ul = $('pickerList');
  if (!list.length) { ul.innerHTML = '<li class="none">没有匹配的车站</li>'; return; }
  ul.innerHTML = list.map((s) => {
    const dots = s.lines.map((n) => `<span class="badge" style="background:${state.net.lines[String(n)].color}">${n}</span>`).join(' ');
    const tag = state.index[s.name] ? '已建模' : '';
    return `<li data-name="${esc(s.name)}"><span class="nm">${esc(s.name)}</span><span class="tag">${tag}</span>${dots}</li>`;
  }).join('');
}

function exitsFor(name) {
  const idx = state.index[name];
  const out = [];
  const seen = new Set();
  if (idx) {
    for (const p of idx.parts) for (const e of p.exits) {
      const k = String(e.id);
      if (seen.has(k)) continue;
      seen.add(k);
      out.push({ id: k, label: e.label, desc: e.desc, modeled: true });
    }
  }
  const st = state.net.stationByName.get(name);
  if (st) for (const e of st.exits) {
    const k = String(e.id);
    if (seen.has(k)) continue;
    seen.add(k);
    out.push({ id: k, label: e.label, desc: e.desc, modeled: false, open: e.open });
  }
  return out;
}

function fillExits(sel, name, chosen) {
  const ex = exitsFor(name);
  sel.innerHTML = `<option value="">任意出入口</option>` + ex.map((e) =>
    `<option value="${esc(e.id)}">${esc(e.label)}${e.desc ? ' · ' + esc(e.desc) : ''}${e.open === false ? '（关闭）' : ''}</option>`).join('');
  sel.value = ex.some((e) => e.id === String(chosen)) ? String(chosen) : '';
}

function setStation(role, name) {
  const t = state[role];
  t.station = name;
  t.exit = '';
  const btn = $(role + 'Station');
  btn.textContent = name;
  btn.classList.add('has');
  fillExits($(role + 'Exit'), name, '');
  save();
}

function save() {
  const q = new URLSearchParams({ from: state.from.station, fe: state.from.exit, to: state.to.station, te: state.to.exit });
  history.replaceState(null, '', '?' + q.toString());
  try { localStorage.setItem('metronav', JSON.stringify(state.from) + '|' + JSON.stringify(state.to)); } catch (e) { /* ignore */ }
}

// ------------------------------------------------------------------ planning
async function plan() {
  const res = $('result');
  if (!state.from.station || !state.to.station) { res.innerHTML = '<div class="card warn">请先选择出发站和目的站。</div>'; return; }
  if (state.from.station === state.to.station) { res.innerHTML = '<div class="card warn">出发站和目的站相同。</div>'; return; }
  $('go').disabled = true;
  res.innerHTML = '<div class="card">正在计算…</div>';
  try {
    const coarse = coarseRoutes(state.net, state.index, state.from, state.to, { maxRoutes: 3 });
    if (!coarse.length) { res.innerHTML = '<div class="card warn">没有找到路线。</div>'; return; }
    const names = new Set();
    for (const r of coarse) for (const l of r.legs) { names.add(state.net.name(l.from)); names.add(state.net.name(l.to)); }
    const pkgs = new Map();
    await Promise.all([...names].map(async (n) => pkgs.set(n, await loadPkg(n))));
    const parts = new Map([...pkgs].map(([n, v]) => [n, v.parts]));
    const acc = $('accessible').checked;
    for (const ps of parts.values()) for (const p of ps) p.setStairPenalty(acc ? 150 : 0);
    state.routes = coarse.map((r) => refine(state.net, state.index, r, state.from, state.to, parts));
    state.parts = parts;
    state.pkgs = pkgs;
    state.tab = 0;
    render();
  } catch (e) {
    res.innerHTML = `<div class="card warn">出错：${esc(e.message)}</div>`;
    throw e;
  } finally {
    $('go').disabled = false;
  }
}

function lineBadge(n) {
  const l = state.net.lines[String(n)] || {};
  return `<span class="badge" style="background:${l.color || '#888'}">${n}</span>`;
}

// 2-D strip: train (tail left, head right) with stairs / lifts along the platform
function trainSvg(part, track, car, doorIndex, level) {
  const W = 340, H = 86, pad = 6, sc = (W - pad * 2) / track.length_m;
  const x = (m) => pad + m * sc;
  const pitch = track.length_m / track.cars;
  let s = `<svg class="train" viewBox="0 0 ${W} ${H}" role="img" aria-label="站台与车厢位置示意">`;
  s += `<text x="${pad}" y="10" font-size="9" fill="#8fa1b3">车尾</text><text x="${W - pad}" y="10" font-size="9" fill="#8fa1b3" text-anchor="end">车头 →</text>`;
  for (let c = 0; c < track.cars; c++) {
    const fromHead = track.cars - c;
    const hi = fromHead === car;
    s += `<rect x="${x(c * pitch) + 0.8}" y="15" width="${pitch * sc - 1.6}" height="22" rx="3" fill="${hi ? '#ff5a36' : '#3a4856'}" stroke="#0b1016"/>`;
    s += `<text x="${x(c * pitch + pitch / 2)}" y="30" font-size="10" text-anchor="middle" fill="${hi ? '#fff' : '#c9d3dc'}" font-weight="${hi ? 700 : 400}">${fromHead}</text>`;
  }
  const d = track.doors[doorIndex];
  if (d) s += `<rect x="${x(d.along_m) - 2}" y="12" width="4" height="28" fill="#ffd600" stroke="#0b1016" stroke-width=".6"/>`;
  const ax = track.ax, ay = track.ay, bx = track.bx, by = track.by;
  const L = Math.hypot(bx - ax, by - ay) || 1;
  const ux = (bx - ax) / L, uy = (by - ay) / L;
  const off = (track.strip_m - track.length_m) / 2;
  for (const c of part.connectors) {
    if (c.lower !== level) continue;
    const along = (c.lx - ax) * ux + (c.ly - ay) * uy - off;
    if (along < -2 || along > track.length_m + 2) continue;
    const col = c.type === 'elevator' ? '#9b59b6' : c.type === 'escalator' ? '#f2b134' : '#e8792b';
    s += `<path d="M${x(along)} 42 l-5 9 h10 z" fill="${col}"/>`;
    s += `<text x="${x(along)}" y="63" font-size="8.5" text-anchor="middle" fill="#c9d3dc">${c.type === 'elevator' ? '电梯' : c.type === 'escalator' ? '扶梯' : '楼梯'}</text>`;
  }
  s += '<text x="' + W / 2 + '" y="81" font-size="8.5" text-anchor="middle" fill="#8fa1b3">▲ 站台上的楼梯 / 电梯位置</text>';
  return s + '</svg>';
}

function routePoints(part, path, pi = 0) {
  const pts = [];
  const nodes = part.nodes;
  const conn = new Map(part.connectors.map((c) => [c.id, c]));
  const cid = (n) => (n.t === 'conn' ? conn.get(n.ref.replace(/:[ul]$/, '')) : null);
  for (let i = 0; i + 1 < path.length; i++) {
    const a = nodes[path[i]], b = nodes[path[i + 1]];
    if (a.level === b.level) {
      const g = part.gridPath(a.level, a.x, a.y, b.x, b.y) || [[a.x, a.y], [b.x, b.y]];
      for (const [x, y] of g) pts.push({ x, y, level: a.level, pi });
    } else {
      // a stair / escalator: walk to its end on this level, down the ramp, on
      const c = cid(a) && cid(a) === cid(b) ? cid(a) : null;
      pts.push({ x: a.x, y: a.y, level: a.level, pi });
      if (c && c.ends && c.ends.length === 2) {
        const down = a.level === c.upper;                  // ends[0] is always the top end
        const here = down ? c.ends[0] : c.ends[1], there = down ? c.ends[1] : c.ends[0];
        pts.push({ x: here[0], y: here[1], level: a.level, pi });
        pts.push({ x: there[0], y: there[1], level: b.level, pi });
      }
      pts.push({ x: b.x, y: b.y, level: b.level, pi });
    }
  }
  if (path.length === 1) { const n = nodes[path[0]]; pts.push({ x: n.x, y: n.y, level: n.level, pi }); }
  return pts;
}

function pathText(part, path) {
  if (!path) return '';
  const out = [];
  for (const i of path) {
    const n = part.nodes[i];
    if (n.t === 'conn') {
      const c = part.connectors.find((x) => x.id === n.ref.replace(/:[ul]$/, ''));
      if (c) out.push(c.type === 'elevator' ? '电梯' : c.type === 'escalator' ? '扶梯' : '楼梯');
    } else if (n.t === 'gate') out.push('闸机');
    else if (n.t === 'security') out.push('安检');
  }
  return out.join(' → ');
}

function levelName(part, id) {
  const l = part.levels.find((x) => x.id === id);
  return l ? l.label : id;
}

// One card = text steps + one 3-D view per station drawing ("part") involved.
// views: [{ part, path, track, car, doorIndex }]
function stationCard(title, lines, views) {
  const card = document.createElement('div');
  card.className = 'card';
  card.innerHTML = `<ul class="steps"><li class="key"><div class="t">${esc(title)}</div>${lines.join('')}</li></ul>`;
  const cv = { card, views: [] };
  for (const v of views) {
    const wrap = document.createElement('div');
    wrap.className = 'viewwrap';
    wrap.innerHTML = '<div class="tools"><button type="button" data-act="explode">楼层展开</button><button type="button" data-act="reset">全景</button><button type="button" data-act="full">全屏</button><button type="button" data-act="close" hidden>关闭</button></div><div class="view"></div><span class="hint">单指旋转 · 长按拖动平移 · 双击放大 · 双指缩放/平移</span>';
    card.appendChild(wrap);
    cv.views.push({ wrap, spec: v });
  }
  state.views.push(cv);
  return card;
}

function viaText(a, pathA, b, pathB, word = '换乘通道') {
  const t1 = pathA ? pathText(a, pathA) : '';
  const t2 = pathB ? pathText(b, pathB) : '';
  return [t1, t2].filter(Boolean).join(` → ${word} → `) || '步行';
}

function render() {
  for (const cv of state.views) for (const v of cv.views) if (v.view) v.view.dispose();
  state.views = [];
  const res = $('result');
  const r = state.routes[state.tab];
  const t = r.totals;
  const tabs = state.routes.length > 1 ? `<div class="tabs">${state.routes.map((x, i) =>
    `<button type="button" data-tab="${i}" class="${i === state.tab ? 'on' : ''}">方案${i + 1} · ${Math.round(x.totals.total / 60)}分 · 换乘${x.legs.length - 1}次</button>`).join('')}</div>` : '';
  const sum = `<div class="card"><h3>全程约 <span class="big">${Math.round(t.total / 60)}</span> 分钟</h3>
    <div class="sum"><span>乘车 <b>${Math.round(t.ride / 60)}</b> 分</span><span>换乘步行 <b>${fmt(t.walkXfer)}</b></span><span>出站步行 <b>${fmt(t.walkDest)}</b></span><span>换乘 <b>${r.legs.length - 1}</b> 次</span></div></div>`;
  // blocks in travel order: text steps are grouped into cards, 3-D cards flush them
  const blocks = [];
  let cur = null;
  const text = (html, key) => {
    if (!cur) {
      cur = document.createElement('div');
      cur.className = 'card';
      cur.innerHTML = '<ul class="steps"></ul>';
      blocks.push(cur);
    }
    cur.firstChild.insertAdjacentHTML('beforeend', `<li${key ? ' class="key"' : ''}>${html}</li>`);
  };
  const card = (el) => { cur = null; blocks.push(el); };
  r.legs.forEach((leg, i) => {
    const b = leg.board, a = leg.alight, x = leg.transfer;
    if (x) {
      if (x.modeled) {
        const prev = r.legs[i - 1];
        const lines = [
          `<div class="big">在 <span class="car">${prev.alight.car} 号车厢</span>（从车头数）下车${prev.alight.modeled ? ` · 屏蔽门约 ${prev.alight.psd} 号（${esc(prev.alight.track.dir)}）` : ''}</div>`,
          `<div>${x.cross ? esc(viaText(x.fromPart, x.cross.pathA, x.part, x.cross.pathB)) : esc(pathText(x.part, x.path) || '步行')} → ${esc(levelName(x.part, x.toTrack.level))}（${lineBadge(leg.line)} 站台）</div>`,
          `<div class="note">上车：<span class="car">${b.car} 号车厢</span>，屏蔽门约 ${b.psd} 号（${esc(b.track.dir)}，共 ${b.doors} 扇门）· 换乘步行 ${fmt(x.walk)}</div>`,
          trainSvg(x.part, x.toTrack, b.car, b.doorIndex, x.toTrack.level),
        ];
        const views = x.cross
          ? stationViews(x.fromPart, x.part, [
            { part: x.fromPart, path: x.cross.pathA, track: x.fromTrack, car: prev.alight.car, doorIndex: prev.alight.doorIndex },
            { part: x.part, path: x.cross.pathB, track: x.toTrack, car: b.car, doorIndex: b.doorIndex }])
          : [singleView(x.part, { part: x.part, path: x.path, track: x.toTrack, car: b.car, doorIndex: b.doorIndex })];
        card(stationCard(`换乘 · ${esc(x.at)}`, lines, views));
      } else {
        const prev = r.legs[i - 1];
        const off = prev && prev.alight && prev.alight.modeled ? `在 ${prev.alight.car} 号车厢下车，` : '';
        text(`<div class="t">换乘 · ${esc(x.at)}</div><div>${off}站内换乘 ${lineBadge(leg.line)} · 约 ${fmt(x.walk)}（该站未建模）</div>`);
      }
    } else if (b && b.modeled) {
      const e = b.exit;
      const lines = [];
      if (e) lines.push(`<div>从 <b>${esc(e.label)}</b>${e.desc ? '（' + esc(e.desc) + '）' : ''}进站</div>`);
      lines.push(`<div>${b.cross ? esc(viaText(b.fromPart, b.cross.pathA, b.part, b.cross.pathB, '站厅')) : esc(pathText(b.part, b.path) || '步行')} → ${esc(levelName(b.part, b.track.level))}</div>`);
      lines.push(`<div class="big">在 <span class="car">${b.car} 号车厢</span>（从车头数）候车</div>`);
      lines.push(`<div class="note">屏蔽门约 ${b.psd} 号（${esc(b.track.dir)}，共 ${b.doors} 扇门）· 步行 ${fmt(b.walk)}</div>`);
      lines.push(trainSvg(b.part, b.track, b.car, b.doorIndex, b.track.level));
      const views = b.cross
        ? stationViews(b.fromPart, b.part, [
          { part: b.fromPart, path: b.cross.pathA, track: null },
          { part: b.part, path: b.cross.pathB, track: b.track, car: b.car, doorIndex: b.doorIndex }])
        : [singleView(b.part, { part: b.part, path: b.path, track: b.track, car: b.car, doorIndex: b.doorIndex })];
      card(stationCard(`进站 · ${esc(leg.from.name)}`, lines, views));
    } else {
      text(`<div class="t">进站 · ${esc(leg.from.name)}</div><div>${b && b.exit ? '从 ' + esc(b.exit.label) + ' ' : ''}进站乘车（该站未建模，约 ${fmt(b ? b.walk : DEFAULTS.board)}）</div>`);
    }
    text(`<div class="t">乘车</div><div>${lineBadge(leg.line)} ${esc(leg.lineName)} · ${esc(leg.dir)} · ${leg.stopCount} 站 · ${fmt(leg.ride)}</div>`);
    // at a transfer station the alighting step is part of the transfer card
    // (one model for getting off and changing), so only the last leg gets its own card
    if (a && a.modeled && i === r.legs.length - 1) {
      const e = a.exit;
      const last = true;
      const lines = [
        `<div class="big">在 <span class="car">${a.car} 号车厢</span>（从车头数）下车</div>`,
        last ? `<div>${a.cross ? esc(viaText(a.part, a.cross.pathA, a.toPart, a.cross.pathB, '站厅')) : esc(pathText(a.part, a.path) || '步行')}${e ? ' → <b>' + esc(e.label) + '</b> 出站' : '出站'}</div>` : '',
        `<div class="note">屏蔽门约 ${a.psd} 号（${esc(a.track.dir)}，共 ${a.doors} 扇门）${last ? ' · 步行 ' + fmt(a.walk) : ''}</div>`,
        trainSvg(a.part, a.track, a.car, a.doorIndex, a.track.level),
      ].filter(Boolean);
      const views = a.cross
        ? stationViews(a.part, a.toPart, [
          { part: a.part, path: a.cross.pathA, track: a.track, car: a.car, doorIndex: a.doorIndex },
          { part: a.toPart, path: a.cross.pathB, track: null }])
        : [singleView(a.part, { part: a.part, path: a.path, track: a.track, car: a.car, doorIndex: a.doorIndex })];
      card(stationCard(`${last ? '出站' : '下车'} · ${esc(leg.to.name)}`, lines, views));
    } else if (i === r.legs.length - 1) {
      text(`<div class="t">出站 · ${esc(leg.to.name)}</div><div>${a && a.exit ? '从 ' + esc(a.exit.label) + ' ' : ''}出站（该站未建模，约 ${fmt(a ? a.walk : DEFAULTS.alight)}）</div>`);
    }
  });
  res.innerHTML = tabs + sum;
  for (const el of blocks) res.appendChild(el);
  res.querySelectorAll('[data-tab]').forEach((b) => b.onclick = () => { state.tab = Number(b.dataset.tab); render(); });
  mountViews();
}

function mountViews() {
  window.__cv = state.views;   // handy for debugging in the console
  for (const cv of state.views) {
    for (const v of cv.views) {
      const el = v.wrap.querySelector('.view');
      const spec = v.spec;
      const items = spec.parts.map((p, i) => ({ part: p, tf: i === 0 ? null : relTf(spec.pkg, spec.parts[0], p) }));
      const view = new StationView(el, items, { explode: state.explode });
      const pts = [];
      for (const leg of spec.legs) {
        if (leg.path) pts.push(...routePoints(leg.part, leg.path, spec.parts.indexOf(leg.part)));
      }
      if (pts.length) view.setRoute(pts);
      for (const leg of spec.legs) if (leg.track) view.highlight(leg.track.id, leg.car, leg.doorIndex);
      v.view = view;
      view.focusRoute();
      const tools = v.wrap.querySelector('.tools');
      const btnFull = tools.querySelector('[data-act=full]'), btnClose = tools.querySelector('[data-act=close]');
      const setFull = (on) => {
        v.wrap.classList.toggle('full', on);
        document.body.classList.toggle('lock', on);
        btnFull.hidden = on;
        btnClose.hidden = !on;
        setTimeout(() => view.resize(), 50);
      };
      btnFull.onclick = (e) => { e.stopPropagation(); setFull(true); };
      btnClose.onclick = (e) => { e.stopPropagation(); setFull(false); };
      tools.querySelector('[data-act=reset]').onclick = (e) => { e.stopPropagation(); view.reset(); };
      v.viewRef = view;
      tools.querySelector('[data-act=explode]').onclick = (e) => {
        e.stopPropagation();
        state.explode = state.explode > 1 ? 1.0 : 2.0;      // 1.0 = true heights, 2.0 = floors pulled apart
        for (const cv2 of state.views) for (const v2 of cv2.views) {
          if (!v2.view) continue;
          v2.view.setExplode(state.explode);
          const b2 = v2.wrap.querySelector('[data-act=explode]');
          if (b2) b2.textContent = state.explode > 1 ? '楼层合并' : '楼层展开';
        }
      };
    }
  }
}

// ------------------------------------------------------------------ init
async function init() {
  const [netData, index] = await Promise.all([getJSON('data/network.json'), getJSON('data/station_index.json').catch(() => ({}))]);
  state.net = new Net(netData);
  state.index = index;
  $('modelCount').textContent = Object.keys(index).length;
  $('fromStation').onclick = () => openPicker('from');
  $('toStation').onclick = () => openPicker('to');
  $('pickerClose').onclick = () => { $('picker').hidden = true; };
  $('picker').addEventListener('click', (e) => { if (e.target === $('picker')) $('picker').hidden = true; });
  $('pickerSearch').addEventListener('input', renderList);
  $('lineChips').addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    const n = Number(b.dataset.line);
    state.lineFilter = state.lineFilter === n ? 0 : n;
    renderChips(); renderList();
  });
  $('pickerList').addEventListener('click', (e) => {
    const li = e.target.closest('li[data-name]');
    if (!li) return;
    setStation($('picker').dataset.role, li.dataset.name);
    $('picker').hidden = true;
  });
  $('swap').onclick = () => {
    [state.from, state.to] = [state.to, state.from];
    for (const role of ['from', 'to']) {
      const t = state[role];
      const btn = $(role + 'Station');
      btn.textContent = t.station || '选择车站';
      btn.classList.toggle('has', !!t.station);
      fillExits($(role + 'Exit'), t.station, t.exit);
    }
    save();
  };
  $('fromExit').onchange = (e) => { state.from.exit = e.target.value; save(); };
  $('toExit').onchange = (e) => { state.to.exit = e.target.value; save(); };
  $('plan').onsubmit = (e) => { e.preventDefault(); plan(); };

  const q = new URLSearchParams(location.search);
  let f = { station: q.get('from') || '', exit: q.get('fe') || '' };
  let t = { station: q.get('to') || '', exit: q.get('te') || '' };
  if (!f.station && !t.station) {
    try {
      const s = localStorage.getItem('metronav');
      if (s) { const [a, b] = s.split('|'); f = JSON.parse(a); t = JSON.parse(b); }
    } catch (e) { /* ignore */ }
  }
  const names = new Set(netData.stations.map((s) => s.name));
  for (const [role, v] of [['from', f], ['to', t]]) {
    if (v.station && names.has(v.station)) setStation(role, v.station);
    if (v.exit) { state[role].exit = v.exit; $(role + 'Exit').value = v.exit; }
  }
  if ('serviceWorker' in navigator && location.protocol.startsWith('http') && !new URLSearchParams(location.search).has('nosw')) {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  }
  $('offline').onclick = async () => {
    const names = Object.keys(state.index);
    const msg = $('offlineMsg');
    if (!names.length) { msg.textContent = '暂无已建模车站'; return; }
    $('offline').disabled = true;
    let ok = 0;
    for (const [i, n] of names.entries()) {
      msg.textContent = `缓存中 ${i + 1}/${names.length}`;
      try { const r = await fetch(`data/stations/${encodeURIComponent(n)}.json`); if (r.ok) ok++; } catch (e) { /* ignore */ }
    }
    $('offline').disabled = false;
    msg.textContent = (navigator.serviceWorker && navigator.serviceWorker.controller)
      ? `已缓存 ${ok}/${names.length} 个车站，可离线使用`
      : `已下载 ${ok}/${names.length} 个车站（当前连接不支持离线缓存，刷新后需重新下载）`;
  };
}

init().catch((e) => { $('result').innerHTML = `<div class="card warn">加载失败：${esc(e.message)}</div>`; });
