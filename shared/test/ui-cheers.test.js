// Kids loop (2026-12-02): familyUI.cheers. Runs ui.js in a fake page: shows only the cheers the hub newly marked seen (so a second tab
// shows nothing), one toast each, and nothing at all when the hub has none or cannot be reached. Run: node --test shared\test
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");

function page() {
  const toasts = [];
  const el = () => {
    const e = { style: {}, set textContent(v) { toasts.push(v); }, get textContent() { return toasts[toasts.length - 1]; },
      classList: { _s: new Set(), add(c) { this._s.add(c); }, remove(c) { this._s.delete(c); }, toggle(c, on) { if (on) this._s.add(c); else this._s.delete(c); }, contains(c) { return this._s.has(c); } },
      appendChild() {}, setAttribute() {} };
    return e;
  };
  const document = { addEventListener() {}, removeEventListener() {}, querySelector: () => null, createElement: el, body: { appendChild() {} } };
  const ctx = { document, console, Date, setInterval: () => 0, clearInterval() {}, setTimeout: (f) => { f(); return 0; }, clearTimeout() {}, Promise, URLSearchParams, JSON };
  ctx.window = ctx; ctx.addEventListener = () => {}; ctx.removeEventListener = () => {};
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(__dirname, "..", "ui.js"), "utf8"), ctx);
  return { ui: ctx.familyUI, toasts };
}
const hub = (list, seen) => {
  const calls = [];
  const fetch = async (url, o = {}) => { calls.push({ url, o }); return { json: async () => (url.endsWith("/seen") ? { ids: seen(JSON.parse(o.body).ids) } : { cheers: list }) }; };
  return { fetch, calls };
};

test("shows each cheer the hub newly marked, in order, and asks to mark them first", async () => {
  const { ui, toasts } = page();
  const h = hub([{ id: "a", what: "Well done: Mow front finished! 3-day streak!" }, { id: "b", what: "Wordle solved!" }], (ids) => ids);
  assert.equal(await ui.cheers({ fetch: h.fetch, waitMs: 0 }), 2);
  assert.deepEqual(h.calls.map((c) => c.url), ["/_hub/cheers", "/_hub/cheers/seen"]);
  assert.equal(toasts.length, 2);
  assert.match(toasts[0], /Mow front/); assert.match(toasts[1], /Wordle/);
});

test("a second tab (the hub says already seen) shows nothing; no cheers = no second call", async () => {
  const { ui, toasts } = page();
  assert.equal(await ui.cheers({ fetch: hub([{ id: "a", what: "x" }], () => []).fetch }), 0);
  const h = hub([], () => []);
  assert.equal(await ui.cheers({ fetch: h.fetch }), 0);
  assert.equal(h.calls.length, 1);
  assert.equal(toasts.length, 0);
});

test("a failing hub never throws", async () => {
  const { ui } = page();
  assert.equal(await ui.cheers({ fetch: async () => { throw new Error("offline"); } }), 0);
});
