// Batch B27 (2026-11-12): saved checklists (TD2-3), pictures (TD2-4), per-person due time + morning list push (TD2-5), family goal (TD2-6).
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "todo-b27-"));
process.env.TODO_DATA_DIR = path.join(tmp, "data");
process.env.SHARED_DIR = path.join(tmp, "shared");
process.env.HUB_PUSH = "off";
fs.mkdirSync(process.env.SHARED_DIR, { recursive: true });
fs.writeFileSync(path.join(process.env.SHARED_DIR, "family.css"), "body{}");
process.env.PEOPLE_FILE = path.join(tmp, "people.json");
const E = { alex: "alex@example.com", sam: "sam@example.com", zoe: "zoe@example.com", max: "max@example.com", lily: "lily@example.com" };
fs.writeFileSync(process.env.PEOPLE_FILE, JSON.stringify({ people: [
  { email: E.alex, name: "Alex", level: "private" }, { email: E.sam, name: "Sam", level: "adult" },
  { email: E.zoe, name: "Zoe", level: "kid" }, { email: E.max, name: "Max", level: "kid" }, { email: E.lily, name: "Lily", level: "kid" },
] }));

const { app } = require("../src/server");
const { db } = require("../src/db");
const T = require("../src/time");
const S = require("../src/store");
const Sch = require("../src/scheduler");
const { duePushes, listPushes } = require("../src/due");
const { guessIcon } = require("../public/parse");

