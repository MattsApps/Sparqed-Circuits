// Run with:  node tests/sim-test.js
// Checks the reference circuits from the build 1 spec against the solver.
const S = require('../sim.js');
let id = 1;
const P = (type, x, y, rot = 0, on = true) => ({ id: 'p' + id++, type, x, y, rot, on });
const W = (a, b) => ({ id: 'w' + id++, a, b });

// Parts placed end to end along y=2 share terminals ("clip together").
function chain(types) { return types.map((t, i) => P(t, 2 + 2 * i, 2)); }
function loop(types) {
  const parts = chain(types);
  const end = 1 + 2 * types.length;
  return { parts, wires: [W([end, 2], [end, 5]), W([end, 5], [1, 5]), W([1, 5], [1, 2])] };
}
const fmt = v => (Math.abs(v) < 0.005 ? 0 : v).toFixed(2);
function report(name, c) {
  const r = S.solve(c);
  const cells = Object.values(r.parts).filter(p => p.type === 'cell');
  const bulbs = Object.values(r.parts).filter(p => p.type === 'bulb');
  const meters = Object.values(r.parts).filter(p => p.reading !== undefined);
  console.log('\n' + name);
  cells.length && console.log('  battery current: ' + fmt(Math.abs(cells[0].I)) + ' A');
  bulbs.forEach((b, i) => console.log(`  bulb ${i + 1}: ${fmt(Math.abs(b.V))} V, ${fmt(Math.abs(b.I))} A, ${b.R.toFixed(2)} Ω, ${(b.P).toFixed(3)} W, light ${(b.light * 100).toFixed(0)}% of rated`));
  meters.forEach(m => console.log(`  ${m.type}: ${fmt(m.reading)} ${m.type === 'ammeter' ? 'A' : 'V'}`));
  console.log('  takeover: ' + (r.takeover ? r.takeover.kind + ' (' + r.takeover.reason + ')' : 'none') + `  [${r.iterations} iterations]`);
  return r;
}
let fails = 0;
const check = (cond, msg) => { if (!cond) { fails++; console.log('  FAIL: ' + msg); } else console.log('  ok: ' + msg); };

// Calibration: ideal 2.5 V across the bulb → 0.3 A
console.log('Calibration: bulbR at rated power = ' + S.bulbR(0.75).toFixed(3) + ' Ω (target 8.333)');

let r = report('1 cell + 1 bulb', loop(['cell', 'bulb']));
const b1 = r.parts[Object.keys(r.parts)[1]];
check(b1.light < 0.35 && b1.light > 0.05, 'dim');

r = report('2 cells in series + 1 bulb', loop(['cell', 'cell', 'bulb']));
const b2 = Object.values(r.parts).find(p => p.type === 'bulb');
check(b2.light > 0.9 && !r.takeover, 'bright, no takeover');

r = report('2 cells + 2 bulbs in series', loop(['cell', 'cell', 'bulb', 'bulb']));
const bs = Object.values(r.parts).filter(p => p.type === 'bulb');
check(Math.abs(bs[0].light - b1.light) / b1.light < 0.15, 'each bulb like 1 cell + 1 bulb');

// 2 cells + 2 bulbs in parallel
{
  const parts = [P('cell', 2, 2), P('cell', 4, 2), P('bulb', 10, 2), P('bulb', 10, 6)];
  const wires = [W([5, 2], [9, 2]), W([9, 2], [9, 6]), W([11, 2], [11, 6]), W([11, 6], [11, 9]), W([11, 9], [1, 9]), W([1, 9], [1, 2])];
  r = report('2 cells + 2 bulbs in parallel', { parts, wires });
  const pb = Object.values(r.parts).filter(p => p.type === 'bulb');
  const cell = Object.values(r.parts).find(p => p.type === 'cell');
  check(pb.every(b => b.light > 0.8), 'both bright');
  check(Math.abs(cell.I) > 1.8 * Math.abs(pb[0].I), 'battery current ≈ double one bulb');
}

