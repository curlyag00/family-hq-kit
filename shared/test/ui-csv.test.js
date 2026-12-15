// I2-6: familyUI.csv quotes per RFC 4180 and defuses spreadsheet formulas. Runs ui.js in a fake page.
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

test("csv: quotes commas, quotes and newlines; empty for null; CRLF rows", () => {
  const ui = load();
  assert.strictEqual(ui.csv([["Date", "Note"], ["2026-11-13", 'He said "hi", twice'], ["2026-11-14", "line1\nline2"], [1.5, null]]),
    'Date,Note\r\n2026-11-13,"He said ""hi"", twice"\r\n2026-11-14,"line1\nline2"\r\n1.5,\r\n');
});

test("csv: text that starts like a formula is defused, plain negative numbers are left alone", () => {
  const ui = load();
  assert.strictEqual(ui.csv([["=HYPERLINK(\"http://x\")", "+1 2", "@SUM(A1)", "-5", "-5.25", "-abc"]]),
    "\"'=HYPERLINK(\"\"http://x\"\")\",'+1 2,'@SUM(A1),-5,-5.25,'-abc\r\n");
});
