// HB2-7 (2026-11-12): familyUI.confirm and familyUI.quickDates, run in a tiny fake page (no browser). Run: node --test shared\test
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");

function el(tag) {
  const e = { tag, children: [], style: {}, attrs: {}, listeners: {}, className: "", textContent: "", open: false, parentNode: null, dataset: {}, value: "" };
  e.appendChild = (c) => { c.parentNode = e; e.children.push(c); return c; };
  e.insertBefore = (c) => { c.parentNode = e; e.children.push(c); return c; };
  e.setAttribute = (k, v) => { e.attrs[k] = v; };
  e.addEventListener = (t, f) => { (e.listeners[t] = e.listeners[t] || []).push(f); };
  e.dispatchEvent = (ev) => { (e.listeners[ev.type] || []).forEach((f) => f(ev)); };
  e.click = () => e.dispatchEvent({ type: "click", target: e });
  e.focus = () => { e.focused = true; };
  e.remove = () => { e.removed = true; };
  e.showModal = () => { e.open = true; };
  e.close = () => { if (e.open) { e.open = false; e.dispatchEvent({ type: "close" }); } };
  return e;
}
function page() {
  const body = el("body");
  const document = { hidden: false, activeElement: null, addEventListener() {}, removeEventListener() {}, querySelector: () => null, createElement: el, body };
  const ctx = { document, console, Promise, URLSearchParams, setTimeout, clearTimeout, setInterval: () => 1, clearInterval() {}, Date,
    Event: class { constructor(type) { this.type = type; } } };
  ctx.window = ctx; ctx.addEventListener = () => {}; ctx.removeEventListener = () => {};
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(__dirname, "..", "ui.js"), "utf8"), ctx);
  return { ui: ctx.familyUI, body };
}
const buttons = (d) => { const out = []; const walk = (n) => { if (n.tag === "button") out.push(n); n.children.forEach(walk); }; walk(d); return out; };

test("confirm resolves true on the confirm button and false on Cancel, Escape-style close and a backdrop tap", async () => {
  const { ui, body } = page();
  let p = ui.confirm("Delete the oven?", { confirmLabel: "Delete", danger: true });
  let d = body.children[0];
  assert.strictEqual(d.className, "sheet");
  assert.ok(d.open, "shown as a modal");
  let [no, yes] = buttons(d);
  assert.deepStrictEqual([no.textContent, yes.textContent], ["Cancel", "Delete"]);
  assert.ok(yes.className.includes("danger") && no.focused, "a danger prompt starts on Cancel");
  yes.click(); assert.strictEqual(await p, true); assert.ok(d.removed);

  p = ui.confirm("Keep it?"); d = body.children[1]; [no, yes] = buttons(d);
  assert.ok(yes.focused && yes.className.includes("primary"));
  no.click(); assert.strictEqual(await p, false);

  p = ui.confirm("Escape?"); d = body.children[2]; d.close(); assert.strictEqual(await p, false);   // Escape closes the dialog the same way

  p = ui.confirm("Backdrop?"); d = body.children[3]; d.dispatchEvent({ type: "click", target: d }); assert.strictEqual(await p, false);
});

test("confirm puts the message in text, never parsed as HTML, and a title makes the message a paragraph", () => {
  const { ui, body } = page();
  ui.confirm("<img src=x onerror=alert(1)>", {});
  const head = body.children[0].children[0].children[0].children[0];
  assert.strictEqual(head.textContent, "<img src=x onerror=alert(1)>");
  ui.confirm("This cannot be undone.", { title: "Delete trip?" });
  const inner = body.children[1].children[0];
  assert.strictEqual(inner.children[0].children[0].textContent, "Delete trip?");
  assert.strictEqual(inner.children[1].textContent, "This cannot be undone.");
});

test("quickDates adds Today and Tomorrow buttons that set the local date and fire input + change", () => {
  const { ui } = page();
  const wrap = el("div"); const input = el("input"); wrap.appendChild(input);
  const fired = []; input.addEventListener("input", () => fired.push("input")); input.addEventListener("change", () => fired.push("change"));
  const row = ui.quickDates(input);
  const [today, tomorrow] = row.children;
  assert.deepStrictEqual([today.textContent, tomorrow.textContent], ["Today", "Tomorrow"]);
  const ymd = (off) => { const t = new Date(Date.now() + off * 864e5); return `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, "0")}-${String(t.getDate()).padStart(2, "0")}`; };
  today.click(); assert.strictEqual(input.value, ymd(0));
  tomorrow.click(); assert.strictEqual(input.value, ymd(1));
  assert.deepStrictEqual(fired, ["input", "change", "input", "change"]);
});