let base, srv;
test.before(async () => { srv = app.listen(0); await new Promise((r) => srv.once("listening", r)); base = `http://127.0.0.1:${srv.address().port}`; });
test.after(() => srv.close());
async function call(who, method, url, body) {
  const headers = { "Content-Type": "application/json" };
  if (who) headers["Cf-Access-Authenticated-User-Email"] = E[who];
  const r = await fetch(base + url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await r.text(); let j = null; try { j = JSON.parse(text); } catch { /* */ }
  return { status: r.status, body: j, text };
}
const as = (who) => ({ get: (u) => call(who, "GET", u), post: (u, b) => call(who, "POST", u, b ?? {}), put: (u, b) => call(who, "PUT", u, b ?? {}), patch: (u, b) => call(who, "PATCH", u, b), del: (u) => call(who, "DELETE", u) });
const today = T.today();

test("TD2-3: save a checklist as a list, use it, only the maker or a parent deletes it", async () => {
  const r = await as("zoe").post("/api/templates", { name: "Bedtime routine", items: ["Brush teeth", "Pajamas", { text: "Read 20 minutes" }, ""] });
  assert.strictEqual(r.status, 201, r.text);
  assert.deepStrictEqual(r.body.templates[0].items, ["Brush teeth", "Pajamas", "Read 20 minutes"]);
  const id = r.body.templates[0].id;
  assert.strictEqual((await as("max").get("/api/templates")).body.templates.length, 1, "everyone sees saved lists");
  assert.strictEqual((await as("max").post("/api/templates", { name: "bedtime ROUTINE", items: ["x"] })).status, 403, "not his to replace");
  assert.strictEqual((await as("max").post("/api/templates", { name: "Empty", items: [] })).status, 400);
  assert.strictEqual((await as("max").del(`/api/templates/${id}`)).status, 403);
  assert.strictEqual((await as("sam").del(`/api/templates/${id}`)).body.templates.length, 0);
  assert.strictEqual((await call(null, "GET", "/api/templates")).status, 401);
});

test("TD2-4: a picture is guessed from the title, can be changed or removed, and repeats keep it", async () => {
  assert.strictEqual(guessIcon("Brush your teeth"), "🪥");
  assert.strictEqual(guessIcon("Feed the fish"), "🐠");
  assert.strictEqual(guessIcon("Call grandma back"), "📞");
  assert.strictEqual(guessIcon("Xylophone quarterly review"), null);
  const t = (await as("alex").post("/api/tasks", { title: "Make your bed", assignee: E.max, due_date: today, repeat: { type: "daily" } })).body;
  assert.strictEqual(t.icon, "🛏️");
  assert.strictEqual((await as("alex").patch(`/api/tasks/${t.id}`, { icon: "<script>" })).status, 400);
  assert.strictEqual((await as("max").patch(`/api/tasks/${t.id}`, { icon: "⭐" })).status, 403, "a parent's task: the kid can't change it");
  assert.strictEqual((await as("alex").patch(`/api/tasks/${t.id}`, { icon: "⭐" })).body.icon, "⭐");
  await as("max").post(`/api/tasks/${t.id}/done`);
  const next = (await as("max").get("/api/tasks")).body.tasks.find((x) => x.title === "Make your bed" && !x.done_at);
  assert.strictEqual(next.icon, "⭐", "the next one in the series keeps the picture");
  assert.strictEqual((await as("alex").patch(`/api/tasks/${next.id}`, { icon: null })).body.icon, null);
  assert.strictEqual((await as("lily").post("/api/tasks", { title: "Something", icon: "" })).body.icon, null, "an explicit none wins over the guess");
});

test("TD2-5: per-person due time moves the due push; the morning list goes once, quietly, only on days with tasks", async () => {
  // pure: Lily's untimed task is due at 15:30, not 18:00
  const task = { id: 9, title: "Piano", assignee: E.lily, created_by: E.alex, due_date: "2026-11-12", due_time: null };
  assert.strictEqual(duePushes([task], new Set(), "2026-11-12", "15:30", () => "15:30").length, 2);
  assert.strictEqual(duePushes([task], new Set(), "2026-11-12", "15:30").length, 0, "default still 18:00");
  const set = [{ email: E.lily, list_push: 1, list_time: "07:00" }, { email: E.max, list_push: 0, list_time: "07:00" }];
  const tasks = [task, { ...task, id: 10, assignee: E.max }, { ...task, id: 11, due_date: "2026-11-13" }];
  assert.deepStrictEqual(listPushes(tasks, set, new Set(), "2026-11-12", "06:59"), []);
  const l = listPushes(tasks, set, new Set(), "2026-11-12", "07:05");
  assert.strictEqual(l.length, 1); assert.strictEqual(l[0].to, E.lily); assert.deepStrictEqual(l[0].tasks.map((t) => t.id), [9]);
  assert.deepStrictEqual(listPushes(tasks, set, new Set([`0|list-2026-11-12|${E.lily}`]), "2026-11-12", "08:00"), [], "once a day");
  assert.deepStrictEqual(listPushes(tasks, set, new Set(), "2026-11-12", "11:30"), [], "stale after 4 hours");

  // HTTP: a kid sets their own, not a sibling's; a parent sets anyone's
  assert.strictEqual((await as("max").put(`/api/settings/${E.lily}`, { due_time: "15:00" })).status, 403);
  assert.strictEqual((await as("max").put(`/api/settings/${E.max}`, { list_push: true })).body.list_push, true);
  assert.strictEqual((await as("max").get("/api/settings")).body.people.length, 1);
  assert.strictEqual((await as("alex").put(`/api/settings/${E.lily}`, { due_time: "25:00" })).status, 400);
  const s = (await as("alex").put(`/api/settings/${E.lily}`, { due_time: "15:30", list_push: true, list_time: "07:00" })).body;
  assert.deepStrictEqual([s.due_time, s.list_push, s.list_time], ["15:30", true, "07:00"]);
  assert.strictEqual((await as("alex").get("/api/settings")).body.people.length, 5);

  // the scheduler: list push (low urgency) then the due push at 15:30
  await as("alex").post("/api/tasks", { title: "Practice piano", assignee: E.lily, due_date: today });
  const sent = [];
  const send = async (m) => { sent.push(m); return { ok: true, sent: 1 }; };
  const at = (hhmm) => new Date(Date.parse(`${today}T12:00:00Z`) + (T.wallMinutes(today, hhmm) - T.wallMinutes(today, T.nowTime(new Date(`${today}T12:00:00Z`)))) * 60000);
  await Sch.tick({ now: at("07:10"), send });
  const list = sent.filter((m) => m.to === E.lily && /today/.test(m.title));
  assert.strictEqual(list.length, 1); assert.strictEqual(list[0].urgency, "low"); assert.match(list[0].body, /Practice piano/);
  await Sch.tick({ now: at("07:20"), send });
  assert.strictEqual(sent.filter((m) => m.to === E.lily && /today/.test(m.title)).length, 1, "not twice");
  await Sch.tick({ now: at("15:31"), send });
  assert.ok(sent.some((m) => m.to === E.lily && m.title === "Due now: Practice piano"), "due at her 15:30, not 18:00");
});

test("TD2-6: family goal counts parent-given tasks since Monday; a kid sees only the total and their own", async () => {
  assert.strictEqual((await as("zoe").put("/api/goal", { per_kid: 3, reward: "Pizza" })).status, 403);
  assert.strictEqual((await as("alex").put("/api/goal", { per_kid: 0.5, reward: "Pizza" })).status, 400);
  assert.strictEqual((await as("alex").put("/api/goal", { per_kid: 3, reward: "" })).status, 400);
  const g = (await as("alex").put("/api/goal", { per_kid: 3, reward: "Movie night" })).body.goal;
  assert.strictEqual(g.target, 9);
  const maxBefore = g.kids.find((k) => k.name === "Max").done;   // the bed task from the picture test
  for (let i = 0; i < 4; i++) {   // four parent-given + one self-made: counts stop at 3 and the self-made one never counts
    const t = (await as("sam").post("/api/tasks", { title: `Job ${i}`, assignee: E.zoe })).body;
    await as("zoe").post(`/api/tasks/${t.id}/done`);
  }
  const own = (await as("zoe").post("/api/tasks", { title: "My own thing" })).body;
  await as("zoe").post(`/api/tasks/${own.id}/done`);
  const kidView = (await as("zoe").get("/api/tasks?done=today")).body.goal;
  assert.deepStrictEqual(kidView.mine, { done: 3, reached: true });
  assert.strictEqual(kidView.total, 3 + maxBefore);
  assert.strictEqual(kidView.kids, undefined, "no sibling counts for a kid");
  const fam = (await as("alex").get("/api/tasks?view=family")).body.goal;
  assert.strictEqual(fam.kids.length, 3); assert.strictEqual(fam.reached, false);
  assert.strictEqual(S.weekStart("2026-11-12"), "2026-11-09"); assert.strictEqual(S.weekStart("2026-11-15"), "2026-11-09"); assert.strictEqual(S.weekStart("2026-11-16"), "2026-11-16");
  assert.strictEqual((await as("alex").put("/api/goal", { per_kid: null })).body.goal, null);
  assert.strictEqual((await as("max").get("/api/goal")).body.goal, null);
});

test("kids loop: a kid finishing a task gets ONE cheer keyed to that task; an adult finishing gets none", async () => {
  const got = [];
  const old = app.locals.cheer;
  app.locals.cheer = async (m) => { got.push(m); return { ok: true }; };
  try {
    const t = (await as("alex").post("/api/tasks", { title: "Feed the fish", assignee: E.zoe, due_date: today })).body;
    assert.strictEqual((await as("zoe").post(`/api/tasks/${t.id}/done`)).status, 200);
    await new Promise((r) => setTimeout(r, 20));
    assert.strictEqual(got.length, 1);
    assert.deepStrictEqual([got[0].to, got[0].app, got[0].key], [E.zoe, "todo", `todo-done-${t.id}`]);
    assert.match(got[0].what, /Feed the fish/);
    const d = (await as("alex").post("/api/tasks", { title: "Dad's own", assignee: E.alex, due_date: today })).body;
    await as("alex").post(`/api/tasks/${d.id}/done`);
    await new Promise((r) => setTimeout(r, 20));
    assert.strictEqual(got.length, 1, "no cheer for a parent");
  } finally { app.locals.cheer = old; }
});
