// Visual polish v3 (2026-12-05): familyUI.ring / track / tile build the shared component markup and escape what they are given.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");

function load() {
  const ctx = { document: { hidden: false, addEventListener() {}, removeEventListener() {}, querySelector: () => null, createElement: () => ({ style: {}, classList: { add() {}, remove() {} }, appendChild() {}, setAttribute() {} }), body: { appendChild() {} } },
    console, Date, setInterval: () => 0, clearInterval() {}, setTimeout: () => 0, clearTimeout() {}, Promise, URLSearchParams };
  ctx.window = ctx; ctx.addEventListener = () => {}; ctx.removeEventListener = () => {};
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(__dirname, "..", "ui.js"), "utf8"), ctx);
  return ctx.familyUI;
}

test("ring: clamps to 0-100, draws no arc at 0, labels itself", () => {
  const ui = load();
  assert.match(ui.ring(50, "Half done"), /aria-label="Half done"/);
  assert.match(ui.ring(150), />100%</);
  assert.doesNotMatch(ui.ring(0), /class="fg"/);
});

test("track and tile escape text; a tile with href is a link", () => {
  const ui = load();
  assert.match(ui.track([{ pct: 120, title: "<x>" }]), /left:100%.*&lt;x&gt;/);
  const t = ui.tile({ icon: "🐟", title: "Fish <b>", text: "pH 7", href: "aquarium/", pill: { cls: "todo", text: "Test due" }, color: "#0ea5e9" });
  assert.match(t, /^<a class="v3-tile" href="aquarium\/"/);
  assert.match(t, /Fish &lt;b&gt;/);
  assert.match(t, /v3-pill todo">Test due/);
  assert.match(ui.tile({ big: 42, title: "x" }), /class="v3-big">42</);
});