r = report('2 cells + ammeter + bulb in series', (() => { const c = loop(['cell', 'cell', 'ammeter', 'bulb']); c.parts[2].rot = 2; return c; })());
{
  const am = Object.values(r.parts).find(p => p.type === 'ammeter');
  const bb = Object.values(r.parts).find(p => p.type === 'bulb');
  check(Math.abs(Math.abs(am.reading) - Math.abs(bb.I)) < 0.005 && am.reading > 0, 'ammeter reads bulb current, positive');
}

// Voltmeter across the bulb in a 2-cell loop
{
  const c = loop(['cell', 'cell', 'bulb']);
  const bulb = c.parts[2];                    // terminals (5,2) and (7,2)
  c.parts.push(P('voltmeter', 6, 4, 2));      // rot 2: + at (7,4), − at (5,4)
  c.wires.push(W([5, 2], [5, 4]), W([7, 2], [7, 4]));
  r = report('2 cells + bulb, voltmeter across bulb', c);
  const vm = Object.values(r.parts).find(p => p.type === 'voltmeter');
  const bb = r.parts[bulb.id];
  check(Math.abs(Math.abs(vm.reading) - Math.abs(bb.V)) < 0.01, 'voltmeter reads bulb voltage');
}

// Ammeter straight across the battery
r = report('ammeter across the battery', loop(['cell', 'ammeter']));
check(r.takeover && r.takeover.reason === 'ammeter', 'ammeter short → takeover');

// Plain wire short with a bulb bypassed
{
  const c = loop(['cell', 'bulb']);
  c.wires.push(W([1, 2], [3, 1]), W([3, 1], [3, 2]));
  r = report('bulb circuit with a wire across the battery', c);
  check(r.takeover && r.takeover.reason === 'bypass', 'bypass message');
}

r = report('3 cells + 1 bulb', loop(['cell', 'cell', 'cell', 'bulb']));
check(r.takeover && r.takeover.kind === 'overvolt', 'too many cells → takeover');

// Not takeovers
r = report('open switch', (() => { const c = loop(['cell', 'switch', 'bulb']); c.parts[1].on = false; return c; })());
check(!r.takeover && Object.values(r.wires).every(w => !w.flowing), 'open switch: no takeover, all wires no-current');
r = report('closed switch', loop(['cell', 'cell', 'switch', 'bulb']));
check(!r.takeover, 'closed switch fine');
r = report('bulb bypassed by wire (with another bulb still in circuit)', (() => {
  const c = loop(['cell', 'cell', 'bulb', 'bulb']); c.wires.push(W([5, 2], [7, 2])); return c; })());
check(!r.takeover, 'bypassed bulb is not a takeover');
r = report('4 bulbs in series on 2 cells', loop(['cell', 'cell', 'bulb', 'bulb', 'bulb', 'bulb']));
check(!r.takeover, 'too many bulbs is not a takeover');
r = report('gap (no return wire)', { parts: chain(['cell', 'bulb']), wires: [] });
check(!r.takeover, 'gap is not a takeover');
r = report('empty board', { parts: [], wires: [] });

// A part's end sitting on a wire joins it (one long top wire over two bulbs)
{
  const parts = [P('bulb', 4, 3, 1), P('bulb', 8, 3, 1), P('cell', 14, 3, 3)];
  const wires = [W([4, 2], [14, 2]), W([4, 4], [8, 4]), W([8, 4], [14, 4])];
  r = report('parallel bulbs under one long wire', { parts, wires });
  const pb = Object.values(r.parts).filter(p => p.type === 'bulb');
  check(pb.every(b => Math.abs(b.I) > 0.15) && Math.abs(pb[0].I - pb[1].I) < 0.01, 'both bulbs lit equally');
}
// Two wires that cross don't join
{
  const c = loop(['cell', 'bulb']);
  const cross = W([3, 4], [3, 6]);           // crosses the return wire (5,5)-(1,5) at (3,5)
  c.wires.push(cross);
  r = report('wire crossing the loop', c);
  const segs = Object.values(r.wires).filter(w => w.wireId === cross.id);
  check(segs.length === 1 && !segs[0].flowing, 'crossing wire not joined');
}

console.log(fails ? `\n${fails} FAILED` : '\nAll checks passed');
process.exit(fails ? 1 : 0);
