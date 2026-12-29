// Three.js view of a station: one or more compiled parts drawn in one frame
// (a transfer station shows both lines together), with an optional route.
import * as THREE from '../vendor/three.module.min.js';

const COL = {
  hall: 0x8fc3ea, platform: 0xf3e2b0, ground: 0xb9c9b0, passage: 0xcfd8dc, other: 0xd0d0d0,
  stairs: 0xe8792b, escalator: 0x546e7a, elevator: 0x9b59b6,
  track: 0x3b4252, car: 0xc9d3dc, carHi: 0xff5a36, route: 0x00e5a3, door: 0x455a64,
  exit: 0xffd600, gate: 0xff7043, security: 0x29b6f6,
  room: 0x78909c, column: 0x90a4ae,
  up: 0x00e676, down: 0xff9100,
};

function labelSprite(text, { color = '#102027', bg = 'rgba(255,255,255,0.92)', size = 1.6 } = {}) {
  const pad = 14, fs = 44;
  const c = document.createElement('canvas');
  const g = c.getContext('2d');
  g.font = `600 ${fs}px "PingFang SC","Microsoft YaHei","Noto Sans CJK SC",sans-serif`;
  const w = Math.ceil(g.measureText(text).width) + pad * 2, h = fs + pad * 2;
  c.width = w; c.height = h;
  g.font = `600 ${fs}px "PingFang SC","Microsoft YaHei","Noto Sans CJK SC",sans-serif`;
  g.fillStyle = bg;
  const r = 16;
  g.beginPath();
  g.moveTo(r, 0); g.lineTo(w - r, 0); g.quadraticCurveTo(w, 0, w, r); g.lineTo(w, h - r);
  g.quadraticCurveTo(w, h, w - r, h); g.lineTo(r, h); g.quadraticCurveTo(0, h, 0, h - r); g.lineTo(0, r);
  g.quadraticCurveTo(0, 0, r, 0); g.fill();
  g.fillStyle = color; g.textBaseline = 'middle'; g.fillText(text, pad, h / 2 + 2);
  const tex = new THREE.CanvasTexture(c);
  tex.minFilter = THREE.LinearFilter;
  // constant on-screen size (readable at any zoom level)
  const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, depthTest: false, transparent: true, sizeAttenuation: false }));
  sp.userData.aspect = w / h;
  sp.userData.k = size;
  sp.scale.set((w / h) * size, size, 1);
  sp.renderOrder = 10;
  return sp;
}

