// Browser test: builds circuits by real pointer input and saves screenshots.
// Needs Playwright + Chrome. Serve the folder first (python3 -m http.server 8765).
// Run: NODE_PATH=$(npm root -g) node tests/ui-test.js
const { chromium } = require('playwright');
const URL = process.env.URL || 'http://localhost:8765/';
const out = process.env.OUT || '/tmp/shots';
require('fs').mkdirSync(out, { recursive: true });

async function gridToScreen(page, sel, x, y) {
  return page.evaluate(([sel, x, y]) => {
    const svg = document.querySelector(sel);
    const pt = svg.createSVGPoint(); pt.x = x; pt.y = y;
    const p = pt.matrixTransform(svg.getScreenCTM());
    return { x: p.x, y: p.y };
  }, [sel, x, y]);
}
async function tap(page, sel, x, y) {
  const p = await gridToScreen(page, sel, x, y);
  await page.mouse.move(p.x, p.y); await page.mouse.down(); await page.mouse.up();
  await page.waitForTimeout(40);
}
async function dragFromDrawer(page, index, sel, x, y) {
  const item = (await page.$$('.part-item'))[index];
  const b = await item.boundingBox();
  const to = await gridToScreen(page, sel, x, y);
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 8 });
  await page.mouse.up();
  await page.waitForTimeout(40);
}
async function wire(page, sel, a, b) { await tap(page, sel, a[0], a[1]); await tap(page, sel, b[0], b[1]); }
const S = '#boardSvg', K = '#schemSvg';
const CELL = 0, BULB = 1, SWITCH = 2, AMM = 3, VOLT = 4;
let fails = 0;
const check = (c, m) => { console.log((c ? '  ok: ' : '  FAIL: ') + m); if (!c) fails++; };
const val = (page, f) => page.evaluate(f);

