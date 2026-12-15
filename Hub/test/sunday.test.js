/* The Sunday folder (chief of staff step 1, 2026-12-12): when the runner may claim a run, what a reply may hold (at most 5 decisions,
   no links), one retry then "No folder this week", the push once at 08:00, and who may see it (Alex only; the runner's doors need its token). */
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hubsunday-"));
process.env.HEALTH_FILE = path.join(tmp, "health.json");
process.env.MEDIA_FILE = path.join(tmp, "media.json");
process.env.CALENDAR_KEY_FILE = path.join(tmp, "nokey.json");
process.env.INBOX_DIR = path.join(tmp, "inbox");
process.env.TAXES_DIR = path.join(tmp, "taxes");
process.env.SUNDAY_DIR = path.join(tmp, "sunday");
process.env.HUB_PUSH = "off";
process.env.PEOPLE_FILE = path.join(tmp, "people.json");
fs.writeFileSync(process.env.PEOPLE_FILE, JSON.stringify({
  people: [{ email: "alex@x.example", name: "Alex", level: "private" }, { email: "mom@x.example", name: "Mom", level: "adult" }, { email: "kid@x.example", name: "Kid", level: "kid" }],
  extended: [{ email: "bro@y.example", name: "Bro" }],
}));

const { createChiefOfStaff, cleanFolder, weekOf } = require("../src/chiefofstaff");

// Sunday 2026-12-13 in Central (UTC-6 in December)
const at = (iso) => Date.parse(iso);
let clock = at("2026-12-13T12:30:00Z");   // 06:30 Central
const mk = () => createChiefOfStaff({ dir: fs.mkdtempSync(path.join(tmp, "s-")), now: () => clock, alex: "alex@x.example" });
const DEC = (n, extra = {}) => ({ title: `Decision ${n}`, why: "Because", app: "house", homework: ["Quote A $400", "Quote B $450"], ...extra });

test("claims: Sunday from 06:00 Central only, one run at a time, not again once done", () => {
  const s = mk();
  clock = at("2026-12-13T11:59:00Z"); assert.strictEqual(s.claim().job, null, "05:59 Central");
  clock = at("2026-12-12T18:00:00Z"); assert.strictEqual(s.claim().job, null, "a Saturday");
  clock = at("2026-12-13T12:30:00Z");
  const { job } = s.claim();
  assert.ok(job && job.id);
  assert.strictEqual(job.week, "2026-12-13");
  assert.deepStrictEqual(job.apps, ["house", "vehicles", "trips"]);
  assert.strictEqual(s.claim().job, null, "one at a time");
  const r = s.results({ id: job.id, decisions: [DEC(1)], noticed: ["Filter due"] });
  assert.deepStrictEqual(r, { ok: true, decisions: 1, noticed: 1 });
  clock = at("2026-12-13T20:00:00Z");
  assert.strictEqual(s.claim().job, null, "done for the week");
  assert.strictEqual(s.results({ id: job.id, decisions: [] }).status, 409, "a used id is refused");
  assert.strictEqual(weekOf(at("2026-12-17T15:00:00Z")), "2026-12-13", "Thursday belongs to Sunday's folder");
  assert.strictEqual(weekOf(at("2026-12-13T03:00:00Z")), "2026-12-06", "Saturday night in Central is still last week's");
});

test("the reply: at most 5 decisions ranked in order, links and markup removed, fields clipped, bad shapes refused", () => {
  const c = cleanFolder({
    decisions: [DEC(1, { deadline: "2026-12-20", homework: ["Refundable until the 20th: see https://evil.example/pay now", "<script>x</script>", "", 7, "a", "b", "c", "d"] }),
      DEC(2, { app: "bank", deadline: "2026-02-31" }), { title: "" }, "junk", DEC(3), DEC(4), DEC(5), DEC(6), DEC(7)],
    noticed: Array.from({ length: 14 }, (_, i) => `n${i} www.example.com`),
  });
  assert.strictEqual(c.decisions.length, 5);
  assert.deepStrictEqual(c.decisions.map((d) => d.rank), [1, 2, 3, 4, 5]);
  assert.deepStrictEqual(c.decisions.map((d) => d.title), ["Decision 1", "Decision 2", "Decision 3", "Decision 4", "Decision 5"]);
  const d = c.decisions[0];
  assert.strictEqual(d.deadline, "2026-12-20");
  assert.strictEqual(d.homework.length, 6);
  assert.ok(!/https?:|evil|<|>/.test(JSON.stringify(c)), JSON.stringify(d.homework));
  assert.strictEqual(c.decisions[1].app, null, "only house, vehicles or trips");
  assert.strictEqual(c.decisions[1].deadline, null, "not a real date");
  assert.strictEqual(c.noticed.length, 10);
  assert.ok(!/www\./.test(c.noticed.join(" ")));
  assert.ok(cleanFolder({ decisions: "do it" }).error);
  assert.ok(cleanFolder(null).error);
  assert.ok(cleanFolder({ decisions: [{ title: "x".repeat(500), why: "y".repeat(900) }] }).decisions[0].title.length <= 120);
});

