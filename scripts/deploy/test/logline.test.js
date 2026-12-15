// OPS-15: the Tech page's "last error line" helper (scripts\health-logline.ps1) must never show a secret or a long line.
const test = require("node:test");
const assert = require("node:assert");
const path = require("path");
const fs = require("fs");
const os = require("os");
const { execFileSync } = require("child_process");

const LIB = path.join(__dirname, "..", "..", "health-logline.ps1");
const ps = (cmd) => execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", `. '${LIB}'; ${cmd}`], { encoding: "utf8" }).replace(/\r?\n$/, "");
const run = (line) => execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", `. '${LIB}'; Format-LogLine -Line ([Environment]::GetEnvironmentVariable('LINE'))`], { encoding: "utf8", env: { ...process.env, LINE: line } }).replace(/\r?\n$/, "");

test("emails, long tokens and key=value secrets are removed", () => {
  const out = run("Error for alex@example.com token=abcd1234efgh5678 sig AbCdEfGhIjKlMnOpQrStUvWxYz0123456789 failed");
  assert.ok(!/@example/.test(out), out);
  assert.ok(!/abcd1234|AbCdEfGh/.test(out), out);
  assert.match(out, /\[email\]/);
  assert.match(out, /failed$/);
});
test("normal error text is kept, whitespace is collapsed, long lines are cut to 140", () => {
  assert.strictEqual(run("SqliteError:   no such table:  jobs"), "SqliteError: no such table: jobs");
  const long = run("x ".repeat(200));
  assert.ok(long.length <= 140, String(long.length));
  assert.ok(long.length > 100, "cut, not emptied");
});
test("Get-LastLogLine returns the last non-empty line, and nothing for a missing or empty file", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "logline-"));
  const f = path.join(dir, "service-err.log");
  fs.writeFileSync(f, "first line\nsecond line with key=supersecretvalue99\n\n\n");
  const out = ps(`$r = Get-LastLogLine -Path '${f}'; $r.text`);
  assert.match(out, /^second line with key=\[hidden\]$/);
  assert.strictEqual(ps(`$r = Get-LastLogLine -Path '${path.join(dir, "nope.log")}'; if ($null -eq $r) { 'null' } else { 'x' }`), "null");
  fs.writeFileSync(f, "");
  assert.strictEqual(ps(`$r = Get-LastLogLine -Path '${f}'; if ($null -eq $r) { 'null' } else { 'x' }`), "null");
  fs.rmSync(dir, { recursive: true, force: true });
});