export class StationView {
  // parts: StationPart | [{ part, tf }].  tf = { a, c, s, tx, ty } maps the
  // part's metres into the first part's frame (similarity transform).
  constructor(container, parts, opts = {}) {
    const list = Array.isArray(parts) ? parts : [{ part: parts, tf: null }];
    this.items = list.map((it) => (it && it.part ? it : { part: it, tf: null }));
    this.part = this.items[0].part;
    this.el = container;
    this.explode = opts.explode === undefined ? 1.0 : opts.explode;
    this.group = new THREE.Group();
    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(opts.background || 0x10161d);
    this.camera = new THREE.PerspectiveCamera(42, 1, 0.5, 3000);
    this.renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: !!opts.preserve });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    container.innerHTML = '';
    container.appendChild(this.renderer.domElement);
    this.renderer.domElement.style.touchAction = 'none';
    this.scene.add(this.group);
    this.scene.add(new THREE.AmbientLight(0xffffff, 0.85));
    const dl = new THREE.DirectionalLight(0xffffff, 0.7);
    dl.position.set(60, 120, 40);
    this.scene.add(dl);
    this.labels = [];
    this.labelSprites = [];
    this.ls = 0.02;    // label size (constant on screen; refined in resize())
    this.cars = new Map();       // `${i}:${trackId}` -> [mesh]
    this.carIds = new Map();
    this.doorMarks = new Map();  // `${i}:${trackId}` -> [mesh] indexed by train door - 1
    this.doorIds = new Map();
    this._build();
    this._fit();
    this._bindControls();
    this._ro = new ResizeObserver(() => this.resize());
    this._ro.observe(container);
    this.resize();
  }

  // draw only when something changed (a phone should not burn battery on an idle view)
  _requestRender() {
    if (this._dirty) return;
    this._dirty = true;
    this._raf = requestAnimationFrame(() => { this._dirty = false; this.renderer.render(this.scene, this.camera); });
  }

  _tf(i, x, y) {
    const t = this.items[i].tf;
    if (!t) return [x, y];
    return [t.a * (t.c * x - t.s * y) + t.tx, t.a * (t.s * x + t.c * y) + t.ty];
  }

  _y(i, levelId) {
    const l = this.items[i].part.levels.find((q) => q.id === levelId);
    return (l ? l.z : 0) * this.explode;
  }

  dispose() {
    cancelAnimationFrame(this._raf);
    this._ro.disconnect();
    this.renderer.dispose();
  }

  // ------------------------------------------------------------- building
  _build() {
    const add = (o) => { this.group.add(o); if (o.isSprite) this.labelSprites.push(o); return o; };
    const seenHall = new Set(), seenExit = new Set();
    const cl = [];   // connector labels, merged per group below
    this.items.forEach(({ part: p }, i) => {
      const T = (x, y) => this._tf(i, x, y);
      const Y = (lv) => this._y(i, lv);
      // floors (a concourse shared by several parts is drawn once)
      for (const f of p.floors) {
        const lv = p.levels.find((l) => l.id === f.level);
        const kind = lv ? lv.kind : 'other';
        if (kind === 'hall') {
          if (seenHall.has(f.level)) continue;
          seenHall.add(f.level);
        }
        const col = COL[kind] || COL.other;
        for (const poly of f.polys) {
          if (poly.outer.length < 3) continue;
          const shape = new THREE.Shape(poly.outer.map(([x, y]) => new THREE.Vector2(...T(x, y))));
          for (const h of poly.holes || []) if (h.length >= 3) shape.holes.push(new THREE.Path(h.map(([x, y]) => new THREE.Vector2(...T(x, y)))));
          const geo = new THREE.ExtrudeGeometry(shape, { depth: 0.3, bevelEnabled: false });
          geo.rotateX(Math.PI / 2);
          const m = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ color: col, transparent: true, opacity: kind === 'hall' ? 0.3 : 0.66, side: THREE.DoubleSide, roughness: 0.9, depthWrite: kind !== 'hall' }));
          m.position.y = Y(f.level);
          add(m);
          const e = new THREE.LineSegments(new THREE.EdgesGeometry(geo, 30), new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.35 }));
          e.position.copy(m.position);
          add(e);
        }
      }
      // rooms, shafts and columns: stand on the floor, up to the slab above
      for (const b of p.blocks || []) {
        if (!b.outer || b.outer.length < 3) continue;
        const shape = new THREE.Shape(b.outer.map(([x, y]) => new THREE.Vector2(...T(x, y))));
        const h = b.h * this.explode;
        const geo = new THREE.ExtrudeGeometry(shape, { depth: h, bevelEnabled: false });
        geo.rotateX(Math.PI / 2);
        geo.translate(0, h, 0);
        const col = b.kind === 'column' ? COL.column : COL.room;
        const m = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ color: col, transparent: true, opacity: b.kind === 'column' ? 0.55 : 0.34, depthWrite: false, roughness: 0.95 }));
        m.position.y = Y(b.level);
        add(m);
        const e = new THREE.LineSegments(new THREE.EdgesGeometry(geo, 30), new THREE.LineBasicMaterial({ color: 0xcfd8dc, transparent: true, opacity: 0.35 }));
        e.position.copy(m.position);
        add(e);
      }
      // tracks, trains, doors
      for (const t of p.tracks) {
        const y = Y(t.level) - 1.1;
        const [ax, az] = T(t.ax, t.ay), [bx, bz] = T(t.bx, t.by);
        const L = Math.hypot(bx - ax, bz - az) || 1;
        const ux = (bx - ax) / L, uz = (bz - az) / L;
        const cx = (ax + bx) / 2, cz = (az + bz) / 2;
        const bed = new THREE.Mesh(new THREE.BoxGeometry(L, 0.25, 3.2), new THREE.MeshStandardMaterial({ color: COL.track, roughness: 1 }));
        bed.position.set(cx, y, cz);
        bed.rotation.y = -Math.atan2(uz, ux);
        add(bed);
        const n = t.cars;
        const pitch = L / n;
        const cars = [];
        for (let c = 0; c < n; c++) {
          const along = (n - 1 - c) * pitch + pitch / 2;        // car index from the head
          const g = new THREE.BoxGeometry(pitch - 0.7, 3.5, 2.9);
          const mesh = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ color: COL.car, transparent: true, opacity: 0.5, roughness: 0.6 }));
          mesh.position.set(ax + ux * along, y + 1.9, az + uz * along);
          mesh.rotation.y = bed.rotation.y;
          add(mesh);
          cars.push(mesh);
        }
        const key = `${i}:${t.id}`;
        this.cars.set(key, cars);
        this.carIds.set(key, t.id);
        const marks = [];   // indexed by train door number - 1
        t.doors.forEach((d, k) => {
          if (d.node === null || d.node === undefined) return;
          const nd = p.nodes[d.node];
          const [nx, nz] = T(nd.x, nd.y);
          const mk = new THREE.Mesh(new THREE.BoxGeometry(1.6, 0.12, 0.5), new THREE.MeshBasicMaterial({ color: COL.door }));
          mk.position.set(nx, Y(t.level) + 0.08, nz);
          mk.rotation.y = bed.rotation.y;
          add(mk);
          marks[k] = mk;
        });
        this.doorMarks.set(key, marks);
        this.doorIds.set(key, t.id);
        const lbl = labelSprite(`${t.line}号线 ${t.dir}`, { size: 1.1 });
        lbl.position.set(bx + ux * 4, y + 4.2, bz + uz * 4);
        add(lbl);
      }
      // connectors: lifts are vertical shafts, stairs and escalators are ramps
      // from their top end on the upper level to their bottom end on the lower level
      for (const c of p.connectors) {
        const yu = Y(c.upper), yl = Y(c.lower);
        const [lx, ly] = T(c.lx, c.ly);
        if (c.type === 'elevator') {
          const h = Math.abs(yu - yl);
          const box = new THREE.Mesh(new THREE.BoxGeometry(2.2, h, 2.2), new THREE.MeshStandardMaterial({ color: COL.elevator, transparent: true, opacity: 0.45 }));
          box.position.set(lx, (yu + yl) / 2, ly);
          add(box);
          cl.push({ text: '电梯', x: lx, y: (yu + yl) / 2 + 0.8, z: ly });
          continue;
        }
        const e = c.ends && c.ends.length === 2 ? c.ends : [[c.ux, c.uy], [c.lx, c.ly]];
        let [tx, ty] = T(e[0][0], e[0][1]);
        let [bx, by] = T(e[1][0], e[1][1]);
        const w = c.w || (c.type === 'escalator' ? 1.2 : 1.8);
        let dx = bx - tx, dz = by - ty, L = Math.hypot(dx, dz);
        if (L < 0.6) {            // no run known: a plausible one so it still reads as a ramp
          L = Math.abs(yu - yl) * 1.4; dx = L; dz = 0;
          tx -= L / 2; bx += L / 2;
        }
        const nx = -dz / L * w / 2, nz = dx / L * w / 2;
        const v = [
          tx + nx, yu, ty + nz, tx - nx, yu, ty - nz,
          bx + nx, yl, by + nz, bx - nx, yl, by - nz,
        ];
        const g = new THREE.BufferGeometry();
        g.setAttribute('position', new THREE.Float32BufferAttribute(v, 3));
        g.setIndex([0, 1, 2, 1, 3, 2]);
        g.computeVertexNormals();
        const m = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ color: c.type === 'stairs' ? COL.stairs : COL.escalator, transparent: true, opacity: 0.85, side: THREE.DoubleSide }));
        add(m);
        const ln = new THREE.LineSegments(new THREE.EdgesGeometry(g), new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.5 }));
        add(ln);
        if (c.type === 'stairs') {
          // treads
          const N = Math.max(4, Math.min(16, Math.round(Math.abs(yu - yl) / 0.32)));
          const sv = [];
          for (let k = 1; k < N; k++) {
            const f = k / N, x = tx + dx * f, z = ty + dz * f, y = yu + (yl - yu) * f + 0.04;
            sv.push(x + nx, y, z + nz, x - nx, y, z - nz);
          }
          const sg = new THREE.BufferGeometry();
          sg.setAttribute('position', new THREE.Float32BufferAttribute(sv, 3));
          add(new THREE.LineSegments(sg, new THREE.LineBasicMaterial({ color: 0x3e2723, transparent: true, opacity: 0.7 })));
        } else if (c.dir === 'up' || c.dir === 'down') {
          // arrows along the escalator in its direction of travel
          const dv = new THREE.Vector3(dx, yl - yu, dz).normalize();
          if (c.dir === 'up') dv.negate();
          for (const f of [0.25, 0.5, 0.75]) {
            const cone = new THREE.Mesh(new THREE.ConeGeometry(0.42, 1.3, 10), new THREE.MeshBasicMaterial({ color: c.dir === 'up' ? COL.up : COL.down }));
            cone.position.set(tx + dx * f, yu + (yl - yu) * f + 0.55, ty + dz * f);
            cone.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dv);
            add(cone);
          }
        }
        const text = c.type === 'stairs' ? '楼梯' : c.dir === 'up' ? '扶梯↑' : c.dir === 'down' ? '扶梯↓' : '扶梯';
        cl.push({ text, x: (tx + bx) / 2, y: (yu + yl) / 2 + 1.0, z: (ty + by) / 2 });
      }
      // exits: pole up to street level
      for (const e of p.exits) {
        if (seenExit.has(String(e.id))) continue;
        seenExit.add(String(e.id));
        const y0 = Y(e.level);
        const [x, y] = T(e.x, e.y);
        const top = Math.max(y0 + 2.5, 0);
        const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.25, 0.25, top - y0, 10), new THREE.MeshStandardMaterial({ color: COL.exit }));
        pole.position.set(x, (y0 + top) / 2, y);
        add(pole);
        const dot = new THREE.Mesh(new THREE.CylinderGeometry(0.9, 0.9, 0.2, 20), new THREE.MeshBasicMaterial({ color: COL.exit }));
        dot.position.set(x, y0 + 0.12, y);
        add(dot);
        const lbl = labelSprite(e.label, { size: 1.15, bg: 'rgba(255,214,0,0.95)' });
        lbl.position.set(x, top + 1.2, y);
        add(lbl);
      }
      for (const g of p.gates) {
        const [x, y] = T(g.x, g.y);
        const m = new THREE.Mesh(new THREE.BoxGeometry(2.6, 1.1, 0.9), new THREE.MeshStandardMaterial({ color: COL.gate }));
        m.position.set(x, Y(g.level) + 0.55, y);
        add(m);
        const lbl = labelSprite('闸机', { size: 0.7, bg: 'rgba(255,236,179,0.95)' });
        lbl.position.set(x, Y(g.level) + 1.9, y);
        add(lbl);
      }
      for (const sc of p.security || []) {
        const [x, y] = T(sc.x, sc.y);
        const m = new THREE.Mesh(new THREE.BoxGeometry(2.4, 1.5, 1.4), new THREE.MeshStandardMaterial({ color: COL.security, transparent: true, opacity: sc.inferred ? 0.6 : 0.95 }));
        m.position.set(x, Y(sc.level) + 0.75, y);
        add(m);
        const lbl = labelSprite(sc.inferred ? '安检(估)' : '安检', { size: 0.7, bg: 'rgba(179,229,252,0.95)' });
        lbl.position.set(x, Y(sc.level) + 2.4, y);
        add(lbl);
      }
      for (const q of p.pois) {
        const [x, y] = T(q.x, q.y);
        const lbl = labelSprite(q.type === 'toilet' ? '卫生间' : q.type === 'service' ? '服务中心' : q.type, { size: 0.7 });
        lbl.position.set(x, Y(q.level) + 1.6, y);
        add(lbl);
      }
    });
    // units standing side by side share one label (e.g. "扶梯↑↓", "楼梯·扶梯")
    const groups = [];
    for (const c of cl) {
      const g = groups.find((q) => Math.hypot(q.x - c.x, q.z - c.z) < 3.2 && Math.abs(q.y - c.y) < 1.5);
      if (g) { g.texts.push(c.text); g.x = (g.x * (g.texts.length - 1) + c.x) / g.texts.length; g.z = (g.z * (g.texts.length - 1) + c.z) / g.texts.length; }
      else groups.push({ texts: [c.text], x: c.x, y: c.y, z: c.z });
    }
    for (const g of groups) {
      const esc = g.texts.filter((t) => t.startsWith('扶梯'));
      const arrows = [...new Set(esc.map((t) => t.slice(2)).filter(Boolean))].join('');
      const others = [...new Set(g.texts.filter((t) => !t.startsWith('扶梯')))];
      const text = [...(esc.length ? ['扶梯' + arrows] : []), ...others].join('·');
      const lbl = labelSprite(text, { size: 0.8 });
      lbl.position.set(g.x, g.y, g.z);
      add(lbl);
      this.labels.push(lbl);
    }
  }

  // ---------------------------------------------------------------- route
  // pts: [{x, y, level, pi}] in the metres of part pi, already ordered
  setRoute(pts, { color = COL.route } = {}) {
    if (this.route) { this.group.remove(this.route); this.route.traverse((o) => o.geometry && o.geometry.dispose()); }
    this.route = null;
    this._routePts = pts;
    this._routeColor = color;
    if (!pts || pts.length < 2) return;
    const g = new THREE.Group();
    const v = pts.map((q) => {
      const pi = q.pi || 0;
      const [X, Y] = this._tf(pi, q.x, q.y);
      return new THREE.Vector3(X, this._y(pi, q.level) + 0.45, Y);
    });
    const curve = new THREE.CatmullRomCurve3(v, false, 'catmullrom', 0.02);
    const tube = new THREE.Mesh(new THREE.TubeGeometry(curve, Math.min(600, v.length * 8), 0.28, 8, false),
      new THREE.MeshBasicMaterial({ color }));
    g.add(tube);
    const last = v[v.length - 1], prev = v[v.length - 2];
    const cone = new THREE.Mesh(new THREE.ConeGeometry(0.9, 2.2, 14), new THREE.MeshBasicMaterial({ color }));
    cone.position.copy(last);
    cone.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), last.clone().sub(prev).normalize());
    g.add(cone);
    const a = new THREE.Mesh(new THREE.SphereGeometry(0.8, 16, 12), new THREE.MeshBasicMaterial({ color: 0xffffff }));
    a.position.copy(v[0]);
    g.add(a);
    this.group.add(g);
    this.route = g;
    this._requestRender();
  }

  // highlight one car (index from the head) and one door on a track
  highlight(trackId, carFromHead, doorIndex) {
    this._hi = [trackId, carFromHead, doorIndex];
    for (const [key, cars] of this.cars) {
      const id = this.carIds.get(key);
      cars.forEach((m, i) => {
        const hi = id === trackId && i === carFromHead - 1;
        m.material.color.setHex(hi ? COL.carHi : COL.car);
        m.material.opacity = hi ? 0.95 : (id === trackId ? 0.5 : 0.25);
      });
    }
    for (const [key, marks] of this.doorMarks) {
      const id = this.doorIds.get(key);
      marks.forEach((m, i) => {
        const hi = id === trackId && i === doorIndex;
        m.material.color.setHex(hi ? 0xff1744 : COL.door);
        m.scale.set(hi ? 1.8 : 1, hi ? 3 : 1, hi ? 2.4 : 1);
      });
    }
    this._requestRender();
  }

  // --------------------------------------------------------------- camera
  _fit() {
    this.box = new THREE.Box3().setFromObject(this.group);
    this._focus = null;
    this.phi = 1.12;           // polar angle from vertical (oblique: the floors separate on screen)
    this._frame(this.box);
  }

  _frame(box) {
    this.center = box.getCenter(new THREE.Vector3());
    this.target = this.center.clone();
    this.theta = this._autoTheta(box);
    this._fitRadius(box);
    this._apply();
  }

  // the long axis runs across a wide view and up a tall one
  _autoTheta(box) {
    const sx = box.max.x - box.min.x, sz = box.max.z - box.min.z;
    const wide = (this._aspect || 1) >= 0.9;
    return ((sx >= sz) === wide) ? 0 : Math.PI / 2;
  }

  // whole station again
  reset() {
    this._focus = null;
    this._userMoved = false;
    this._frame(this.box);
  }

  // frame the walking route and the highlighted car / door instead of the
  // whole station, so the part that matters fills the view
  focusRoute() {
    const pts = [];
    for (const q of this._routePts || []) {
      const [X, Y] = this._tf(q.pi || 0, q.x, q.y);
      pts.push(new THREE.Vector3(X, this._y(q.pi || 0, q.level), Y));
    }
    if (this._hi) {
      for (const [key, marks] of this.doorMarks) {
        if (this.doorIds.get(key) !== this._hi[0]) continue;
        const m = marks[this._hi[2]];
        if (m) pts.push(m.position.clone());
      }
      for (const [key, cars] of this.cars) {
        if (this.carIds.get(key) !== this._hi[0]) continue;
        const c = cars[this._hi[1] - 1];
        if (c) pts.push(c.position.clone());
      }
    }
    if (pts.length < 2) { this.reset(); return; }
    const b = new THREE.Box3();
    for (const q of pts) b.expandByPoint(q);
    b.expandByScalar(5);
    this._focus = b;
    this._userMoved = false;
    this._frame(b);
  }

  // smallest orbit radius that keeps the whole station in view
  _fitRadius(box = this._focus || this.box) {
    const cam = this.camera;
    const tv = Math.tan(THREE.MathUtils.degToRad(cam.fov / 2));
    const th = tv * cam.aspect;
    const dir = new THREE.Vector3(Math.sin(this.phi) * Math.sin(this.theta), Math.cos(this.phi), Math.sin(this.phi) * Math.cos(this.theta));
    const fwd = dir.clone().negate();
    const right = new THREE.Vector3().crossVectors(fwd, new THREE.Vector3(0, 1, 0)).normalize();
    const up = new THREE.Vector3().crossVectors(right, fwd).normalize();
    const b = box;
    let d = 10;
    for (const x of [b.min.x, b.max.x]) for (const y of [b.min.y, b.max.y]) for (const z of [b.min.z, b.max.z]) {
      const v = new THREE.Vector3(x, y, z).sub(this.target);
      const px = Math.abs(v.dot(right)), py = Math.abs(v.dot(up)), pz = v.dot(dir);
      d = Math.max(d, px / th - pz, py / tv - pz);
    }
    this.radius = d * 1.06;
  }

  _apply() {
    const { radius: r, theta, phi, target } = this;
    this.camera.position.set(
      target.x + r * Math.sin(phi) * Math.sin(theta),
      target.y + r * Math.cos(phi),
      target.z + r * Math.sin(phi) * Math.cos(theta));
    this.camera.lookAt(target);
    this.camera.updateMatrix();
    this._requestRender();
  }

  setExplode(k) {
    this.explode = k;
    // rebuild everything (cheap enough)
    this.group.clear();
    this.cars.clear(); this.carIds.clear(); this.doorMarks.clear(); this.doorIds.clear(); this.labelSprites = [];
    this._build();
    this._labelScale(this.el.clientWidth || 300, this.el.clientHeight || 220);
    if (this._routePts) this.setRoute(this._routePts, { color: this._routeColor });
    if (this._hi) this.highlight(...this._hi);
    this._apply();
  }

  resize() {
    const w = this.el.clientWidth || 300, h = this.el.clientHeight || 220;
    this.renderer.setSize(w, h, false);
    this.renderer.domElement.style.width = '100%';
    this.renderer.domElement.style.height = '100%';
    const first = !this._sized;
    this._sized = true;
    this._aspect = w / h;
    this._labelScale(w, h);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    if (first || this._userMoved !== true) {
      const box = this._focus || this.box;
      this.theta = this._autoTheta(box);
      this._fitRadius(box);
      this._apply();
    } else this._requestRender();
  }

  // label height on screen: about 4.5% of the shorter side, at least 14 px
  _labelScale(w, h) {
    const px = Math.max(14, Math.min(w, h) * 0.045);
    this.ls = px * 0.404 / Math.min(w, h);
    for (const sp of this.labelSprites) {
      const k = this.ls * (sp.userData.k || 1);
      sp.scale.set(sp.userData.aspect * k, k, 1);
    }
  }

  _clampRadius(r) { return Math.max(8, Math.min(2500, r)); }

  // drag the map by screen pixels (it follows the fingers)
  _panBy(dx, dy) {
    const k = this.radius * 0.0016;
    const right = new THREE.Vector3().setFromMatrixColumn(this.camera.matrix, 0);
    const fwd = new THREE.Vector3().setFromMatrixColumn(this.camera.matrix, 2);
    fwd.y = 0; fwd.normalize();                 // from the target back to the camera
    this.target.addScaledVector(right, -dx * k).addScaledVector(fwd, -dy * k);
    this._apply();
  }

  // zoom about the point under the finger
  _zoomAt(clientX, clientY, factor) {
    const r = this.renderer.domElement.getBoundingClientRect();
    const ndc = new THREE.Vector2(((clientX - r.left) / r.width) * 2 - 1, -((clientY - r.top) / r.height) * 2 + 1);
    const ray = new THREE.Raycaster();
    ray.setFromCamera(ndc, this.camera);
    const hit = new THREE.Vector3();
    if (ray.ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 1, 0), -this.target.y), hit)) {
      this.target.lerp(hit, 1 - factor);
    }
    this.radius = this._clampRadius(this.radius * factor);
    this._userMoved = true;
    this._apply();
  }

  // One finger: drag = rotate, long-press then drag = move the map, double tap
  // = zoom in.  Two fingers: pinch = zoom, drag = move the map, tap = zoom out.
  _bindControls() {
    const dom = this.renderer.domElement;
    const pts = new Map();
    let last = null, downT = 0, moved = false, multi = false, pan = false, lp = null, lastTap = null;
    const center = () => {
      let x = 0, y = 0;
      for (const q of pts.values()) { x += q.x; y += q.y; }
      const n = pts.size || 1;
      return { x: x / n, y: y / n };
    };
    const pinch = () => {
      if (pts.size < 2) return 0;
      const [a, b] = [...pts.values()];
      return Math.hypot(a.x - b.x, a.y - b.y);
    };
    dom.addEventListener('pointerdown', (e) => {
      try { dom.setPointerCapture(e.pointerId); } catch (err) { /* synthetic pointer */ }
      pts.set(e.pointerId, { x: e.clientX, y: e.clientY, sx: e.clientX, sy: e.clientY });
      this._userMoved = true;
      if (pts.size === 1) {
        downT = performance.now(); moved = false; multi = false; pan = false;
        lp = setTimeout(() => {
          if (!moved && pts.size === 1) { pan = true; if (navigator.vibrate) navigator.vibrate(12); }
        }, 380);
      } else {
        multi = true;
        clearTimeout(lp);
      }
      const c = center();
      last = { d: pinch(), cx: c.x, cy: c.y };
    });
    dom.addEventListener('pointermove', (e) => {
      const q = pts.get(e.pointerId);
      if (!q) return;
      q.x = e.clientX; q.y = e.clientY;
      if (!moved && Math.hypot(q.x - q.sx, q.y - q.sy) > 8) { moved = true; clearTimeout(lp); }
      const c = center();
      if (pts.size === 1) {
        if (pan) this._panBy(c.x - last.cx, c.y - last.cy);
        else if (moved) {
          this.theta -= (c.x - last.cx) * 0.008;
          this.phi = Math.max(0.08, Math.min(1.5, this.phi - (c.y - last.cy) * 0.006));
          this._apply();
        }
      } else {
        const d = pinch();
        if (last.d > 0 && d > 0) this.radius = this._clampRadius(this.radius * last.d / d);
        this._panBy(c.x - last.cx, c.y - last.cy);
      }
      last = { d: pinch(), cx: c.x, cy: c.y };
    });
    const onUp = (e) => {
      if (!pts.has(e.pointerId)) return;
      const dt = performance.now() - downT;
      pts.delete(e.pointerId);
      clearTimeout(lp);
      if (pts.size === 0) {
        const now = performance.now();
        if (multi && dt < 320 && !moved) {                       // two-finger tap: zoom out
          this.radius = this._clampRadius(this.radius * 1.7);
          this._apply();
        } else if (!multi && !pan && !moved) {                  // double tap: zoom in
          if (lastTap && now - lastTap.t < 320 && Math.hypot(e.clientX - lastTap.x, e.clientY - lastTap.y) < 40) {
            this._zoomAt(e.clientX, e.clientY, 0.55);
            lastTap = null;
          } else lastTap = { t: now, x: e.clientX, y: e.clientY };
        }
        pan = false;
      } else {
        const c = center();
        last = { d: 0, cx: c.x, cy: c.y };
      }
    };
    dom.addEventListener('pointerup', onUp);
    dom.addEventListener('pointercancel', onUp);
    dom.addEventListener('wheel', (e) => {
      e.preventDefault();
      this._userMoved = true;
      this.radius = this._clampRadius(this.radius * (e.deltaY > 0 ? 1.1 : 0.9));
      this._apply();
    }, { passive: false });
    // a double tap must not select text or zoom the page
    dom.addEventListener('dblclick', (e) => e.preventDefault());
  }
}