test("a failed run is tried once more an hour later, then Today says 'No folder this week' all week", () => {
  const s = mk();
  clock = at("2026-12-13T12:30:00Z");
  const a = s.claim().job;
  assert.deepStrictEqual(s.todayItems("2026-12-13"), [], "nothing while it runs");
  s.results({ id: a.id, error: "claude exited 1" });
  assert.strictEqual(s.claim().job, null, "not straight away");
  assert.deepStrictEqual(s.todayItems("2026-12-13"), [], "the retry is still coming");
  assert.match(s.current().last_error, /claude exited 1/);
  clock = at("2026-12-13T13:31:00Z");
  const b = s.claim().job;
  assert.ok(b && b.id !== a.id, "one retry");
  s.results({ id: b.id, decisions: "not a list" });
  clock = at("2026-12-13T16:00:00Z");
  assert.strictEqual(s.claim().job, null, "no third try");
  clock = at("2026-12-16T15:00:00Z");
  const [i] = s.todayItems("2026-12-16");
  assert.strictEqual(i.title, "No folder this week");
  assert.strictEqual(i.tone, "warn");
  assert.strictEqual(i.link, "/sunday/");
  assert.match(i.detail, /no list of decisions/);
});

test("a run that never answers times out after 40 minutes and counts as a try; no run at all also means no folder", () => {
  const s = mk();
  clock = at("2026-12-13T12:30:00Z");
  s.claim();
  clock = at("2026-12-13T13:11:00Z");
  assert.strictEqual(s.claim().job, null, "timed out now, but the retry waits an hour from then");
  clock = at("2026-12-13T14:12:00Z");
  assert.ok(s.claim().job, "the retry");
  const fresh = mk();
  clock = at("2026-12-10T15:00:00Z");
  assert.deepStrictEqual(fresh.todayItems("2026-12-10"), [], "deployed mid-week: nothing to miss before the first Sunday");
  assert.strictEqual(fresh.current().state, "first");
  clock = at("2026-12-06T12:30:00Z");
  fresh.results({ id: fresh.claim().job.id, decisions: [] });   // last Sunday's ran
  clock = at("2026-12-14T15:00:00Z");   // Monday, the runner never asked on Sunday
  assert.strictEqual(fresh.claim().job, null, "Monday is too late");
  const [i] = fresh.todayItems("2026-12-14");
  assert.strictEqual(i.title, "No folder this week");
  assert.match(i.detail, /AssistantRunner/);
});

