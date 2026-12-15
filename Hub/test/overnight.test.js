/* The Overnight page (2026-12-14): the runner's state from its log, each open queue item's kind and "why", Alex's notes, and who may see it. */
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const http = require("http");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hubovernight-"));
const logs = path.join(tmp, "logs"); fs.mkdirSync(logs);
process.env.HEALTH_FILE = path.join(tmp, "health.json");
process.env.MEDIA_FILE = path.join(tmp, "media.json");
process.env.CALENDAR_KEY_FILE = path.join(tmp, "nokey.json");
process.env.INBOX_DIR = path.join(tmp, "inbox");
process.env.TAXES_DIR = path.join(tmp, "taxes");
process.env.SUNDAY_DIR = path.join(tmp, "sunday");
process.env.HUB_PUSH = "off";
process.env.OVERNIGHT_QUEUE = path.join(tmp, "queue.md");
process.env.OVERNIGHT_DONE = path.join(tmp, "done.md");
process.env.OVERNIGHT_LOGS = logs;
process.env.PEOPLE_FILE = path.join(tmp, "people.json");
fs.writeFileSync(process.env.PEOPLE_FILE, JSON.stringify({
  people: [{ email: "alex@x.example", name: "Alex", level: "private" }, { email: "mom@x.example", name: "Mom", level: "adult" }],
}));

const QUEUE = `# Overnight queue

## The queue (in order)

### Group A (Alex, 2026-12-10: notes)

- [ ] **Road story, step 2** (after Alex's Angel Fire test): trivia. **Grill again first.** The runner skips this item.

- [ ] [opus] **Powder mountain** (grilled; NOT before 2026-12-24, after the trip)
  What: a mountain. Grill again first is NOT in the head, so it does not count.
- [ ] [sonnet] **Rain gauge** **NOT before the Ecowitt shows in
  Home Assistant** (Alex buys a WH40 gauge + GW1100 gateway, mounts it). Until then the runner skips this item.
  What: measured rain.
- [x] [opus] **Coach, step 1: the plan** (DONE 2026-12-14: \`c5ecb03\`; deployed)
- [ ] [opus] **Coach, step 2: the voice** (after step 1; grilled 2026-12-14)
  What: speak.
- [ ] [opus] **Coach, step 3: more** (after step 2)
- [ ] [opus] **Lab, step 2: report** (after step 1 has 2 weeks of data)
- [ ] [opus] **Park, step 2: waits** (after step 1; **not before 8 recorded open days at the park**, and not while broken)
- [ ] [opus] **Kit, step 1: export** (grilled) **TAKEN BY CLAUDE DUET 2026-12-14 (branch \`duet/kit\`): the runner skips this item.**
- [ ] [opus] **Video, step 3: YOUTUBE: RE-GRILL BEFORE BUILDING (2026-12-14).** Locked private.

## For Alex in the morning

- **Coach, step 2 (2026-12-14): install Parker Tracks 0.6.0 on your phone.** Open the Tracks page.
- **Park Day (2026-12-14): live, nothing to do.** It polls.
- **Old thing (2026-12-01): a real-phone look, please.** Games.
`;
const DONE = `- [x] **Lab, step 1: records** (DONE 2026-12-13 (runner), merged)\n- [x] **Ancient** (DONE 2026-11-01)\n`;
fs.writeFileSync(process.env.OVERNIGHT_QUEUE, QUEUE);
fs.writeFileSync(process.env.OVERNIGHT_DONE, DONE);

const ov = require("../src/overnight");
const NOW = Date.parse("2026-12-14T17:40:00");   // local time, like the log lines

const log = (lines) => fs.writeFileSync(path.join(logs, "2026-12-14.log"), lines.join("\n") + "\n");
const L = (hm, msg) => `2026-12-14 ${hm}:00  ${msg}`;

test("each open item gets the right kind and why", () => {
  log([L("15:46", "overnight runner started; stop at 2026-12-15 07:00; claude = x; model = sonnet")]);
  const r = ov.report({ now: () => NOW });
  const k = Object.fromEntries(r.open.map((i) => [i.title, i]));
  assert.strictEqual(k["Road story, step 2"].kind, "you");
  assert.match(k["Road story, step 2"].why, /planning chat.*after your Angel Fire test/);
  assert.strictEqual(k["Powder mountain"].kind, "wait");
  assert.strictEqual(k["Powder mountain"].why, "Not before 2026-12-24.");
  assert.strictEqual(k["Rain gauge"].kind, "you");
  assert.match(k["Rain gauge"].why, /^Needs hardware: buy a WH40 gauge \+ GW1100 gateway; it starts once the Ecowitt shows in Home Assistant\.$/);
  assert.strictEqual(k["Coach, step 2: the voice"].kind, "ready", "step 1 is ticked");
  assert.match(k["Coach, step 3: more"].why, /^Waits for step 2 \(the voice\)/);
  assert.match(k["Lab, step 2: report"].why, /Step 1 is done; still waits for: has 2 weeks of data/, "step 1 found in the DONE file");
  assert.match(k["Park, step 2: waits"].why, /^Waits for data: 8 recorded open days at the park/);
  assert.strictEqual(k["Kit, step 1: export"].kind, "duet");
  assert.match(k["Kit, step 1: export"].why, /duet\/kit/);
  assert.strictEqual(k["Video, step 3: YOUTUBE: RE-GRILL BEFORE BUILDING (2026-12-14)."].kind, "you");
  assert.deepStrictEqual(r.counts, { open: 9, ready: 1, you: 3, wait: 4, duet: 1, asks: 2 });
  assert.deepStrictEqual(r.finished.map((f) => f.title), ["Coach, step 1: the plan", "Lab, step 1: records"]);
  const notes = r.morning;
  assert.deepStrictEqual(notes.map((b) => b.fyi), [false, true, false]);
  assert.strictEqual(notes[2].age, 13);
});

