# SparQED Circuits

A free circuit simulator for school students. Make it work on screen, then build it for real.

Build 1: the sandbox engine. Plain HTML/CSS/JavaScript, no frameworks, no build step. Installable PWA.

## Files
- `index.html` – page structure (toolbar, parts drawer, two views, takeover card)
- `style.css` – layout; sizes are set from the real screen by `app.js`
- `sim.js` – the circuit solver (nodal analysis, bulb filament model, takeover detection)
- `app.js` – drawing, touch/mouse input, build/test modes, undo, current dots, layout
- `manifest.json`, `sw.js`, `icons/` – PWA install and offline support
- `tests/sim-test.js` – checks the solver against the reference circuits (`node tests/sim-test.js`)
- `tests/ui-test.js` – browser test with Playwright (optional)

## Run locally
```
cd ~/Apps/sparqed-circuits && python3 -m http.server 8000
```
Then open http://localhost:8000 in Chrome.

## Copyright
© 2026 Targle’s Apps. All rights reserved.

The code is visible here so the app can be hosted on GitHub Pages, but it is not open source. No licence is granted to copy, modify or reuse any part of it.