(async () => {
  const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox'] });
  for (const vp of [{ name: 'laptop', width: 1440, height: 900 }, { name: 'ipad-landscape', width: 1180, height: 820, touch: true },
                    { name: 'ipad-portrait', width: 820, height: 1180, touch: true }, { name: 'chromebook', width: 1366, height: 768 }]) {
    console.log('\n' + vp.name);
    const ctx = await browser.newContext({ viewport: { width: vp.width, height: vp.height }, hasTouch: !!vp.touch, deviceScaleFactor: 1 });
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.goto(URL);
    await page.waitForTimeout(300);

    // 2 cells + switch + bulb in series, built in the board view
    await dragFromDrawer(page, CELL, S, 5, 5);
    await dragFromDrawer(page, CELL, S, 7, 5);
    await dragFromDrawer(page, SWITCH, S, 9, 5);
    await dragFromDrawer(page, BULB, S, 11, 5);
    await wire(page, S, [12, 5], [12, 9]);
    await wire(page, S, [12, 9], [4, 9]);
    await wire(page, S, [4, 9], [4, 5]);
    let st = await val(page, () => ({ parts: __sparqed.state.parts.length, wires: __sparqed.state.wires.length }));
    check(st.parts === 4 && st.wires === 3, `placed 4 parts and 3 wires (${st.parts}, ${st.wires})`);
    let bulbI = await val(page, () => Object.values(__sparqed.sim.parts).find(p => p.type === 'bulb').I);
    check(Math.abs(bulbI) > 0.3, `bulb lit: ${Math.abs(bulbI).toFixed(2)} A`);

    // Tap-to-add: tap a drawer item, then tap a dot
    {
      const item = (await page.$$('.part-item'))[BULB];
      const b = await item.boundingBox();
      await page.mouse.click(b.x + b.width / 2, b.y + b.height / 2);
      const armed = await page.evaluate(() => document.querySelector('.part-item.armed') !== null);
      check(armed, 'tapping a drawer item picks it');
      await tap(page, S, 16, 16);
      const n = await val(page, () => __sparqed.state.parts.filter(p => p.x === 16 && p.y === 16).length);
      const still = await page.evaluate(() => document.querySelector('.part-item.armed') !== null);
      check(n === 1 && !still, 'tapping a dot placed it and unpicked the drawer');
      await page.click('#undoBtn');
    }
    // Test mode: flip the switch off and on
    await page.click('[data-mode="test"]');
    await tap(page, S, 9, 5);
    bulbI = await val(page, () => Object.values(__sparqed.sim.parts).find(p => p.type === 'bulb').I);
    check(Math.abs(bulbI) < 1e-4, 'switch off → no current');
    await page.waitForTimeout(200);
    await page.screenshot({ path: `${out}/${vp.name}-switch-off.png` });
    await tap(page, S, 9, 5);
    await page.waitForTimeout(400);
    await page.screenshot({ path: `${out}/${vp.name}-test-mode.png` });

    // Build mode: add ammeter by rotating/moving, voltmeter in schematic view
    await page.click('[data-mode="build"]');
    // Voltmeter across the bulb, placed in the schematic view, rotated twice so + is at the high side
    await dragFromDrawer(page, VOLT, vp.name === 'ipad-portrait' ? K : K, 11, 2);
    await tap(page, K, 11, 2); await tap(page, K, 11, 2);   // rotate 180°
    await wire(page, K, [10, 2], [10, 5]);
    await wire(page, K, [12, 2], [12, 5]);
    const vm = await val(page, () => Object.values(__sparqed.sim.parts).find(p => p.type === 'voltmeter').reading);
    check(Math.abs(vm) > 2.5, `voltmeter across bulb: ${vm.toFixed(2)} V`);

    // Move the bulb and drag it back (move check)
    const p1 = await gridToScreen(page, S, 11, 5), p2 = await gridToScreen(page, S, 11, 13);
    await page.mouse.move(p1.x, p1.y); await page.mouse.down(); await page.mouse.move(p2.x, p2.y, { steps: 6 }); await page.mouse.up();
    let bulb = await val(page, () => __sparqed.state.parts.find(p => p.type === 'bulb'));
    check(bulb.y === 13, 'bulb moved');
    await page.click('#undoBtn');
    bulb = await val(page, () => __sparqed.state.parts.find(p => p.type === 'bulb'));
    check(bulb.y === 5, 'undo put it back');

    await page.screenshot({ path: `${out}/${vp.name}-build.png` });

    // Wire tap removes it, undo restores it
    await tap(page, S, 8, 9);
    st = await val(page, () => __sparqed.state.wires.length);
    check(st === 4, 'tapping a wire removed it');
    await page.click('#undoBtn');

    // Third cell → takeover
    await dragFromDrawer(page, CELL, S, 3, 7);  // vertical? placed horizontal at (2..4,7)
    for (let i = 0; i < 3; i++) await tap(page, S, 3, 7);  // rot 3: + at (3,8), − at (3,6)
    // rewire: replace wire (4,9)-(4,5) path with cell in series
    let tk = await val(page, () => !!__sparqed.takeover);
    check(!tk, 'no takeover yet');
    await tap(page, S, 6, 9);                   // remove bottom wire (12,9)-(4,9)
    await wire(page, S, [12, 9], [3, 9]);
    await wire(page, S, [3, 9], [3, 8]);
    await tap(page, S, 4, 7);                   // remove wire (4,9)-(4,5)
    await wire(page, S, [3, 6], [3, 5]);
    await wire(page, S, [3, 5], [4, 5]);
    tk = await val(page, () => __sparqed.takeover && __sparqed.takeover.kind);
    check(tk === 'overvolt' || tk === 'short', 'takeover shown: ' + tk);
    await page.waitForTimeout(500);
    await page.screenshot({ path: `${out}/${vp.name}-takeover.png` });
    await page.click('#takeoverUndo');
    tk = await val(page, () => !!__sparqed.takeover);
    check(!tk, 'undo cleared takeover');

    // Ammeter straight across the battery → short takeover
    await dragFromDrawer(page, AMM, S, 6, 2);
    await wire(page, S, [5, 2], [4, 5]);
    await wire(page, S, [7, 2], [8, 5]);
    tk = await val(page, () => __sparqed.takeover && __sparqed.takeover.reason);
    check(tk === 'ammeter', 'ammeter across battery → ' + tk);
    await page.waitForTimeout(400);
    await page.screenshot({ path: `${out}/${vp.name}-short.png` });
    await page.click('#takeoverUndo');

    // A crossing wire draws a hop and doesn't join
    {
      await wire(page, S, [6, 7], [6, 11]);      // crosses the bottom wire (12,9)-(4,9)
      const hop = await page.evaluate(() => [...document.querySelectorAll('#boardSvg .wires path')].some(p => p.getAttribute('d').includes('A')));
      const flowing = await val(page, () => Object.values(__sparqed.sim.wires).filter(w => w.flowing).length);
      check(hop, 'crossing wire hops over');
      await page.click('#undoBtn');
      const flowing2 = await val(page, () => Object.values(__sparqed.sim.wires).filter(w => w.flowing).length);
      check(flowing === flowing2, 'crossing did not change the circuit');
    }
    // Views and voltage toggle
    await page.click('#voltBtn');
    await page.click('[data-view="schematic"]');
    await page.waitForTimeout(150);
    await page.screenshot({ path: `${out}/${vp.name}-schematic-novolt.png` });
    await page.click('#voltBtn');
    await page.click('[data-view="board"]');
    await page.waitForTimeout(150);
    await page.screenshot({ path: `${out}/${vp.name}-boardonly.png` });

    // Drag a part off the board deletes it
    const before = await val(page, () => __sparqed.state.parts.length);
    const q = await gridToScreen(page, S, 11, 5);
    const drawerBox = await (await page.$('#drawer')).boundingBox();
    await page.mouse.move(q.x, q.y); await page.mouse.down();
    await page.mouse.move(drawerBox.x + drawerBox.width / 2, drawerBox.y + drawerBox.height / 2, { steps: 8 }); await page.mouse.up();
    const after = await val(page, () => __sparqed.state.parts.length);
    check(after === before - 1, 'drag off board deleted part');
    check(!errors.length, 'no page errors ' + errors.join('; '));
    await ctx.close();
  }
  await browser.close();
  console.log(fails ? `\n${fails} FAILED` : '\nAll UI checks passed');
  process.exit(fails ? 1 : 0);
})();
