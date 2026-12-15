// HB2-6 (2026-11-12): familyText (theme.js) in a tiny fake page. Opt-in text size: normal -> large -> larger -> normal, kept in localStorage, shown as <html data-textsize>.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");

function load(stored) {
  const store = stored ? { "parker-textsize": stored } : {};
  const attrs = {};
  const root = { setAttribute: (k, v) => { attrs[k] = v; }, removeAttribute: (k) => { delete attrs[k]; }, getAttribute: (k) => attrs[k] };
  const btns = [];
  const document = { documentElement: root, readyState: "complete", head: null, body: null, addEventListener() {}, querySelectorAll: (s) => (s === ".text-btn" ? btns : []),
    createElement: () => { const b = { listeners: {}, setAttribute(k, v) { this[k] = v; }, getAttribute(k) { return this[k]; }, addEventListener(t, f) { this.listeners[t] = f; } }; btns.push(b); return b; } };
  const ctx = { document, console, localStorage: { getItem: (k) => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = v; } },
    getComputedStyle: () => ({ getPropertyValue: () => "" }), window: null, CustomEvent: class {} };
  ctx.window = ctx; ctx.addEventListener = () => {}; ctx.matchMedia = () => ({ matches: false, addEventListener() {} });
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(__dirname, "..", "theme.js"), "utf8"), ctx);
  return { text: ctx.familyText, attrs, store, btns };
}

test("starts normal with no attribute, cycles normal -> large -> larger -> normal and remembers it", () => {
  const { text, attrs, store } = load();
  assert.strictEqual(text.get(), "normal"); assert.ok(!("data-textsize" in attrs));
  text.next(); assert.deepStrictEqual([text.get(), attrs["data-textsize"], store["parker-textsize"]], ["large", "large", "large"]);
  text.next(); assert.strictEqual(attrs["data-textsize"], "larger");
  text.next(); assert.ok(!("data-textsize" in attrs)); assert.strictEqual(text.get(), "normal");
});

test("a saved size is applied at load; junk is ignored; the button says what a tap does", () => {
  assert.strictEqual(load("larger").attrs["data-textsize"], "larger");
  assert.strictEqual(load("huge").text.get(), "normal");
  const { text, btns } = load();
  const b = text.button(); assert.strictEqual(b.textContent, "A+");
  b.listeners.click(); assert.strictEqual(b.textContent, "A++");
  text.set("nonsense"); assert.strictEqual(text.get(), "large");
});