test("the runner's state from its log", () => {
  log([L("15:46", "overnight runner started; stop at 2026-12-15 07:00; claude = x"),
    L("15:47", "5-hour usage is at the headroom line: waiting until 16:53 (its reset), then checking again")]);
  let r = ov.report({ now: () => Date.parse("2026-12-14T16:00:00") }).runner;
  assert.strictEqual(r.state, "waiting");
  assert.match(r.label, /usage reset/);

  log([L("15:46", "overnight runner started; stop at 2026-12-15 07:00; claude = x"),
    L("17:09", "usage before the next item: 5-hour 35% used, weekly 55% used; a new item"),
    L("17:09", "run 3 starting"),
    L("17:09", "run 3: the next item is tagged [opus]; starting it again on opus")]);
  fs.writeFileSync(path.join(logs, "2026-12-14_170939_run3.jsonl"), [
    JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text: "Plan set. **Reading** the recorder." }] } }),
    JSON.stringify({ type: "assistant", message: { content: [{ type: "tool_use", name: "Bash", input: { command: "npm test\nmore" } }] } }),
  ].join("\n") + "\n");
  fs.writeFileSync(path.join(logs, "usage-probe.jsonl"), "{}\n");   // newer, but not a run
  r = ov.report({ now: () => Date.parse("2026-12-14T17:20:00") }).runner;
  assert.strictEqual(r.state, "working");
  assert.strictEqual(r.onModel, "opus");
  assert.deepStrictEqual(r.usage && [r.usage.five, r.usage.week], [35, 55]);
  assert.strictEqual(r.item, "Coach, step 2: the voice", "the first ready item");
  assert.strictEqual(r.now.said, "Plan set. Reading the recorder.");
  assert.strictEqual(r.now.doing, "Bash: npm test");
  r = ov.report({ now: () => Date.parse("2026-12-14T21:00:00") }).runner;
  assert.strictEqual(r.state, "silent", "no word for longer than an item may run");

  log([L("15:46", "overnight runner started; stop at 2026-12-15 07:00"), L("17:09", "run 3 starting"),
    L("17:30", "run 3 -> done  (- Shipped it. | Next is X. | OVERNIGHT-RESULT: done)"), L("17:31", "runner stopped by hand (Alex)")]);
  r = ov.report({ now: () => Date.parse("2026-12-14T17:35:00") }).runner;
  assert.strictEqual(r.state, "stopped");
  assert.deepStrictEqual(r.results.map((x) => [x.run, x.result, x.said]), [[3, "done", "Shipped it. Next is X."]]);
});

test("no queue file: a clear error, not a crash", () => {
  const r = ov.report({ queue: path.join(tmp, "missing.md") });
  assert.match(r.error, /read grant/);
});

test("only Alex sees /_hub/overnight and the page", async () => {
  const { app } = require("../src/server");
  const srv = app.listen(0, "127.0.0.1"); await new Promise((r) => srv.once("listening", r));
  const get = (p, email) => new Promise((res, rej) => http.get({ host: "127.0.0.1", port: srv.address().port, path: p, headers: email ? { "Cf-Access-Authenticated-User-Email": email } : {} },
    (r) => { let b = ""; r.on("data", (c) => (b += c)); r.on("end", () => res({ status: r.statusCode, body: b })); }).on("error", rej));
  try {
    assert.strictEqual((await get("/_hub/overnight", "mom@x.example")).status, 403);
    assert.strictEqual((await get("/tech/overnight/", "mom@x.example")).status, 403);
    const r = await get("/_hub/overnight", "alex@x.example");
    assert.strictEqual(r.status, 200);
    assert.strictEqual(JSON.parse(r.body).counts.open, 9);
    const p = await get("/tech/overnight/", "alex@x.example");
    assert.strictEqual(p.status, 200);
    assert.match(p.body, /<h1>Overnight<\/h1>/);
  } finally { srv.close(); }
});
