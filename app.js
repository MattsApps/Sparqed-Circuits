/* SparQED Circuits
 * © 2026 Targle’s Apps. All rights reserved.
 * Interface (build 1: sandbox)
 * Sections: state & undo · geometry & hit tests · drawing · interaction ·
 * takeover · animation loop · layout · start-up.
 * The circuit model is shared by both views; each view just draws it in a
 * different style (realistic board or IEC schematic).
 */
(function () {
  'use strict';
  const Sim = window.SparqedSim;
  const N = 25;                       // 25 × 25 anchor points, coordinates 0..24
  const SPAN = 1;                     // terminals sit 1 unit either side of a part's centre
  const DIRS = Sim.DIRS;

  // ───────────────────────── State & undo ─────────────────────────
  let state = { parts: [], wires: [], nextId: 1 };
  let mode = 'build';                 // 'build' | 'test'
  let view = 'both';                  // 'board' | 'both' | 'schematic'
  let showVoltage = true;
  let pending = null;                 // [x,y] anchor waiting for a second tap
  let drag = null;                    // active pointer drag
  let armed = null;                   // part type picked by tapping the drawer, waiting for a tap on the board
  let hover = null;                   // mouse-hover preview while a part is armed
  let sim = Sim.solve(state);
  let takeover = null;
  const undoStack = [];
  let dirty = true;

  const $ = s => document.querySelector(s);
  const svgs = [$('#boardSvg'), $('#schemSvg')];

  function snapshot() { return JSON.stringify(state); }
  function pushUndo() {
    undoStack.push(snapshot());
    if (undoStack.length > 300) undoStack.shift();
    $('#undoBtn').disabled = false;
  }
  function undo() {
    if (!undoStack.length) return;
    state = JSON.parse(undoStack.pop());
    pending = null;
    endTakeover();
    $('#undoBtn').disabled = !undoStack.length;
    resim();
  }
  function resim() {
    sim = Sim.solve(state);
    if (sim.takeover) startTakeover(sim.takeover);
    dirty = true;
  }

  // ───────────────────────── Geometry & hit tests ─────────────────────────
  const same = (a, b) => a && b && a[0] === b[0] && a[1] === b[1];
  const inGrid = pt => pt[0] >= 0 && pt[1] >= 0 && pt[0] < N && pt[1] < N;
  function anchorsOf(p) { const [t1, t2] = Sim.terminals(p); return [t1, [p.x, p.y], t2]; }
  function isPartCentre(pt, ignoreId) { return state.parts.some(q => q.id !== ignoreId && q.x === pt[0] && q.y === pt[1]); }
  function isOccupied(pt) {
    return state.wires.some(w => same(w.a, pt) || same(w.b, pt)) ||
      state.parts.some(p => Sim.terminals(p).some(t => same(t, pt)));
  }
  function canPlace(type, x, y, rot, ignoreId) {
    const probe = { type, x, y, rot };
    const mine = anchorsOf(probe);
    if (!mine.every(inGrid)) return false;
    const c = [x, y];
    for (const q of state.parts) {
      if (q.id === ignoreId) continue;
      if (anchorsOf(q).some(a => same(a, c))) return false;            // my body on another part
      if (Sim.terminals(probe).some(t => same(t, [q.x, q.y]))) return false; // my end on another body
    }
    if (state.wires.some(w => same(w.a, c) || same(w.b, c))) return false;
    return true;
  }
  const HALF_WIDTH = { cell: 0.38, bulb: 0.52, switch: 0.4, ammeter: 0.7, voltmeter: 0.7 };
  function hitPart(pt) {
    let best = null, bestD = Infinity;
    for (const p of state.parts) {
      const d = DIRS[p.rot % 4];
      const dx = pt.x - p.x, dy = pt.y - p.y;
      const along = dx * d[0] + dy * d[1];
      const across = Math.abs(-dx * d[1] + dy * d[0]);
      if (Math.abs(along) <= 0.72 && across <= HALF_WIDTH[p.type]) {
        const dist = Math.hypot(dx, dy);
        if (dist < bestD) { bestD = dist; best = p; }
      }
    }
    return best;
  }
  function nearestAnchor(pt, maxD) {
    const a = [Math.round(pt.x), Math.round(pt.y)];
    if (!inGrid(a)) return null;
    return Math.hypot(pt.x - a[0], pt.y - a[1]) <= maxD ? a : null;
  }
  function hitWire(pt) {
    let best = null, bestD = Infinity;
    for (const w of state.wires) {
      const ax = w.a[0], ay = w.a[1], bx = w.b[0], by = w.b[1];
      const len = Math.hypot(bx - ax, by - ay);
      const ux = (bx - ax) / len, uy = (by - ay) / len;
      const s = (pt.x - ax) * ux + (pt.y - ay) * uy;
      const across = Math.abs(-(pt.x - ax) * uy + (pt.y - ay) * ux);
      const edge = Math.min(0.3, len / 3);
      if (s > edge && s < len - edge && across < 0.38 && across < bestD) { bestD = across; best = w; }
    }
    return best;
  }

  // ───────────────────────── Drawing ─────────────────────────
  const COL = {
    red: [214, 40, 40], black: [20, 20, 22],
    grey: '#b3bac3', neutral: '#4f5b69',
    dot: '#ffd84d', dotStroke: '#8a6a00', race: '#ff9f1c'
  };
  const lerp = (a, b, t) => a + (b - a) * t;
  function rgb(c) { return `rgb(${c.map(Math.round).join(',')})`; }
  function mix(c1, c2, t) { return [0, 1, 2].map(i => lerp(c1[i], c2[i], t)); }
  function hex(h) { return [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16)); }
  function shadeColour(t) { return rgb(mix(COL.red, COL.black, Math.min(1, Math.max(0, t)))); }

  function wireColour(id) {   // id = wire segment id
    if (!showVoltage) return COL.neutral;
    const r = sim.wires[id];
    if (!r || !r.flowing || r.shadeA === null) return COL.grey;
    return shadeColour((r.shadeA + r.shadeB) / 2);
  }
  function fmt(v) { const a = Math.abs(v) < 0.005 ? 0 : v; return (a < 0 ? '−' : '') + Math.abs(a).toFixed(2); }

  // Bulb appearance from light output (fraction of rated). Colour follows a log
  // scale because the eye sees a faint orange glow long before much light comes out.
  const FIL_STOPS = [[0, '#6a6f75'], [0.25, '#7d2a1c'], [0.5, '#d9501f'], [0.75, '#ffa53a'], [1, '#fff4cc']];
  function filamentColour(light) {
    const s = Math.max(0, Math.min(1, (Math.log10(Math.max(light, 1e-6)) + 2.5) / 2.5));
    for (let i = 1; i < FIL_STOPS.length; i++) {
      if (s <= FIL_STOPS[i][0]) {
        const [s0, c0] = FIL_STOPS[i - 1], [s1, c1] = FIL_STOPS[i];
        return rgb(mix(hex(c0), hex(c1), (s - s0) / (s1 - s0)));
      }
    }
    return FIL_STOPS[FIL_STOPS.length - 1][1];
  }

  /** Returns {body, label}: body is drawn in local coords (axis +x, t1 at −1),
   *  label is drawn upright in board coords. */
  function partSVG(p, r, style) {
    const deg = (p.rot % 4) * 90;
    const d = DIRS[p.rot % 4];
    const vertical = d[0] === 0;
    const at = (along, across = 0) => [p.x + d[0] * along - d[1] * across, p.y + d[1] * along + d[0] * across];
    const lead = (x1, x2, w, c) => `<line x1="${x1}" y1="0" x2="${x2}" y2="0" stroke="${c}" stroke-width="${w}" stroke-linecap="round"/>`;
    let body = '', label = '';
    const light = r && r.light ? r.light : 0;
    if (style === 'board') {
      const metal = '#9aa3ad';
      switch (p.type) {
        case 'cell': {
          body = lead(-1, -0.85, 0.12, metal) + lead(0.75, 1, 0.12, metal) +
            `<rect x="-0.93" y="-0.11" width="0.16" height="0.22" rx="0.03" fill="#c9ced6"/>` +
            `<rect x="-0.8" y="-0.3" width="1.58" height="0.6" rx="0.1" fill="#2b2f36"/>` +
            `<rect x="-0.8" y="-0.3" width="0.52" height="0.6" rx="0.1" fill="#d0843c"/>` +
            `<rect x="-0.4" y="-0.3" width="0.12" height="0.6" fill="#d0843c"/>` +
            `<rect x="0.72" y="-0.24" width="0.06" height="0.48" fill="#8b939c"/>` +
            `<rect x="-0.78" y="-0.27" width="1.52" height="0.13" rx="0.06" fill="#fff" opacity="0.13"/>`;
          const [px, py] = at(-0.53), [mx, my] = at(0.36);
          label = txt(px, py, '+', 0.42, '#fff', 700) + txt(mx, my, '−', 0.42, '#fff', 700);
          break;
        }
        case 'bulb': {
          const haloOp = Math.min(0.6, light * 0.6);
          const haloR = 0.48 + 0.42 * Math.sqrt(Math.min(1.5, light));
          const glass = rgb(mix(hex('#eef3f7'), hex('#fff0b0'), Math.min(1, light)));
          body = lead(-1, -0.7, 0.12, metal) + lead(0.7, 1, 0.12, metal) +
            (haloOp > 0.01 ? `<circle r="${haloR.toFixed(3)}" fill="#ffd36b" opacity="${haloOp.toFixed(3)}"/>` : '') +
            `<rect x="-0.72" y="-0.28" width="1.44" height="0.56" rx="0.13" fill="#6b7480"/>` +
            `<circle cx="-0.53" r="0.11" fill="#c9ced6"/><circle cx="0.53" r="0.11" fill="#c9ced6"/>` +
            `<circle r="0.44" fill="${glass}" stroke="#a6b1bd" stroke-width="0.04"/>` +
            `<path d="M-0.24 0.06 l0.08 -0.15 l0.08 0.15 l0.08 -0.15 l0.08 0.15 l0.08 -0.15 l0.08 0.15" fill="none" stroke="${filamentColour(light)}" stroke-width="0.055" stroke-linejoin="round"/>`;
          break;
        }
        case 'switch': {
          const ang = p.on ? 0 : -34;
          body = lead(-1, -0.6, 0.12, metal) + lead(0.6, 1, 0.12, metal) +
            `<rect x="-0.82" y="-0.32" width="1.64" height="0.64" rx="0.13" fill="#3d4b5c"/>` +
            `<circle cx="-0.56" r="0.13" fill="#c9ced6"/><circle cx="0.56" r="0.13" fill="#c9ced6"/>` +
            `<g transform="rotate(${ang} -0.56 0)"><line x1="-0.56" y1="0" x2="0.6" y2="0" stroke="#e8ebee" stroke-width="0.13" stroke-linecap="round"/>` +
            `<circle cx="0.6" r="0.11" fill="#e05d44"/></g>`;
          break;
        }
        case 'ammeter':
        case 'voltmeter': {
          const am = p.type === 'ammeter';
          const fill = am ? '#f2b134' : '#5bb5c9', edge = am ? '#b37c12' : '#2f7f92';
          body = lead(-1, -0.6, 0.12, metal) + lead(0.6, 1, 0.12, metal) +
            `<rect x="-0.68" y="-0.68" width="1.36" height="1.36" rx="0.2" fill="${fill}" stroke="${edge}" stroke-width="0.05"/>` +
            `<circle cx="-0.8" r="0.13" fill="#d63a2f"/><circle cx="0.8" r="0.13" fill="#222"/>`;
          const val = r && r.reading !== undefined ? fmt(r.reading) : '0.00';
          label = `<rect x="${p.x - 0.56}" y="${p.y - 0.4}" width="1.12" height="0.5" rx="0.07" fill="#d3e3bd" stroke="#5d6b4f" stroke-width="0.03"/>` +
            txt(p.x, p.y - 0.15, val, 0.3, '#1d2a16', 700, 'readout') +
            txt(p.x, p.y + 0.38, am ? 'A' : 'V', 0.3, '#1f2933', 700);
          break;
        }
      }
    } else {
      const ink = '#222', sw = 0.085;
      const nrm = vertical ? [1, 0] : [0, -1];     // side for labels: above, or right
      const side = (along, dist) => [p.x + d[0] * along + nrm[0] * dist, p.y + d[1] * along + nrm[1] * dist];
      const anchor = vertical ? 'start' : 'middle';
      switch (p.type) {
        case 'cell': {
          body = lead(-1, -0.12, sw, ink) + lead(0.12, 1, sw, ink) +
            `<line x1="-0.12" y1="-0.48" x2="-0.12" y2="0.48" stroke="${ink}" stroke-width="0.08"/>` +
            `<rect x="0.04" y="-0.24" width="0.17" height="0.48" fill="${ink}"/>`;
          const [lx, ly] = side(-0.42, 0.62);
          label = txt(lx, ly, '+', 0.36, ink, 700);
          break;
        }
        case 'bulb': {
          const k = 0.42 * Math.SQRT1_2;
          body = lead(-1, -0.42, sw, ink) + lead(0.42, 1, sw, ink) +
            `<circle r="0.42" fill="#ffd36b" fill-opacity="${Math.min(0.9, light * 0.75).toFixed(3)}" stroke="${ink}" stroke-width="${sw}"/>` +
            `<line x1="${-k}" y1="${-k}" x2="${k}" y2="${k}" stroke="${ink}" stroke-width="${sw}"/>` +
            `<line x1="${-k}" y1="${k}" x2="${k}" y2="${-k}" stroke="${ink}" stroke-width="${sw}"/>`;
          break;
        }
        case 'switch': {
          body = lead(-1, -0.5, sw, ink) + lead(0.5, 1, sw, ink) +
            `<circle cx="-0.5" r="0.08" fill="#fff" stroke="${ink}" stroke-width="0.06"/>` +
            `<circle cx="0.5" r="0.08" fill="#fff" stroke="${ink}" stroke-width="0.06"/>` +
            (p.on ? `<line x1="-0.44" y1="0" x2="0.44" y2="0" stroke="${ink}" stroke-width="${sw}" stroke-linecap="round"/>`
                  : `<line x1="-0.45" y1="-0.03" x2="0.42" y2="-0.46" stroke="${ink}" stroke-width="${sw}" stroke-linecap="round"/>`);
          break;
        }
        case 'ammeter':
        case 'voltmeter': {
          const am = p.type === 'ammeter';
          body = lead(-1, -0.42, sw, ink) + lead(0.42, 1, sw, ink) +
            `<circle r="0.42" fill="#fff" stroke="${ink}" stroke-width="${sw}"/>`;
          const val = (r && r.reading !== undefined ? fmt(r.reading) : '0.00') + (am ? ' A' : ' V');
          const [lx, ly] = side(0, vertical ? 0.62 : 0.72);
          const [px, py] = side(-0.7, 0.32);
          label = txt(p.x, p.y + 0.01, am ? 'A' : 'V', 0.42, ink, 700) +
            txt(px, py, '+', 0.3, ink, 700) +
            txt(lx, ly, val, 0.34, '#1d3557', 700, 'readout', anchor);
          break;
        }
      }
    }
    return { body: `<g transform="translate(${p.x} ${p.y}) rotate(${deg})">${body}</g>`, label };
  }
  function txt(x, y, s, size, fill, weight, cls, anchor) {
    return `<text x="${x.toFixed(3)}" y="${y.toFixed(3)}" font-size="${size}" fill="${fill}" font-weight="${weight || 400}"` +
      ` text-anchor="${anchor || 'middle'}" dominant-baseline="central"${cls ? ` class="${cls}"` : ''}>${s}</text>`;
  }

  function setupSvg(svg) {
    const board = svg.dataset.style === 'board';
    let grid = '';
    const r = board ? 0.075 : 0.05, f = board ? '#c3cad3' : '#dde2e8';
    for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) grid += `<circle cx="${x}" cy="${y}" r="${r}" fill="${f}"/>`;
    svg.innerHTML =
      `<rect x="-0.6" y="-0.6" width="${N + 0.2}" height="${N + 0.2}" rx="0.6" fill="${board ? '#fbfcfd' : '#ffffff'}" stroke="#d5dbe3" stroke-width="0.06"/>` +
      `<g class="grid">${grid}</g><g class="wires"></g><g class="dots"></g><g class="parts"></g><g class="labels"></g><g class="ui"></g>`;
    svg._wires = svg.querySelector('.wires');
    svg._dots = svg.querySelector('.dots');
    svg._parts = svg.querySelector('.parts');
    svg._labels = svg.querySelector('.labels');
    svg._ui = svg.querySelector('.ui');
  }

  // Parameter (0..1) along segment s where it properly crosses segment t, or null.
  function crossT(s, t) {
    const [ax, ay] = s.a, [bx, by] = s.b, [cx, cy] = t.a, [dx, dy] = t.b;
    const rX = bx - ax, rY = by - ay, sX = dx - cx, sY = dy - cy;
    const den = rX * sY - rY * sX;
    if (den === 0) return null;
    const u = ((cx - ax) * sY - (cy - ay) * sX) / den, v = ((cx - ax) * rY - (cy - ay) * rX) / den;
    const e = 1e-6;
    return (u <= e || u >= 1 - e || v <= e || v >= 1 - e) ? null : u;
  }
  // Straight wire path with a small upside-down-U hop at each crossing.
  // Drawn left→right (or top→bottom) so hops bulge up on flat wires and right on upright ones.
  function wirePath(a, b, ts, r) {
    let [ax, ay] = a, [bx, by] = b;
    if (bx < ax || (bx === ax && by < ay)) { [ax, ay, bx, by] = [bx, by, ax, ay]; ts = ts.map(t => 1 - t); }
    if (!ts.length) return `M${ax} ${ay} L${bx} ${by}`;
    const len = Math.hypot(bx - ax, by - ay), ux = (bx - ax) / len, uy = (by - ay) / len;
    const rr = Math.min(r, len / 4);
    let d = `M${ax} ${ay}`;
    for (const t of ts.slice().sort((p, q) => p - q)) {
      const px = ax + ux * t * len, py = ay + uy * t * len;
      d += ` L${(px - ux * rr).toFixed(3)} ${(py - uy * rr).toFixed(3)} A${rr} ${rr} 0 0 1 ${(px + ux * rr).toFixed(3)} ${(py + uy * rr).toFixed(3)}`;
    }
    return d + ` L${bx} ${by}`;
  }

  function render() {
    const path = takeover ? takeover.path : null;
    const segs = Sim.splitWires(state);
    const dim = id => (path && !path.has(id) ? ' class="dimmed"' : '');
    for (const svg of svgs) {
      if (svg.closest('.pane').hidden) continue;
      const style = svg.dataset.style;
      const board = style === 'board';
      // Wires
      let w = '';
      const hopR = board ? 0.32 : 0.26;
      segs.forEach((sg, i) => {
        const c = wireColour(sg.id);
        const [ax, ay] = sg.a, [bx, by] = sg.b;
        // Where this wire crosses an earlier one (without joining), it hops over it.
        const ts = [];
        for (let j = 0; j < i; j++) { const t = crossT(sg, segs[j]); if (t !== null) ts.push(t); }
        const d = wirePath(sg.a, sg.b, ts, hopR);
        const glow = path && path.has(sg.id) ? `<path d="${d}" fill="none" stroke="#ffc94d" stroke-opacity="0.55" stroke-width="${board ? 0.55 : 0.4}" stroke-linecap="round"/>` : '';
        w += `<g${dim(sg.id)}>${glow}<path d="${d}" fill="none" stroke="${c}" stroke-width="${board ? 0.2 : 0.085}" stroke-linecap="round" stroke-linejoin="round"/>` +
          (board ? `<circle cx="${ax}" cy="${ay}" r="0.14" fill="${c}"/><circle cx="${bx}" cy="${by}" r="0.14" fill="${c}"/>` : '') + `</g>`;
      });
      if (!board) w += junctionDots(segs);
      svg._wires.innerHTML = w;
      // Parts
      let pb = '', lb = '';
      for (const p of state.parts) {
        const moving = drag && drag.kind === 'move' && drag.id === p.id && drag.moved;
        const { body, label } = partSVG(p, sim.parts[p.id], style);
        const op = moving ? ' opacity="0.3"' : '';
        pb += `<g${dim(p.id)}${op}>${body}</g>`;
        lb += `<g${dim(p.id)}${op}>${label}</g>`;
      }
      // Drag preview
      const pv = drag && drag.preview && !drag.preview.off ? drag.preview : (!drag && armed && hover ? hover : null);
      if (pv) {
        const pr = pv;
        const ghost = { id: '_preview', type: pr.type, x: pr.x, y: pr.y, rot: pr.rot, on: pr.on };
        const { body, label } = partSVG(ghost, null, style);
        const filter = pr.valid ? '' : ' style="filter:grayscale(1)"';
        pb += `<g opacity="${pr.valid ? 0.75 : 0.35}"${filter}>${body}</g>`;
        lb += `<g opacity="${pr.valid ? 0.75 : 0.35}">${label}</g>`;
      }
      svg._parts.innerHTML = pb;
      svg._labels.innerHTML = lb;
      // Pending wire ring
      svg._ui.innerHTML = pending
        ? `<circle class="ring-fill" cx="${pending[0]}" cy="${pending[1]}" r="0.42"/><circle class="ring" cx="${pending[0]}" cy="${pending[1]}" r="0.42"/>`
        : '';
    }
  }
  function junctionDots(segs) {
    const count = {};
    const add = pt => { const k = pt[0] + ',' + pt[1]; count[k] = (count[k] || 0) + 1; };
    segs.forEach(w => { add(w.a); add(w.b); });
    state.parts.forEach(p => Sim.terminals(p).forEach(add));
    let s = '';
    for (const k in count) {
      if (count[k] < 3) continue;
      const [x, y] = k.split(',').map(Number);
      const node = sim.nodes[k];
      const c = !showVoltage ? COL.neutral : (node && node.shade !== null && nodeFlowing(k) ? shadeColour(node.shade) : COL.grey);
      s += `<circle cx="${x}" cy="${y}" r="0.15" fill="${c}"/>`;
    }
    return s;
  }
  function nodeFlowing(k) { return sim.elems.some(e => e.kind === 'wire' && e.flowing && (e.a === k || e.b === k)); }

  // ───────────────────────── Interaction ─────────────────────────
  function toGrid(svg, e) {
    const pt = svg.createSVGPoint();
    pt.x = e.clientX; pt.y = e.clientY;
    return pt.matrixTransform(svg.getScreenCTM().inverse());
  }
  function viewUnder(e) {
    const el = document.elementFromPoint(e.clientX, e.clientY);
    const svg = el && el.closest ? el.closest('svg.view') : null;
    return svg && !svg.closest('.pane').hidden ? svg : null;
  }
  const moveThreshold = () => Math.min(innerWidth, innerHeight) * 0.012;

  function onViewDown(e, svg) {
    if (takeover || drag || (e.pointerType === 'mouse' && e.button !== 0)) return;
    e.preventDefault();
    const p = toGrid(svg, e);
    if (mode === 'test') {
      const part = hitPart(p);
      if (part && part.type === 'switch') {
        pushUndo();
        part.on = !part.on;
        resim();
      } else if (part || hitWire(p) || nearestAnchor(p, 0.45)) {
        toast(part ? 'In Test mode, tap a switch to flip it' : 'Switch to Build to change the circuit');
      }
      return;
    }
    if (armed) {
      const x = Math.round(p.x), y = Math.round(p.y);
      if (canPlace(armed, x, y, 0, null)) {
        pushUndo();
        state.parts.push({ id: 'p' + state.nextId++, type: armed, x, y, rot: 0, on: true });
        setArmed(null);
        resim();
      } else toast('There’s no room there');
      return;
    }
    if (pending) {
      const a = nearestAnchor(p, 0.6);
      if (a && !isPartCentre(a) && !same(a, pending)) addWire(pending, a);
      pending = null;
      dirty = true;
      return;
    }
    const part = hitPart(p);
    if (part) {
      drag = { kind: 'move', id: part.id, type: part.type, rot: part.rot, on: part.on, pointerId: e.pointerId, sx: e.clientX, sy: e.clientY, moved: false, preview: null };
      return;
    }
    const occ = nearestAnchor(p, 0.4);
    if (occ && isOccupied(occ) && !isPartCentre(occ)) { pending = occ; dirty = true; return; }
    const wire = hitWire(p);
    if (wire) {
      pushUndo();
      state.wires = state.wires.filter(w => w !== wire);
      resim();
      return;
    }
    const a = nearestAnchor(p, 0.5);
    if (a && !isPartCentre(a)) { pending = a; dirty = true; }
  }

  function onDrawerDown(e, type) {
    if (takeover || drag) return;
    e.preventDefault();
    if (mode === 'test') { toast('Switch to Build to add parts'); return; }
    pending = null;
    hover = null;
    drag = { kind: 'new', type, rot: 0, on: true, pointerId: e.pointerId, sx: e.clientX, sy: e.clientY, moved: false, preview: null };
    dirty = true;
  }

  function onMove(e) {
    if (!drag && armed && e.pointerType === 'mouse') {
      const svg = viewUnder(e);
      let h = null;
      if (svg) {
        const p = toGrid(svg, e);
        const x = Math.round(p.x), y = Math.round(p.y);
        if (x >= 0 && y >= 0 && x < N && y < N) h = { type: armed, rot: 0, on: true, x, y, off: false, valid: canPlace(armed, x, y, 0, null) };
      }
      if (JSON.stringify(h) !== JSON.stringify(hover)) { hover = h; dirty = true; }
      return;
    }
    if (!drag || e.pointerId !== drag.pointerId) return;
    if (!drag.moved && Math.hypot(e.clientX - drag.sx, e.clientY - drag.sy) > moveThreshold()) { drag.moved = true; if (armed) setArmed(null); }
    if (!drag.moved) return;
    const svg = viewUnder(e);
    let preview = { type: drag.type, rot: drag.rot, on: drag.on, off: true };
    if (svg) {
      const p = toGrid(svg, e);
      const off = p.x < -0.7 || p.y < -0.7 || p.x > N - 0.3 || p.y > N - 0.3;
      if (!off) {
        const x = Math.round(p.x), y = Math.round(p.y);
        preview = { type: drag.type, rot: drag.rot, on: drag.on, x, y, off: false,
          valid: canPlace(drag.type, x, y, drag.rot, drag.kind === 'move' ? drag.id : null) };
      }
    }
    drag.preview = preview;
    showGhost(preview.off ? e : null);
    dirty = true;
  }

  function onUp(e) {
    if (!drag || e.pointerId !== drag.pointerId) return;
    const d = drag;
    drag = null;
    showGhost(null);
    if (e.type === 'pointercancel') { dirty = true; return; }
    if (d.kind === 'move') {
      const part = state.parts.find(p => p.id === d.id);
      if (!d.moved) {
        const rot = (part.rot + 1) % 4;
        if (canPlace(part.type, part.x, part.y, rot, part.id)) { pushUndo(); part.rot = rot; resim(); }
        else toast('No room to turn it here');
      } else if (d.preview.off) {
        pushUndo();
        state.parts = state.parts.filter(p => p !== part);
        resim();
      } else if (d.preview.valid) {
        if (d.preview.x !== part.x || d.preview.y !== part.y) {
          pushUndo(); part.x = d.preview.x; part.y = d.preview.y; resim();
        }
      } else toast('There’s no room there');
    } else {
      if (!d.moved) {
        if (armed === d.type) setArmed(null);
        else { setArmed(d.type); toast('Now tap a dot on the board'); }
      } else if (d.preview && !d.preview.off) {
        if (d.preview.valid) {
          pushUndo();
          state.parts.push({ id: 'p' + state.nextId++, type: d.type, x: d.preview.x, y: d.preview.y, rot: 0, on: true });
          resim();
        } else toast('There’s no room there');
      }
    }
    dirty = true;
  }

  function setArmed(type) {
    armed = type;
    hover = null;
    if (type) pending = null;
    drawerEl.querySelectorAll('.part-item').forEach(el => el.classList.toggle('armed', el.dataset.type === type));
    dirty = true;
  }

  function addWire(a, b) {
    if (state.wires.some(w => (same(w.a, a) && same(w.b, b)) || (same(w.a, b) && same(w.b, a)))) {
      toast('Those points are already joined');
      return;
    }
    pushUndo();
    state.wires.push({ id: 'w' + state.nextId++, a: a.slice(), b: b.slice() });
    resim();
  }

  // Floating copy of a part while it is dragged outside the board.
  const ghostEl = $('#ghost');
  function showGhost(e) {
    if (!e || !drag) { ghostEl.hidden = true; return; }
    const ref = svgs.find(s => !s.closest('.pane').hidden);
    const unit = ref.getBoundingClientRect().width / 26;
    const deleting = drag.kind === 'move';
    ghostEl.style.width = (2.6 * unit) + 'px';
    ghostEl.style.height = (2.0 * unit) + 'px';
    ghostEl.style.left = e.clientX + 'px';
    ghostEl.style.top = e.clientY + 'px';
    ghostEl.style.opacity = deleting ? 0.45 : 0.85;
    ghostEl.style.filter = deleting ? 'grayscale(1)' : '';
    if (ghostEl.dataset.type !== drag.type) {
      ghostEl.innerHTML = iconSVG(drag.type, '-1.3 -1 2.6 2');
      ghostEl.dataset.type = drag.type;
    }
    ghostEl.hidden = false;
  }
  function iconSVG(type, vb) {
    const p = { id: '_icon', type, x: 0, y: 0, rot: 0, on: true };
    const { body, label } = partSVG(p, null, 'board');
    return `<svg viewBox="${vb}" preserveAspectRatio="xMidYMid meet">${body}${label}</svg>`;
  }

  let toastTimer = null;
  function toast(msg) {
    const t = $('#toast');
    t.textContent = msg;
    t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { t.hidden = true; }, 1800);
  }

  // ───────────────────────── Takeover ─────────────────────────
  function startTakeover(t) {
    takeover = t;
    pending = null;
    drag = null;
    showGhost(null);
    $('#takeoverText').innerHTML = t.text.map(s => `<span>${s}</span>`).join(' ');
    $('#takeover').hidden = false;
    dirty = true;
  }
  function endTakeover() {
    takeover = null;
    $('#takeover').hidden = true;
    dirty = true;
  }

  // ───────────────────────── Animation loop (current dots) ─────────────────────────
  const phase = {};
  const SPACING = 0.6;
  let lastT = performance.now();
  let dotsShown = false;
  function frame(now) {
    const dt = Math.min(0.05, (now - lastT) / 1000);
    lastT = now;
    if (dirty) { render(); dirty = false; }
    const showDots = mode === 'test' || takeover;
    if (showDots) {
      let s = '';
      const pathOnly = takeover ? takeover.path : null;
      for (const e of sim.elems) {
        if (!e.flowing) continue;
        if (pathOnly && !pathOnly.has(e.id)) continue;
        const v = pathOnly ? Math.sign(e.I) * 9 : Math.sign(e.I) * Math.min(8, 5 * Math.abs(e.I));
        phase[e.id] = ((phase[e.id] || 0) + v * dt) % SPACING;
        const [ax, ay] = e.a.split(',').map(Number), [bx, by] = e.b.split(',').map(Number);
        const len = Math.hypot(bx - ax, by - ay);
        if (!len) continue;
        const off = ((phase[e.id] % SPACING) + SPACING) % SPACING;
        const fill = pathOnly ? COL.race : COL.dot;
        for (let t = off; t < len; t += SPACING) {
          const x = ax + (bx - ax) * t / len, y = ay + (by - ay) * t / len;
          s += `<circle cx="${x.toFixed(3)}" cy="${y.toFixed(3)}" r="0.1" fill="${fill}" stroke="${COL.dotStroke}" stroke-width="0.03"/>`;
        }
      }
      for (const svg of svgs) if (!svg.closest('.pane').hidden) svg._dots.innerHTML = s;
      dotsShown = true;
    } else if (dotsShown) {
      for (const svg of svgs) svg._dots.innerHTML = '';
      dotsShown = false;
    }
    requestAnimationFrame(frame);
  }

  // ───────────────────────── Layout ─────────────────────────
  // Measures the real screen, sets the base unit and gap from it, and shares
  // the space left between drawer and views. No fixed sizes.
  function layout() {
    const W = innerWidth, H = innerHeight, m = Math.min(W, H);
    const root = document.documentElement.style;
    root.setProperty('--u', (m * 0.02) + 'px');
    root.setProperty('--gap', (m * 0.012) + 'px');
    const landscape = W >= H;
    const main = $('#main'), drawer = $('#drawer');
    main.className = landscape ? 'landscape' : 'portrait';
    if (landscape) { drawer.style.width = (m * 0.13) + 'px'; drawer.style.height = ''; }
    else { drawer.style.height = (m * 0.17) + 'px'; drawer.style.width = ''; }
    $('#boardPane').hidden = view === 'schematic';
    $('#schemPane').hidden = view === 'board';
    const views = $('#views');
    const r = views.getBoundingClientRect();
    const sideBySide = Math.min(r.width / 2, r.height) >= Math.min(r.width, r.height / 2);
    views.className = sideBySide ? 'row' : 'col';
    dirty = true;
  }

  // ───────────────────────── Start-up ─────────────────────────
  const PARTS = [
    ['cell', 'AA cell<br>1.5 V'], ['bulb', 'Bulb<br>2.5 V'], ['switch', 'Switch'],
    ['ammeter', 'Ammeter'], ['voltmeter', 'Voltmeter']
  ];
  const drawerEl = $('#drawer');
  for (const [type, name] of PARTS) {
    const item = document.createElement('div');
    item.className = 'part-item';
    item.dataset.type = type;
    item.innerHTML = iconSVG(type, '-1.15 -0.85 2.3 1.7') + `<span>${name}</span>`;
    item.addEventListener('pointerdown', e => onDrawerDown(e, type));
    drawerEl.appendChild(item);
  }
  svgs.forEach(svg => {
    setupSvg(svg);
    svg.addEventListener('pointerdown', e => onViewDown(e, svg));
  });
  window.addEventListener('pointermove', onMove, { passive: true });
  window.addEventListener('pointerup', onUp);
  window.addEventListener('pointercancel', onUp);
  document.addEventListener('contextmenu', e => e.preventDefault());
  document.addEventListener('gesturestart', e => e.preventDefault());   // iPad pinch-zoom

  document.querySelectorAll('[data-view]').forEach(b => b.addEventListener('click', () => {
    view = b.dataset.view;
    document.querySelectorAll('[data-view]').forEach(x => x.classList.toggle('on', x === b));
    layout();
  }));
  document.querySelectorAll('[data-mode]').forEach(b => b.addEventListener('click', () => {
    if (takeover) return;
    mode = b.dataset.mode;
    pending = null;
    setArmed(null);
    document.querySelectorAll('[data-mode]').forEach(x => x.classList.toggle('on', x === b));
    dirty = true;
  }));
  $('#voltBtn').addEventListener('click', () => {
    showVoltage = !showVoltage;
    $('#voltBtn').classList.toggle('on', showVoltage);
    $('#voltBtn').setAttribute('aria-pressed', showVoltage);
    dirty = true;
  });
  $('#undoBtn').addEventListener('click', undo);
  $('#takeoverUndo').addEventListener('click', undo);
  document.addEventListener('keydown', e => {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); undo(); }
    if (e.key === 'Escape') { pending = null; setArmed(null); }
  });

  window.addEventListener('resize', layout);
  window.addEventListener('orientationchange', () => setTimeout(layout, 250));
  layout();
  requestAnimationFrame(frame);

  if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  }

  // Test hook (used by tests/ui-test.js only; harmless otherwise).
  window.__sparqed = { get state() { return state; }, get sim() { return sim; }, get takeover() { return takeover; } };
})();
