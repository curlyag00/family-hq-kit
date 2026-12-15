// I2-4 (2026-11-12): familyUI.onResume. Runs ui.js in a fake page (no browser): hidden long enough -> refresh once; short blink -> nothing;
// a dialog open or a field focused -> waits and runs after; back online -> refresh. Run: node --test shared\test
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");

function page() {
  const listeners = {};
  const on = (t, f) => ((listeners[t] = listeners[t] || []).push(f));
  const off = (t, f) => { listeners[t] = (listeners[t] || []).filter((x) => x !== f); };
  const fire = (t, e = {}) => (listeners[t] || []).forEach((f) => f(e));
  const state = { dialogOpen: false, active: null, now: 0 };
  const document = {
    hidden: false, activeElement: null,
    addEventListener: on, removeEventListener: off,
    querySelector: (s) => (s === "dialog[open]" && state.dialogOpen ? {} : null),
    createElement: () => ({ style: {}, classList: { add() {}, remove() {} }, appendChild() {}, setAttribute() {} }),
    body: { appendChild() {} },
  };
  const timers = [];
  const ctx = {
    document, console,
    Date: { now: () => state.now },
    setInterval: (f) => { timers.push(f); return timers.length; },
    clearInterval: (i) => { timers[i - 1] = null; },
    setTimeout: () => 0, clearTimeout: () => {},
    Promise, URLSearchParams,
  };
  ctx.window = ctx;
  ctx.addEventListener = on; ctx.removeEventListener = off;
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(__dirname, "..", "ui.js"), "utf8"), ctx);
  const tickIntervals = () => timers.forEach((f) => f && f());
  const hide = () => { document.hidden = true; fire("visibilitychange"); };
  const show = () => { document.hidden = false; fire("visibilitychange"); };
  return { ui: ctx.familyUI, document, state, fire, hide, show, tickIntervals };
}
const flush = () => new Promise((r) => setImmediate(r));

test("away 30 s or more refreshes once; a short blink does not", async () => {
  const p = page();
  let n = 0;
  p.ui.onResume(() => { n++; });
  p.hide(); p.state.now += 5000; p.show(); await flush();
  assert.strictEqual(n, 0, "5 s away: no refresh");
  p.hide(); p.state.now += 60000; p.show(); await flush();
  assert.strictEqual(n, 1);
  p.show(); await flush();
  assert.strictEqual(n, 1, "a second 'visible' without hiding again does nothing");
});

test("an open sheet or a focused field holds the refresh until it is done", async () => {
  const p = page();
  let n = 0;
  p.ui.onResume(() => { n++; });
  p.state.dialogOpen = true;
  p.hide(); p.state.now += 60000; p.show(); await flush();
  assert.strictEqual(n, 0, "never while the sheet is open");
  p.tickIntervals(); await flush();
  assert.strictEqual(n, 0);
  p.state.dialogOpen = false;
  p.document.activeElement = { tagName: "INPUT" };
  p.tickIntervals(); await flush();
  assert.strictEqual(n, 0, "nor while typing");
  p.document.activeElement = null;
  p.tickIntervals(); await flush();
  assert.strictEqual(n, 1, "runs once the person is done");
  p.tickIntervals(); await flush();
  assert.strictEqual(n, 1, "and only once");
});

test("back online and a back/forward-cache restore refresh; the off switch stops it", async () => {
  const p = page();
  let n = 0;
  const stop = p.ui.onResume(() => { n++; });
  p.fire("online"); await flush();
  assert.strictEqual(n, 1);
  p.fire("pageshow", { persisted: true }); await flush();
  assert.strictEqual(n, 2);
  p.fire("pageshow", { persisted: false }); await flush();
  assert.strictEqual(n, 2);
  stop();
  p.fire("online"); await flush();
  assert.strictEqual(n, 2);
});

test("a refresh that throws is swallowed (the page's own toast handles errors)", async () => {
  const p = page();
  p.ui.onResume(() => { throw new Error("offline"); });
  p.fire("online"); await flush();
  assert.ok(true);
});
