// One-off codemod (2026-12-03): make every Node app's deploy.ps1 print the failing test names, not only the totals.
// Usage: node scripts/deploy/show-failing-tests.js   (run from C:\Apps)
const fs = require("fs");
const path = require("path");

const OLD = [
  'cmd /c "npm test 2>&1" | Select-String "^# (pass|fail)"',
  'if ($LASTEXITCODE -ne 0) { throw "Tests failed - not deploying" }',
];
const NEW = [
  '$testOut = cmd /c "npm test 2>&1"',
  '$testExit = $LASTEXITCODE',
  '$testOut | Select-String "^# (pass|fail)"',
  'if ($testExit -ne 0) { $testOut | Select-String "^\\s*not ok" }',
  'if ($testExit -ne 0) { throw "Tests failed - not deploying" }',
];

const root = path.resolve(__dirname, "..", "..");
let changed = 0;
for (const d of fs.readdirSync(root)) {
  const f = path.join(root, d, "deploy", "deploy.ps1");
  if (!fs.existsSync(f)) continue;
  const src = fs.readFileSync(f, "utf8");
  const nl = src.includes("\r\n") ? "\r\n" : "\n";
  const old = OLD.join(nl);
  if (!src.includes(old)) continue;
  fs.writeFileSync(f, src.replace(old, NEW.join(nl)));
  changed++;
  console.log("changed", d);
}
console.log(changed + " files");
