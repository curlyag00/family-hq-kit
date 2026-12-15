// CR-5 (2026-12-07): every runner that starts Claude must take its lock-down flags from family-core\claudeargs.js, so no run can come
// up with the built-in tools, Alex's user settings or every MCP server loaded because someone wrote its flags by hand.
// This scans every runner folder for files that start claude.exe and checks they build their flags through the helper.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");

const ROOT = path.join(__dirname, "..", "..", "..");
const RUNNER_DIRS = ["Assistant/runner", "Trips/runner", "FamilyTree/runner"];
// Flags that only the helper may write.
const LOCKDOWN = ["--tools", "--allowedTools", "--disallowedTools", "--strict-mcp-config", "--mcp-config", "--setting-sources",
  "--max-budget-usd", "--no-session-persistence", "--disable-slash-commands", "--dangerously-skip-permissions", "--permission-mode"];

function jsFiles(dir) {
  const abs = path.join(ROOT, dir);
  if (!fs.existsSync(abs)) return [];
  return fs.readdirSync(abs).filter((f) => f.endsWith(".js")).map((f) => path.join(abs, f));
}

const spawners = RUNNER_DIRS.flatMap(jsFiles).filter((f) => /CLAUDE_EXE/.test(fs.readFileSync(f, "utf8")) && /\bspawn\w*\(|\brun\(CLAUDE_EXE/.test(fs.readFileSync(f, "utf8")));

test("the runners that start Claude are found", { skip: "checks the full family monorepo, not this kit" }, () => {
  const names = spawners.map((f) => path.relative(ROOT, f).replace(/\\/g, "/")).sort();
  assert.deepStrictEqual(names, ["Assistant/runner/runner.js", "FamilyTree/runner/runner.js", "Trips/runner/runner.js"]);
});

for (const file of spawners) {
  const rel = path.relative(ROOT, file).replace(/\\/g, "/");
  test(`${rel} builds its flags through claudeargs`, () => {
    const src = fs.readFileSync(file, "utf8");
    assert.match(src, /require\("\.\.\/\.\.\/family-core\/claudeargs"\)/, "must require family-core/claudeargs");
    const code = src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");   // comments may name the flags
    for (const flag of LOCKDOWN) {
      assert.ok(!code.includes(`"${flag}"`) && !code.includes(`'${flag}'`), `${rel} writes ${flag} by hand; use claudeArgs()`);
    }
  });
}

test("no other folder starts claude.exe on its own", () => {
  const skip = new Set(["node_modules", ".git", "_backup", "_tools", "_scratch", "_design-audit", "restic", "Dashboard", "scripts"]);
  const found = [];
  (function walk(dir, depth) {
    if (depth > 3) return;
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (e.name.startsWith(".") || skip.has(e.name)) continue;
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p, depth + 1);
      else if (e.name.endsWith(".js") && !/[\\/]test[\\/]/.test(p)) {
        const s = fs.readFileSync(p, "utf8");
        if (/claude\.exe/i.test(s) && /\bspawn\w*\(/.test(s)) found.push(path.relative(ROOT, p).replace(/\\/g, "/"));
      }
    }
  })(ROOT, 0);
  const outside = found.filter((f) => !RUNNER_DIRS.some((d) => f.startsWith(d + "/")));
  assert.deepStrictEqual(outside, [], "a new place starts Claude: add its folder to RUNNER_DIRS and use claudeArgs()");
});
