// OPS-7: rollback.ps1 against a throwaway git repo (never the real C:\Apps).
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync, execFileSync } = require("child_process");

const SCRIPT = path.join(__dirname, "..", "rollback.ps1");
const git = (root, ...a) => execFileSync("git", ["-C", root, ...a], { encoding: "utf8" });
const ps = (root, args) => spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", SCRIPT, ...args, "-Root", root], { encoding: "utf8" });
const put = (root, rel, text) => { const f = path.join(root, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); };
const read = (root, rel) => fs.readFileSync(path.join(root, rel), "utf8");

function repo() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "rollback-"));
  git(root, "init", "-q"); git(root, "config", "user.email", "t@example.com"); git(root, "config", "user.name", "t");
  put(root, ".gitignore", "data/\nnode_modules/\n.env\n");
  put(root, "App/a.txt", "v1 a"); put(root, "App/b.txt", "v1 b"); put(root, "Other/o.txt", "other v1");
  git(root, "add", "-A"); git(root, "commit", "-qm", "v1");
  git(root, "update-ref", "refs/deployed/main", "HEAD");
  // v2: modify a, delete b, add c, change Other
  put(root, "App/a.txt", "v2 a"); fs.unlinkSync(path.join(root, "App/b.txt")); put(root, "App/c.txt", "v2 c"); put(root, "Other/o.txt", "other v2");
  git(root, "add", "-A"); git(root, "commit", "-qm", "v2");
  // untracked state that a rollback must never touch
  put(root, "App/data/app.db", "DATABASE"); put(root, "App/.env", "SECRET=1"); put(root, "App/node_modules/x/index.js", "mod");
  return root;
}

test("dry run lists what would change and changes nothing", () => {
  const root = repo();
  const r = ps(root, ["App"]);
  assert.strictEqual(r.status, 0, r.stderr);
  assert.match(r.stdout, /restore\s+M\s+App\/a\.txt/);
  assert.match(r.stdout, /restore\s+D\s+App\/b\.txt/);
  assert.match(r.stdout, /remove\s+App\/c\.txt/);
  assert.match(r.stdout, /DRY RUN/);
  assert.strictEqual(read(root, "App/a.txt"), "v2 a");
});

test("-Apply restores the deployed version of that folder only, never data, .env or node_modules", () => {
  const root = repo();
  const r = ps(root, ["App", "-Apply", "-NoDeploy"]);
  assert.strictEqual(r.status, 0, r.stdout + r.stderr);
  assert.strictEqual(read(root, "App/a.txt"), "v1 a");
  assert.strictEqual(read(root, "App/b.txt"), "v1 b");
  assert.ok(!fs.existsSync(path.join(root, "App/c.txt")), "file added after the deploy is gone");
  assert.strictEqual(read(root, "Other/o.txt"), "other v2", "other folders untouched");
  assert.strictEqual(read(root, "App/data/app.db"), "DATABASE");
  assert.strictEqual(read(root, ".env".replace(/^/, "App/")), "SECRET=1");
  assert.strictEqual(read(root, "App/node_modules/x/index.js"), "mod");
  assert.match(git(root, "diff", "--cached", "--name-only"), /App\/a\.txt/);
  assert.strictEqual(git(root, "log", "--oneline").trim().split("\n").length, 2, "nothing was committed");
});

test("refuses when the app folder has uncommitted changes, unless -Force", () => {
  const root = repo();
  put(root, "App/a.txt", "unsaved edit");
  const r = ps(root, ["App", "-Apply", "-NoDeploy"]);
  assert.notStrictEqual(r.status, 0);
  assert.match(r.stdout + r.stderr, /Refusing/);
  assert.strictEqual(read(root, "App/a.txt"), "unsaved edit");
  const f = ps(root, ["App", "-Apply", "-NoDeploy", "-Force"]);
  assert.strictEqual(f.status, 0, f.stdout + f.stderr);
  assert.strictEqual(read(root, "App/a.txt"), "v1 a");
});

test("already at the deployed version, no ref, and bad names are all handled", () => {
  const root = repo();
  ps(root, ["App", "-Apply", "-NoDeploy"]);
  git(root, "commit", "-qm", "rollback App");
  git(root, "update-ref", "refs/deployed/main", "HEAD");
  assert.match(ps(root, ["App"]).stdout, /nothing to roll back/);
  const noRef = repo(); git(noRef, "update-ref", "-d", "refs/deployed/main");
  const r = ps(noRef, ["App"]); assert.notStrictEqual(r.status, 0); assert.match(r.stdout + r.stderr, /no record of what is deployed/);
  assert.notStrictEqual(ps(root, ["..\Other"]).status, 0);
  assert.notStrictEqual(ps(root, ["Nope"]).status, 0);
});