test("Today shows the folder all week; one push on Sunday from 08:00, written down before it is sent", async () => {
  const s = mk();
  clock = at("2026-12-13T12:30:00Z");
  const { job } = s.claim();
  s.results({ id: job.id, decisions: [DEC(1, { deadline: "2026-12-15" }), DEC(2)], noticed: [] });
  const [i] = s.todayItems("2026-12-13");
  assert.strictEqual(i.title, "Sunday folder: 2 decisions for you");
  assert.match(i.detail, /^1\. Decision 1 · first deadline 2026-12-15$/);
  assert.strictEqual(i.tone, "warn", "a deadline within 3 days");
  const sent = [];
  const send = async (m) => { sent.push(m); return { sent: 1 }; };
  assert.strictEqual(await s.pushTick(send), null, "07:30 is too early");
  clock = at("2026-12-13T14:05:00Z");
  const r = await s.pushTick(send);
  assert.strictEqual(r.week, "2026-12-13");
  assert.strictEqual(await s.pushTick(send), null, "once");
  assert.strictEqual(sent.length, 1);
  assert.deepStrictEqual({ to: sent[0].to, title: sent[0].title, link: sent[0].link }, { to: "alex@x.example", title: "Your Sunday folder: 2 decisions", link: "/sunday/" });
  const crash = mk();
  clock = at("2026-12-13T12:30:00Z");
  crash.results({ id: crash.claim().job.id, decisions: [] });
  clock = at("2026-12-13T14:05:00Z");
  await assert.rejects(crash.pushTick(async () => { throw new Error("phone gone"); }));
  assert.strictEqual(await crash.pushTick(send), null, "a failed send is not retried into a second push");
  clock = at("2026-12-18T15:00:00Z");
  assert.strictEqual(s.todayItems("2026-12-18")[0].id, "sunday-2026-12-13", "still there on Friday");
  assert.strictEqual(s.todayItems("2026-12-18")[0].tone, "warn", "a deadline that has passed stays yellow");
});

// ---- through the hub: who may see it
let hub, base;
test.before(async () => {
  const apps = require("../src/apps");
  apps.length = 0;
  require("../src/inbox").inbox.runnerToken();
  const { app } = require("../src/server");
  hub = app.listen(0);
  await new Promise((r) => hub.once("listening", r));
  base = `http://127.0.0.1:${hub.address().port}`;
});
test.after(() => hub.close());
const as = (email, url, o = {}) => fetch(base + url, { ...o, headers: { ...(email ? { "Cf-Access-Authenticated-User-Email": email } : {}), ...(o.body ? { "Content-Type": "application/json" } : {}), ...(o.headers || {}) } });

test("access: Alex sees the folder, the page and the Today item; everyone else gets 403; the runner's doors need its token", async () => {
  const week = weekOf(Date.now());
  fs.mkdirSync(process.env.SUNDAY_DIR, { recursive: true });
  fs.writeFileSync(path.join(process.env.SUNDAY_DIR, "sunday.json"), JSON.stringify({ weeks: { [week]: { state: "done", tries: 1, decisions: [{ rank: 1, title: "Pick a roofer", why: "", app: "house", homework: [], deadline: null }], noticed: [] } } }));
  const d = await (await as("alex@x.example", "/_hub/sunday")).json();
  assert.strictEqual(d.current.state, "done");
  assert.strictEqual(d.current.decisions[0].title, "Pick a roofer");
  const page = await as("alex@x.example", "/sunday/");
  assert.strictEqual(page.status, 200);
  assert.match(await page.text(), /Sunday folder/);
  const today = await (await as("alex@x.example", "/_hub/today")).json();
  const all = [...today.overdue, ...today.today, ...today.week];
  assert.ok(all.some((i) => i.app === "sunday" && /1 decision for you/.test(i.title)), JSON.stringify(all.map((i) => i.title)));
  for (const who of ["mom@x.example", "kid@x.example", "bro@y.example", "nobody@z.example", null]) {
    assert.strictEqual((await as(who, "/_hub/sunday")).status, 403, `${who} folder`);
    assert.strictEqual((await as(who, "/sunday/")).status, 403, `${who} page`);
  }
  const mom = await (await as("mom@x.example", "/_hub/today")).json();
  assert.ok(![...mom.overdue, ...mom.today, ...mom.week].some((i) => i.app === "sunday"), "not on Sam's Today");
  assert.strictEqual((await as("alex@x.example", "/_hub/sunday/runner/claim", { method: "POST", body: "{}" })).status, 401);
  assert.strictEqual((await as("alex@x.example", "/_hub/sunday/runner/results", { method: "POST", body: "{}" })).status, 401);
  const token = fs.readFileSync(path.join(process.env.INBOX_DIR, "inbox-runner-token.txt"), "utf8").trim();
  const c = await as(null, "/_hub/sunday/runner/claim", { method: "POST", body: "{}", headers: { "X-Runner-Token": token } });
  assert.strictEqual(c.status, 200);
  assert.ok("job" in (await c.json()));
  assert.strictEqual((await as(null, "/_hub/sunday/runner/results", { method: "POST", body: JSON.stringify({ id: "nope", decisions: [] }), headers: { "X-Runner-Token": token } })).status, 409);
});
