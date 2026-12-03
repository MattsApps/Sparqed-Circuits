/* SparQED Circuits
 * © 2026 Targle’s Apps. All rights reserved.
 * Simulation engine (build 1)
 * Pure DC circuit solver using nodal analysis. No DOM access, so it can be
 * tested in Node:  node tests/sim-test.js
 *
 * Model
 *   - Every anchor point used by a wire or a part terminal is a node.
 *   - Wires and closed switches are tiny resistors (1 mΩ) so every wire has a
 *     real current (needed for the moving dots and the grey "no current" rule).
 *   - AA cell: 1.5 V EMF with 0.15 Ω internal resistance (Norton equivalent).
 *   - Ammeter 0.01 Ω, voltmeter 10 MΩ.
 *   - Bulb: tungsten filament, resistance rises with power:
 *         R(P) = Rcold * (1 + beta * P^0.3)
 *     calibrated so 2.5 V gives exactly 0.3 A. Light output ∝ (P/Prated)^2.2,
 *     so an under-powered bulb is barely glowing, as in real life.
 *   - A tiny leak (1e-9 S) from every node to ground keeps floating parts
 *     solvable; it has no visible effect.
 */
(function (root) {
  'use strict';

  const C = {
    CELL_EMF: 1.5,
    CELL_R: 0.15,
    WIRE_R: 0.001,
    SWITCH_R: 0.001,
    AMMETER_R: 0.01,
    VOLTMETER_R: 1e7,
    GMIN: 1e-9,
    BULB_RATED_V: 2.5,
    BULB_RATED_I: 0.3,
    BULB_RCOLD: 0.8,      // cold filament ≈ 1/10 of hot resistance
    BULB_GAMMA: 0.3,      // R ∝ P^0.3 when hot (radiation-cooled tungsten)
    LIGHT_EXP: 2.2,       // light ∝ P^2.2 near rating (≈ V^3.4)
    NO_CURRENT: 1e-4,     // A; below this a wire counts as "no current"
    SHORT_CELL_I: 4,      // A through any cell → short-circuit takeover
    BULB_OVER_V: 3.5      // V across a 2.5 V bulb → "too many cells" takeover
  };
  C.BULB_RHOT = C.BULB_RATED_V / C.BULB_RATED_I;           // 8.33 Ω
  C.BULB_PRATED = C.BULB_RATED_V * C.BULB_RATED_I;         // 0.75 W
  C.BULB_BETA = (C.BULB_RHOT / C.BULB_RCOLD - 1) / Math.pow(C.BULB_PRATED, C.BULB_GAMMA);

  const DIRS = [[1, 0], [0, 1], [-1, 0], [0, -1]];

  function key(pt) { return pt[0] + ',' + pt[1]; }

  /** Terminals of a part: [t1, t2]. t1 is the + end for cells and meters. */
  function terminals(p) {
    const d = DIRS[((p.rot % 4) + 4) % 4];
    return [[p.x - d[0], p.y - d[1]], [p.x + d[0], p.y + d[1]]];
  }

  /**
   * Wires join anything that sits on them, not just at their two ends: a part
   * terminal or another wire's end lying on a wire's line splits it there.
   * Two wires that merely cross do not join. Returns segments
   * {id: '<wireId>#<n>', wireId, a, b}.
   */
  function splitWires(circuit) {
    const pts = new Map();
    const addP = pt => pts.set(key(pt), pt);
    circuit.parts.forEach(p => terminals(p).forEach(addP));
    circuit.wires.forEach(w => { addP(w.a); addP(w.b); });
    const segs = [];
    for (const w of circuit.wires) {
      const ax = w.a[0], ay = w.a[1], dx = w.b[0] - ax, dy = w.b[1] - ay, L2 = dx * dx + dy * dy;
      const inner = [];
      for (const q of pts.values()) {
        const qx = q[0] - ax, qy = q[1] - ay;
        if (qx * dy - qy * dx !== 0) continue;
        const t = (qx * dx + qy * dy) / L2;
        if (t > 0 && t < 1) inner.push([t, q]);
      }
      inner.sort((m, n) => m[0] - n[0]);
      const chain = [w.a].concat(inner.map(x => x[1]), [w.b]);
      for (let i = 0; i < chain.length - 1; i++) segs.push({ id: w.id + '#' + i, wireId: w.id, a: chain[i], b: chain[i + 1] });
    }
    return segs;
  }

  function bulbR(P) {
    return C.BULB_RCOLD * (1 + C.BULB_BETA * Math.pow(Math.max(P, 0), C.BULB_GAMMA));
  }
  function bulbLight(P) { return Math.pow(Math.max(P, 0) / C.BULB_PRATED, C.LIGHT_EXP); }
  /** 0 = cold, 1 = rated temperature (used for filament colour). */
  function bulbHeat(R) { return Math.max(0, (R - C.BULB_RCOLD) / (C.BULB_RHOT - C.BULB_RCOLD)); }

  /** Dense Gaussian elimination with partial pivoting. Solves A x = b in place. */
  function solveLinear(A, b) {
    const n = b.length;
    for (let col = 0; col < n; col++) {
      let piv = col, best = Math.abs(A[col][col]);
      for (let r = col + 1; r < n; r++) {
        const v = Math.abs(A[r][col]);
        if (v > best) { best = v; piv = r; }
      }
      if (best < 1e-300) continue;
      if (piv !== col) {
        const t = A[col]; A[col] = A[piv]; A[piv] = t;
        const tb = b[col]; b[col] = b[piv]; b[piv] = tb;
      }
      const inv = 1 / A[col][col];
      for (let r = col + 1; r < n; r++) {
        const f = A[r][col] * inv;
        if (f === 0) continue;
        const Ar = A[r], Ac = A[col];
        for (let c = col; c < n; c++) Ar[c] -= f * Ac[c];
        b[r] -= f * b[col];
      }
    }
    const x = new Array(n).fill(0);
    for (let r = n - 1; r >= 0; r--) {
      let s = b[r];
      for (let c = r + 1; c < n; c++) s -= A[r][c] * x[c];
      x[r] = Math.abs(A[r][r]) < 1e-300 ? 0 : s / A[r][r];
    }
    return x;
  }

  /**
   * Solve a circuit.
   * circuit = { parts:[{id,type,x,y,rot,on}], wires:[{id,a:[x,y],b:[x,y]}] }
   * type ∈ 'cell' | 'bulb' | 'switch' | 'ammeter' | 'voltmeter'
   */
  function solve(circuit) {
    const nodeIndex = new Map();
    const nodeKeys = [];
    function node(pt) {
      const k = key(pt);
      if (!nodeIndex.has(k)) { nodeIndex.set(k, nodeKeys.length); nodeKeys.push(k); }
      return nodeIndex.get(k);
    }

    // Two-terminal elements: {kind, id, type, a, b, G, Isrc}
    // Isrc is a current source pushing current from a→b inside the element
    // (cells use a negative value: current is pushed b(−) → a(+)).
    const elems = [];
    for (const sg of splitWires(circuit)) {
      elems.push({ kind: 'wire', id: sg.id, wireId: sg.wireId, a: node(sg.a), b: node(sg.b), G: 1 / C.WIRE_R, Isrc: 0 });
    }
    const bulbs = [];
    for (const p of circuit.parts) {
      const [t1, t2] = terminals(p);
      const e = { kind: 'part', id: p.id, type: p.type, a: node(t1), b: node(t2), G: 0, Isrc: 0 };
      switch (p.type) {
        case 'cell': e.G = 1 / C.CELL_R; e.Isrc = -C.CELL_EMF / C.CELL_R; break;
        case 'ammeter': e.G = 1 / C.AMMETER_R; break;
        case 'voltmeter': e.G = 1 / C.VOLTMETER_R; break;
        case 'switch': e.G = p.on ? 1 / C.SWITCH_R : 0; break;
        case 'bulb': e.R = C.BULB_RHOT; e.G = 1 / e.R; bulbs.push(e); break;
      }
      elems.push(e);
    }

    const n = nodeKeys.length;
    let V = new Array(n).fill(0);

    function buildAndSolve() {
      const A = [];
      for (let i = 0; i < n; i++) { const row = new Array(n).fill(0); row[i] = C.GMIN; A.push(row); }
      const rhs = new Array(n).fill(0);
      for (const e of elems) {
        const G = e.G;
        if (G > 0 && e.a !== e.b) {
          A[e.a][e.a] += G; A[e.b][e.b] += G;
          A[e.a][e.b] -= G; A[e.b][e.a] -= G;
        }
        if (e.Isrc && e.a !== e.b) {
          // Current Isrc flows a→b through the element: leaves node a, enters node b.
          rhs[e.a] -= e.Isrc; rhs[e.b] += e.Isrc;
        }
      }
      return n ? solveLinear(A, rhs) : [];
    }

    // Damped fixed-point iteration on bulb resistances.
    let iterations = 0;
    for (let it = 0; it < 400; it++) {
      iterations = it + 1;
      V = buildAndSolve();
      let maxChange = 0;
      for (const e of bulbs) {
        const dv = V[e.a] - V[e.b];
        const P = dv * dv / e.R;
        const target = bulbR(P);
        const Rn = e.R + 0.6 * (target - e.R);
        maxChange = Math.max(maxChange, Math.abs(Rn - e.R) / e.R);
        e.R = Rn; e.G = 1 / Rn;
      }
      if (!bulbs.length || maxChange < 1e-9) { if (bulbs.length) V = buildAndSolve(); break; }
    }

    // Element currents (a→b through the element).
    for (const e of elems) {
      const dv = V[e.a] - V[e.b];
      e.V = dv;
      e.I = dv * e.G + e.Isrc;
    }

    // Connected circuits (for voltage shading). Voltmeters and open switches don't join.
    const parent = nodeKeys.map((_, i) => i);
    const find = i => { while (parent[i] !== i) { parent[i] = parent[parent[i]]; i = parent[i]; } return i; };
    for (const e of elems) {
      if (e.type === 'voltmeter' || e.G === 0) continue;
      const ra = find(e.a), rb = find(e.b);
      if (ra !== rb) parent[ra] = rb;
    }
    const comp = {};
    nodeKeys.forEach((k, i) => {
      const r = find(i);
      if (!comp[r]) comp[r] = { vmax: -Infinity, vmin: Infinity, hasCell: false };
      comp[r].vmax = Math.max(comp[r].vmax, V[i]);
      comp[r].vmin = Math.min(comp[r].vmin, V[i]);
    });
    for (const e of elems) if (e.type === 'cell') comp[find(e.a)].hasCell = true;

    /** 0 = battery + end (red) … 1 = battery − end (black); null if no source. */
    function shade(i) {
      const c = comp[find(i)];
      if (!c.hasCell || c.vmax - c.vmin < 1e-6) return null;
      return (c.vmax - V[i]) / (c.vmax - c.vmin);
    }

    // Results per element, keyed by id.
    const out = { nodes: {}, wires: {}, parts: {}, elems: [], iterations, constants: C };
    nodeKeys.forEach((k, i) => { out.nodes[k] = { V: V[i], shade: shade(i) }; });
    for (const e of elems) {
      const r = {
        id: e.id, kind: e.kind, type: e.type, wireId: e.wireId,
        a: nodeKeys[e.a], b: nodeKeys[e.b],
        I: e.I, V: e.V,
        shadeA: shade(e.a), shadeB: shade(e.b),
        flowing: Math.abs(e.I) > C.NO_CURRENT
      };
      if (e.type === 'bulb') {
        const P = e.V * e.V / e.R;
        r.R = e.R; r.P = P; r.light = bulbLight(P); r.heat = bulbHeat(e.R);
      }
      if (e.type === 'ammeter') r.reading = e.I;         // current entering + terminal
      if (e.type === 'voltmeter') r.reading = e.V;       // V(+) − V(−)
      out.elems.push(r);
      (e.kind === 'wire' ? out.wires : out.parts)[e.id] = r;
    }

    out.takeover = detectTakeover(out, elems, find);
    return out;
  }

  function detectTakeover(out, elems, find) {
    const cells = elems.filter(e => e.type === 'cell');
    const bulbs = elems.filter(e => e.type === 'bulb');
    const shorted = cells.filter(e => Math.abs(e.I) > C.SHORT_CELL_I);
    if (shorted.length) {
      const maxI = Math.max(...shorted.map(e => Math.abs(e.I)));
      const path = new Set(elems.filter(e => Math.abs(e.I) > 0.3 * maxI).map(e => e.id));
      const roots = new Set(shorted.map(e => find(e.a)));
      const ammeterInPath = elems.some(e => e.type === 'ammeter' && path.has(e.id));
      const nearbyBulbs = bulbs.filter(b => roots.has(find(b.a)) || roots.has(find(b.b)));
      const bypassedBulb = nearbyBulbs.some(b => Math.abs(b.I) < 0.05);
      let reason, text;
      if (ammeterInPath) {
        reason = 'ammeter';
        text = ['An ammeter lets current through very easily. Joined straight across the battery, it makes a short circuit.',
                'Put the ammeter in the loop, one after the other with the bulb.'];
      } else if (bypassedBulb) {
        reason = 'bypass';
        text = ['The current took the easy way round, straight back to the battery. None of it went through the bulb.',
                'A huge current like this makes the battery hot and flattens it fast.'];
      } else {
        reason = 'short';
        text = ['The wire joins the battery\'s + and − ends with nothing in the way, so a huge current rushes round.',
                'That makes the battery hot and flattens it fast. Put a bulb in the loop.'];
      }
      return { kind: 'short', reason, path, text, maxI };
    }
    const over = bulbs.filter(e => Math.abs(e.V) > C.BULB_OVER_V);
    if (over.length) {
      const b = over[0];
      const thr = 0.5 * Math.abs(b.I);
      const path = new Set(elems.filter(e => Math.abs(e.I) > thr && find(e.a) === find(b.a)).map(e => e.id));
      const v = Math.abs(b.V);
      return {
        kind: 'overvolt', reason: 'overvolt', path, bulbV: v,
        text: ['That\'s too many cells for this bulb. It\'s made for 2.5 volts, but it\'s getting ' + v.toFixed(1) + ' volts.',
               'Its very thin wire would get too hot and snap. Take a cell away.']
      };
    }
    return null;
  }

  const api = { solve, splitWires, terminals, key, bulbR, bulbLight, constants: C, DIRS };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.SparqedSim = api;
})(this);
