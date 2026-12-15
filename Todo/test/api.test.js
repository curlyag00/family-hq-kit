const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "todo-test-"));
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
const Sch = require("../src/scheduler");

let base, srv;
test.before(async () => { srv = app.listen(0); await new Promise((r) => srv.once("listening", r)); base = `http://127.0.0.1:${srv.address().port}`; });
test.after(() => srv.close());

async function call(who, method, url, body) {
  const headers = { "Content-Type": "application/json" };
  if (who) headers["Cf-Access-Authenticated-User-Email"] = E[who] || who;
  const r = await fetch(base + url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await r.text();
  let j = null; try { j = JSON.parse(text); } catch { /* html */ }
  return { status: r.status, body: j, text, headers: r.headers };
}
const as = (who) => ({ get: (u) => call(who, "GET", u), post: (u, b) => call(who, "POST", u, b ?? {}), patch: (u, b) => call(who, "PATCH", u, b), del: (u) => call(who, "DELETE", u) });
const today = T.today();
const tomorrow = T.addDays(today, 1);
const yesterday = T.addDays(today, -1);

const sent = [];
app.locals.send = async (m) => { sent.push(m); return { ok: true, sent: 1 }; };

async function given(extra = {}) { // a task Alex gives Max
  const r = await as("alex").post("/api/tasks", { title: "Take out the trash", assignee: E.max, due_date: today, ...extra });
  assert.strictEqual(r.status, 201, r.text);
  return r.body;
}

test("no email, or an email not in people.json, gets 401 and sees nothing", async () => {
  for (const who of [null, "nobody@example.com"]) {
    for (const [m, u] of [["GET", "/api/tasks"], ["GET", "/api/people"], ["POST", "/api/tasks"], ["GET", "/api/tasks/1"], ["POST", "/api/tasks/1/done"]]) {
      assert.strictEqual((await call(who, m, u, m === "POST" ? { title: "x" } : undefined)).status, 401, `${who} ${m} ${u}`);
    }
    assert.deepStrictEqual((await call(who, "GET", "/api/today")).body.items, []);
    assert.deepStrictEqual((await call(who, "GET", "/api/changes?since=2020-01-01")).body.changes, []);
  }
});

test("creating: adults for anyone, kids for themselves only", async () => {
  assert.strictEqual((await as("sam").post("/api/tasks", { title: "Piano", assignee: E.lily })).status, 201);
  assert.strictEqual((await as("max").post("/api/tasks", { title: "Mine" })).status, 201);
  assert.strictEqual((await as("max").post("/api/tasks", { title: "Mine", assignee: E.max })).status, 201);
  assert.strictEqual((await as("max").post("/api/tasks", { title: "Not mine", assignee: E.zoe })).status, 403);
  assert.strictEqual((await as("max").post("/api/tasks", { title: "Not mine", assignee: E.alex })).status, 403);
  assert.strictEqual((await as("alex").post("/api/tasks", { title: "   " })).status, 400);
  assert.strictEqual((await as("alex").post("/api/tasks", { title: "x".repeat(141) })).status, 400);
  assert.strictEqual((await as("alex").post("/api/tasks", { title: "x", assignee: "stranger@example.com" })).status, 400);
  assert.strictEqual((await as("alex").post("/api/tasks", { title: "x", due_date: "2026-02-30" })).status, 400);
  assert.strictEqual((await as("alex").post("/api/tasks", { title: "x", due_time: "25:00" })).status, 400);
  assert.strictEqual((await as("alex").post("/api/tasks", { title: "x", repeat: { type: "nope" } })).status, 400);
});

test("a kid cannot edit, re-date, reassign, skip or delete a task a parent gave them: 403 each", async () => {
  const t = await given({ repeat: { type: "daily", n: 1 } });
  const kid = as("max");
  for (const patch of [{ title: "x" }, { notes: "x" }, { due_date: tomorrow }, { due_time: "10:00" }, { remind_at: "09:00" }, { repeat: null }, { important: true }, { assignee: E.zoe }, { checklist: [{ text: "a" }] }]) {
    assert.strictEqual((await kid.patch(`/api/tasks/${t.id}`, patch)).status, 403, JSON.stringify(patch));
  }
  assert.strictEqual((await kid.post(`/api/tasks/${t.id}/skip`)).status, 403);
  assert.strictEqual((await kid.del(`/api/tasks/${t.id}`)).status, 403);
  const after = (await as("alex").get(`/api/tasks/${t.id}`)).body;
  assert.strictEqual(after.title, "Take out the trash");
  assert.strictEqual(after.due_date, today);
  assert.strictEqual(after.assignee, E.max);
  // what the kid sees says so, so the page can render it read-only
  const kv = (await kid.get(`/api/tasks/${t.id}`)).body;
  assert.strictEqual(kv.locked, true);
  assert.strictEqual(kv.can.edit, false);
  assert.strictEqual(kv.can.complete, true);
  assert.strictEqual(kv.can.note, true);
});

test("a kid can add a note (an activity entry, not an edit of notes) and tick checklist items; the parent sees both", async () => {
  const t = await given({ notes: "Both bins", checklist: ["Kitchen", "Bathroom"] });
  const kid = as("max");
  const n = await kid.post(`/api/tasks/${t.id}/note`, { text: "I did half, need more bags" });
  assert.strictEqual(n.status, 200);
  const item = t.checklist[0].id;
  const c = await kid.post(`/api/tasks/${t.id}/check/${item}`, { done: true });
  assert.strictEqual(c.status, 200);
  assert.strictEqual(c.body.checklist_done, 1);
  const parent = (await as("alex").get(`/api/tasks/${t.id}`)).body;
  assert.strictEqual(parent.notes, "Both bins", "notes untouched");
  assert.ok(parent.activity.some((a) => a.kind === "note" && a.who_name === "Max" && /half/.test(a.text)));
  assert.deepStrictEqual(parent.last_note, { who: "Max", text: "I did half, need more bags" });
  assert.strictEqual((await as("zoe").post(`/api/tasks/${t.id}/note`, { text: "hi" })).status, 404, "another kid cannot even see it");
  assert.strictEqual((await kid.post(`/api/tasks/${t.id}/note`, { text: "  " })).status, 400);
});

test("visibility: a kid sees only their own and assigned tasks; adults see all; the family view is adults only", async () => {
  const t = await given({ title: "Only Max" });
  const list = async (who) => (await as(who).get("/api/tasks")).body.tasks.map((x) => x.id);
  assert.ok((await list("max")).includes(t.id));
  assert.ok(!(await list("zoe")).includes(t.id));
  assert.ok(!(await list("alex")).includes(t.id), "mine = assigned to me");
  assert.strictEqual((await as("zoe").get(`/api/tasks/${t.id}`)).status, 404);
  assert.strictEqual((await as("zoe").post(`/api/tasks/${t.id}/done`)).status, 404);
  const fam = await as("sam").get("/api/tasks?view=family");
  assert.ok(fam.body.tasks.some((x) => x.id === t.id));
  assert.ok(fam.body.kids.some((k) => k.name === "Max"));
  assert.strictEqual((await as("max").get("/api/tasks?view=family")).status, 403);
  assert.strictEqual((await as("max").get("/api/people")).body.people.length, 1);
  assert.strictEqual((await as("alex").get("/api/people")).body.people.length, 5);
});

test("a kid has full control of a task they made for themselves", async () => {
  const mine = (await as("max").post("/api/tasks", { title: "Practise", due_date: today })).body;
  const kid = as("max");
  assert.strictEqual((await kid.patch(`/api/tasks/${mine.id}`, { title: "Practise guitar", due_date: tomorrow })).status, 200);
  assert.strictEqual((await kid.patch(`/api/tasks/${mine.id}`, { assignee: E.zoe })).status, 403, "but not give it away");
  assert.strictEqual((await kid.del(`/api/tasks/${mine.id}`)).status, 200);
  assert.strictEqual((await kid.get(`/api/tasks/${mine.id}`)).status, 404);
  assert.strictEqual((await kid.post(`/api/tasks/${mine.id}/restore`)).status, 200);
});

test("adults edit and delete any task; editing records the activity", async () => {
  const t = await given();
  const r = await as("sam").patch(`/api/tasks/${t.id}`, { title: "Take out all the trash", due_time: "17:00", assignee: E.zoe });
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.body.assignee, E.zoe);
  assert.ok(r.body.activity.some((a) => a.kind === "edited" && /title/.test(a.text)));
  assert.ok(r.body.activity.some((a) => a.kind === "assigned" && /Zoe/.test(a.text)));
  assert.strictEqual((await as("sam").del(`/api/tasks/${t.id}`)).status, 200);
  assert.strictEqual((await as("sam").get(`/api/tasks/${t.id}`)).status, 404);
});

test("complete and Undo: done, then reopen inside the window; a kid cannot reopen after it", async () => {
  const t = await given();
  const kid = as("max");
  const d = await kid.post(`/api/tasks/${t.id}/done`);
  assert.strictEqual(d.status, 200);
  assert.strictEqual(d.body.id, t.id);
  assert.strictEqual((await kid.post(`/api/tasks/${t.id}/done`)).status, 409, "already done");
  assert.strictEqual((await kid.post(`/api/tasks/${t.id}/reopen`)).status, 200, "Undo");
  await kid.post(`/api/tasks/${t.id}/done`);
  db.prepare("UPDATE tasks SET done_at=? WHERE id=?").run(new Date(Date.now() - 10 * 60e3).toISOString(), t.id);
  assert.strictEqual((await kid.post(`/api/tasks/${t.id}/reopen`)).status, 403);
  assert.strictEqual((await as("alex").post(`/api/tasks/${t.id}/reopen`)).status, 200, "a parent always can");
  assert.strictEqual((await as("zoe").post(`/api/tasks/${t.id}/done`)).status, 404);
});

test("repeating: finishing makes the next one at once (fresh checklist); Undo removes it; skip is not done", async () => {
  const t = await given({ repeat: { type: "daily", n: 1 }, checklist: ["a", "b"], due_time: "07:00" });
  await as("max").post(`/api/tasks/${t.id}/check/${t.checklist[0].id}`, { done: true });
  const d = await as("max").post(`/api/tasks/${t.id}/done`);
  assert.strictEqual(d.body.next.due_date, tomorrow);
  assert.strictEqual(d.body.next.due_time, "07:00");
  assert.strictEqual(d.body.next.assignee, E.max);
  assert.strictEqual(d.body.next.series_id, t.series_id);
  assert.deepStrictEqual(d.body.next.checklist.map((c) => c.done), [false, false]);
  assert.strictEqual((await as("max").get(`/api/tasks/${d.body.next.id}`)).status, 200);
  await as("max").post(`/api/tasks/${t.id}/reopen`);
  assert.strictEqual((await as("max").get(`/api/tasks/${d.body.next.id}`)).status, 404, "the made-ahead copy is gone");
  const t2 = await given({ title: "Skippable", repeat: { type: "weekly", n: 1, days: [T.weekday(today)] } });
  const s = await as("alex").post(`/api/tasks/${t2.id}/skip`);
  assert.strictEqual(s.status, 200);
  assert.strictEqual(s.body.next.due_date, T.addDays(today, 7));
  assert.strictEqual(s.body.task.skipped, true);
  assert.strictEqual((await as("alex").post(`/api/tasks/${(await given()).id}/skip`)).status, 400, "only repeating tasks skip");
});

test("Today: only the viewer's own tasks, overdue and the next 7 days, with Done + Undo; no-date tasks stay off it", async () => {
  db.exec("DELETE FROM tasks");
  const mk = (who, b) => as(who).post("/api/tasks", b).then((r) => r.body);
  const od = await mk("alex", { title: "Overdue", assignee: E.max, due_date: yesterday });
  const far = await mk("alex", { title: "Far off", assignee: E.max, due_date: T.addDays(today, 9) });
  const nodate = await mk("alex", { title: "Someday", assignee: E.max });
  const week = await mk("alex", { title: "This week", assignee: E.max, due_date: T.addDays(today, 3), due_time: "15:30", checklist: ["a", "b"] });
  await mk("alex", { title: "Abby only", assignee: E.lily, due_date: today });
  await mk("alex", { title: "Alex's own", due_date: today, important: true });
  const j = (await as("max").get("/api/today")).body;
  assert.deepStrictEqual(j.items.map((i) => i.title), ["Overdue", "This week"]);
  assert.strictEqual(j.items[0].tone, "bad");
  assert.strictEqual(j.items[1].detail, "3:30pm · from Alex · 0 of 2");
  assert.deepStrictEqual(j.items[0].actions[0], { label: "Done", method: "POST", path: `api/tasks/${od.id}/done`, undo: { method: "POST", path: `api/tasks/${od.id}/reopen` } });
  assert.ok(![far, nodate].some((x) => j.items.some((i) => i.id === `task-${x.id}`)));
  assert.ok(!j.items.some((i) => i.id === "kids"), "kids get no family summary");
  const a = (await as("lily").get("/api/today")).body.items;
  assert.deepStrictEqual(a.map((i) => i.title), ["Abby only"]);
  const d = (await as("alex").get("/api/today")).body.items;
  assert.deepStrictEqual(d.map((i) => i.title).slice(0, 1), ["⭐ Alex's own"]);
  const kids = d.find((i) => i.id === "kids");
  assert.match(kids.title, /^Kids' tasks: Zoe all done · Max 1 overdue · Lily 1 to do$|^Kids' tasks: .*Max 1 overdue/);
  assert.match(kids.title, /Max 1 overdue/);
  assert.match(kids.title, /Zoe all done/);
  assert.match(kids.title, /Lily 1 to do/);
  // Done through the hub path, then it leaves Today
  const run = await call("max", "POST", `/api/tasks/${week.id}/done`);
  assert.strictEqual(run.status, 200);
  assert.deepStrictEqual((await as("max").get("/api/today")).body.items.map((i) => i.title), ["Overdue"]);
});

test("a parent sees the newest kid note on their own Today detail", async () => {
  db.exec("DELETE FROM tasks");
  const t = (await as("alex").post("/api/tasks", { title: "Alex's job", due_date: today })).body;
  await as("alex").post(`/api/tasks/${t.id}/note`, { text: "remember the receipts" });
  const item = (await as("alex").get("/api/today")).body.items.find((i) => i.id === `task-${t.id}`);
  assert.match(item.detail, /Alex: remember the receipts/);
});

// ---------------------------------------------------------------- pushes
const clock = (date, time) => new Date(`${date}T${time}:00-06:00`); // Central standard time (November)
const mid = "2026-11-04";

test("the scheduler: due push to assignee and assigner once; a restart does not repeat it; done push is low and goes to the giver", async () => {
  db.exec("DELETE FROM tasks; DELETE FROM pushes;"); sent.length = 0;
  const t = await given({ due_date: mid, due_time: "16:00" });
  const send = app.locals.send;
  assert.deepStrictEqual(await Sch.tick({ now: clock(mid, "15:59"), send }), []);
  const r = await Sch.tick({ now: clock(mid, "16:00"), send });
  assert.strictEqual(r.length, 2);
  assert.deepStrictEqual(sent.map((m) => m.to).sort(), [E.alex, E.max].sort());
  const toMax = sent.find((m) => m.to === E.max), toAlex = sent.find((m) => m.to === E.alex);
  assert.match(toMax.title, /Due now: Take out the trash/);
  assert.match(toAlex.title, /Max hasn't finished/);
  assert.strictEqual(toMax.link, `/todo/#task=${t.id}`);
  assert.strictEqual(toMax.app, "todo");
  assert.strictEqual(toMax.urgency, "normal");
  assert.deepStrictEqual(await Sch.tick({ now: clock(mid, "16:01"), send }), [], "next minute: nothing");
  // "restart": a brand new tick with the same database
  assert.deepStrictEqual(await Sch.tick({ now: clock(mid, "17:30"), send }), []);
  assert.strictEqual(sent.length, 2);
  // done push
  sent.length = 0;
  await as("max").post(`/api/tasks/${t.id}/done`);
  await new Promise((r) => setTimeout(r, 50));
  assert.strictEqual(sent.length, 1);
  assert.strictEqual(sent[0].to, E.alex);
  assert.strictEqual(sent[0].urgency, "low");
  assert.match(sent[0].title, /Max finished/);
});

test("the scheduler: catch-up once after downtime, stale ones skipped, finished tasks never push", async () => {
  db.exec("DELETE FROM tasks; DELETE FROM pushes;"); sent.length = 0;
  const a = await given({ title: "Missed minutes", assignee: E.max, due_date: mid, due_time: "10:00" });
  const stale = await given({ title: "Ancient", due_date: "2026-11-02", due_time: "10:00" });
  const done = await given({ title: "Finished", due_date: mid, due_time: "10:00" });
  await as("max").post(`/api/tasks/${done.id}/done`); sent.length = 0;
  db.exec("DELETE FROM pushes;");
  await Sch.tick({ now: clock(mid, "13:00"), send: app.locals.send });
  assert.ok(sent.every((m) => /Missed minutes/.test(m.title)), JSON.stringify(sent.map((m) => m.title)));
  assert.strictEqual(sent.length, 2);
  void a; void stale;
});

test("the scheduler: a reminder goes to the assignee only; a held or muted push counts as handled; no phone is recorded, not retried", async () => {
  db.exec("DELETE FROM tasks; DELETE FROM pushes;"); sent.length = 0;
  const t = await given({ due_date: mid, due_time: "18:00", remind_at: "16:00" });
  await Sch.tick({ now: clock(mid, "16:00"), send: app.locals.send });
  assert.deepStrictEqual(sent.map((m) => [m.to, m.title]), [[E.max, "Reminder: Take out the trash"]]);
  // quiet hours: the hub says held -> handled, never retried
  const held = [];
  await Sch.tick({ now: clock(mid, "18:00"), send: async (m) => { held.push(m); return m.to === E.max ? { ok: true, sent: 0, held: 1 } : { ok: false, sent: 0, error: "nothing was sent" }; } });
  assert.strictEqual(held.length, 2);
  const again = [];
  await Sch.tick({ now: clock(mid, "18:05"), send: async (m) => { again.push(m); return { ok: true, sent: 1 }; } });
  assert.deepStrictEqual(again, [], "held and no-phone are both final");
  const rows = db.prepare("SELECT to_email, result FROM pushes WHERE task_id=? AND kind='due'").all(t.id);
  assert.ok(rows.find((r) => r.to_email === E.max).result.startsWith("held"));
  assert.ok(rows.find((r) => r.to_email === E.alex).result.startsWith("not delivered"));
});

test("the scheduler: a hub that did not answer is retried next minute; editing the date re-arms the push", async () => {
  db.exec("DELETE FROM tasks; DELETE FROM pushes;");
  const t = await given({ due_date: mid, due_time: "16:00", assignee: E.alex });
  let n = 0;
  await Sch.tick({ now: clock(mid, "16:00"), send: async () => { n++; return { ok: false, sent: 0, error: "hub unreachable: fetch failed" }; } });
  assert.strictEqual(n, 1);
  const ok = [];
  await Sch.tick({ now: clock(mid, "16:01"), send: async (m) => { ok.push(m); return { ok: true, sent: 1 }; } });
  assert.strictEqual(ok.length, 1, "retried once and then done");
  await as("alex").patch(`/api/tasks/${t.id}`, { due_time: "19:00" });
  const later = [];
  await Sch.tick({ now: clock(mid, "19:00"), send: async (m) => { later.push(m); return { ok: true, sent: 1 }; } });
  assert.strictEqual(later.length, 1, "a new time pushes again");
});

test("the scheduler obeys HUB_PUSH=off through the real client (no phone is ever buzzed by a test)", async () => {
  const { pushAlex } = require("../../access/hubpush");
  const r = await pushAlex({ title: "x" });
  assert.strictEqual(r.ok, false);
  assert.match(r.error, /HUB_PUSH=off/);
});

// ---------------------------------------------------------------- the rest
test("summary (counts only), changes, the assistant manifest", async () => {
  db.exec("DELETE FROM tasks");
  await given({ due_date: yesterday });
  const s = (await call(null, "GET", "/api/summary")).body;
  assert.strictEqual(s.open, 1); assert.strictEqual(s.overdue, 1);
  assert.ok(!JSON.stringify(s).includes("trash"));
  assert.strictEqual((await call("alex", "GET", "/api/changes")).status, 400);
  const c = (await call("max", "GET", "/api/changes?since=2020-01-01")).body.changes;
  assert.ok(c.some((x) => /Take out the trash/.test(x.what)));
  assert.deepStrictEqual((await call("zoe", "GET", "/api/changes?since=2020-01-01")).body.changes, [], "another kid sees none of it");
  const m = (await call("alex", "GET", "/api/agent")).body;
  for (const t of m.tools) {
    assert.match(t.name, /^[a-z][a-z0-9_]{1,40}$/);
    assert.match(t.path, /^\/api\/[A-Za-z0-9/_{}.-]*$/);
    assert.strictEqual(t.method === "GET", t.risk === "read");
    const needsArgs = t.path.includes("{") || (t.params && (t.params.required || []).length);
    if (t.method === "GET" && !needsArgs) assert.strictEqual((await call("alex", "GET", t.path)).status, 200, t.path);
  }
  assert.ok(m.tools.some((t) => t.name === "my_tasks") && m.tools.some((t) => t.name === "family_tasks"));
});

test("serves only public\\ and _shared\\ (never .env, source, data or the database), and no stale caching", async () => {
  for (const p of ["/.env", "/package.json", "/src/server.js", "/src/store.js", "/data/todo.db", "/agent.json", "/migrations/002_tasks.sql", "/%2e%2e/package.json", "/..%2fpackage.json", "/_shared/../package.json"]) {
    const r = await call(null, "GET", p);
    assert.ok([404, 400, 403].includes(r.status), `${p} -> ${r.status}`);
  }
  const page = await call(null, "GET", "/");
  assert.strictEqual(page.status, 200);
  assert.strictEqual(page.headers.get("cache-control"), "private, no-cache");
  assert.match(page.text, /data-app="todo"/);
  assert.ok(!/(src|href)="\//.test(page.text), "no absolute URLs in the page: the hub serves it under /todo/");
  assert.ok(!/class="[^"]*\bhit\b/.test(page.text));
  assert.strictEqual((await call(null, "GET", "/parse.js")).status, 200);
});

test("unknown API paths are a JSON 404, not the page", async () => {
  const r = await call("alex", "GET", "/api/nope");
  assert.strictEqual(r.status, 404);
  assert.deepStrictEqual(r.body, { error: "no such endpoint" });
});

test("several people at once: one separate task per person, each with its own assignee", async () => {
  db.exec("DELETE FROM tasks");
  const r = await as("alex").post("/api/tasks", { title: "Clean your room", assignees: [E.max, E.zoe, E.max, E.lily], due_date: today });
  assert.strictEqual(r.status, 201);
  assert.deepStrictEqual(r.body.tasks.map((t) => t.assignee).sort(), [E.lily, E.max, E.zoe].sort(), "duplicates collapse");
  assert.strictEqual(new Set(r.body.tasks.map((t) => t.id)).size, 3);
  assert.strictEqual(new Set(r.body.tasks.map((t) => t.series_id)).size, 3, "not one shared series: each completes on its own");
  await as("max").post(`/api/tasks/${r.body.tasks.find((t) => t.assignee === E.max).id}/done`);
  assert.strictEqual((await as("zoe").get("/api/tasks")).body.tasks.length, 1, "Zoe's copy is still open");
  // a kid may only pick themselves; nothing is created if any name is refused
  assert.strictEqual((await as("max").post("/api/tasks", { title: "x", assignees: [E.max, E.zoe] })).status, 403);
  assert.strictEqual((await as("max").post("/api/tasks", { title: "x", assignees: [E.max] })).body.tasks.length, 1);
  assert.strictEqual((await as("alex").post("/api/tasks", { title: "x", assignees: [E.max, "stranger@example.com"] })).status, 400);
  assert.strictEqual(db.prepare("SELECT COUNT(*) n FROM tasks WHERE title='x' AND created_by=?").get(E.alex).n, 0);
});

test("tasks made together stay tied: an edit reaches the others still open, but not who it's for", async () => {
  const r = await as("alex").post("/api/tasks", { title: "Measure", assignees: [E.alex, E.sam, E.zoe], due_date: today, due_time: "06:30" });
  const [a, b, c] = r.body.tasks;
  assert.strictEqual((await as("alex").patch(`/api/tasks/${a.id}`, { due_time: "06:00", notes: "tape" })).status, 200);
  for (const t of [b, c]) {
    const g = (await as("alex").get(`/api/tasks/${t.id}`)).body;
    assert.strictEqual(g.due_time, "06:00"); assert.strictEqual(g.notes, "tape");
  }
  assert.strictEqual((await as("alex").get(`/api/tasks/${c.id}`)).body.assignee, E.zoe);
  await as("sam").post(`/api/tasks/${b.id}/done`);
  await as("alex").patch(`/api/tasks/${a.id}`, { due_time: "05:00" });
  assert.strictEqual((await as("alex").get(`/api/tasks/${b.id}`)).body.due_time, "06:00"); // done one untouched
  assert.strictEqual((await as("alex").get(`/api/tasks/${c.id}`)).body.due_time, "05:00");
});

test("morning digest (TD-3): one push per person at 08:00 for tasks open from before today, never twice, nothing for today's tasks", async () => {
  db.exec("DELETE FROM tasks; DELETE FROM pushes;"); sent.length = 0;
  await given({ due_date: "2026-11-02", due_time: "16:00" });
  await given({ due_date: "2026-11-03" });
  await given({ due_date: mid, due_time: "20:00" });                    // today: not in the digest
  const send = app.locals.send;
  const before = await Sch.tick({ now: clock(mid, "07:59"), send });
  assert.ok(!before.some((r) => r.digest), "not before 08:00");
  sent.length = 0;
  const r = await Sch.tick({ now: clock(mid, "08:00"), send });
  const d = r.filter((x) => x.digest);
  assert.ok(d.length >= 1 && d.every((x) => x.tasks === 2), JSON.stringify(r));
  assert.ok(sent.every((m) => /tasks still open/.test(m.title)));
  sent.length = 0;
  assert.deepStrictEqual((await Sch.tick({ now: clock(mid, "08:05"), send })).filter((x) => x.digest), [], "not twice the same day");
  const late = await Sch.tick({ now: clock(mid, "12:30"), send });
  assert.ok(!late.some((x) => x.digest));
});

// ---- TD-2: a kid asks for more time; a parent answers
test("TD-2: a kid asks for more time on a parent's task, a parent approves, and the date moves", async () => {
  const t = await given({ due_date: today, due_time: "17:00" });
  const id = t.id;
  const v = (await as("max").get(`/api/tasks/${id}`)).body;
  assert.strictEqual(v.can.ask_time, true); assert.strictEqual(v.can.edit, false);
  const bad = (b) => as("max").post(`/api/tasks/${id}/time-request`, b);
  assert.strictEqual((await bad({})).status, 400, "no date");
  assert.strictEqual((await bad({ due_date: yesterday })).status, 400, "past");
  assert.strictEqual((await bad({ due_date: today, due_time: "17:00" })).status, 400, "same moment");
  sent.length = 0;
  const r = await bad({ due_date: T.addDays(today, 2), note: "soccer practice" });
  assert.strictEqual(r.status, 201, r.text);
  assert.strictEqual(r.body.task.time_request.new_date, T.addDays(today, 2));
  assert.strictEqual((await bad({ due_date: T.addDays(today, 3) })).status, 409, "one pending request per task");
  await new Promise((r2) => setTimeout(r2, 20));
  assert.ok(sent.some((m) => m.to === E.alex && /asks for more time/.test(m.title)), "the giver is pushed");
  // the kid cannot edit the date, nor answer his own request
  assert.strictEqual((await as("max").patch(`/api/tasks/${id}`, { due_date: T.addDays(today, 2) })).status, 403);
  assert.strictEqual((await as("max").post(`/api/tasks/${id}/time-request/decide`, { approve: true })).status, 403);
  assert.strictEqual((await as("zoe").post(`/api/tasks/${id}/time-request/decide`, { approve: true })).status, 404, "another kid cannot even see it");
  // Today shows it to the adults only
  const todayAlex = (await as("alex").get("/api/today")).body.items.find((i) => /asks for more time/.test(i.title));
  assert.ok(todayAlex && /soccer practice/.test(todayAlex.detail));
  assert.ok(!(await as("max").get("/api/today")).body.items.some((i) => /asks for more time/.test(i.title)));
  sent.length = 0;
  const ok = await as("sam").post(`/api/tasks/${id}/time-request/decide`, { approve: true, note: "ok, Friday" });
  assert.strictEqual(ok.status, 200, ok.text);
  assert.strictEqual(ok.body.task.due_date, T.addDays(today, 2));
  assert.strictEqual(ok.body.task.due_time, "17:00", "the time stays unless one was asked for");
  assert.strictEqual(ok.body.task.time_request, null);
  assert.ok(ok.body.task.activity.some((a) => /gave more time/.test(a.text)), "in the history");
  await new Promise((r2) => setTimeout(r2, 20));
  assert.ok(sent.some((m) => m.to === E.max && /More time/.test(m.title)), "the kid is told");
  assert.strictEqual((await as("alex").post(`/api/tasks/${id}/time-request/decide`, { approve: true })).status, 409, "nothing left to answer");
});

test("TD-2: decline leaves the date, the kid can take a request back, and a kid's OWN task needs no request", async () => {
  const t = await given({ due_date: today });
  const q = await as("max").post(`/api/tasks/${t.id}/time-request`, { due_date: T.addDays(today, 1) });
  assert.strictEqual(q.status, 201);
  sent.length = 0;
  const no = await as("alex").post(`/api/tasks/${t.id}/time-request/decide`, { approve: false, note: "needs doing today" });
  assert.strictEqual(no.body.task.due_date, today);
  await new Promise((r2) => setTimeout(r2, 20));
  assert.ok(sent.some((m) => m.to === E.max && /No extra time/.test(m.title) && /needs doing today/.test(m.body)));
  // he may ask again after a no; and withdraw
  assert.strictEqual((await as("max").post(`/api/tasks/${t.id}/time-request`, { due_date: T.addDays(today, 2) })).status, 201);
  assert.strictEqual((await as("lily").del(`/api/tasks/${t.id}/time-request`)).status, 404);
  const back = await as("max").del(`/api/tasks/${t.id}/time-request`);
  assert.strictEqual(back.status, 200); assert.strictEqual(back.body.task.time_request, null);
  // his own task: he edits it directly, no request
  const own = (await as("max").post("/api/tasks", { title: "My own", due_date: today })).body;
  assert.strictEqual((await as("max").get(`/api/tasks/${own.id}`)).body.can.ask_time, false);
  assert.strictEqual((await as("max").post(`/api/tasks/${own.id}/time-request`, { due_date: T.addDays(today, 1) })).status, 403);
  // an adult asks nothing
  assert.strictEqual((await as("alex").post(`/api/tasks/${t.id}/time-request`, { due_date: T.addDays(today, 1) })).status, 403);
});

test("TD-4: a kid's own progress (week count, streak, ring) from completion history; nobody else's", async () => {
  const S = require("../src/store");
  const email = E.lily;
  db.prepare("DELETE FROM tasks WHERE assignee=?").run(email);
  const at = (daysAgo, hour = 15) => { const d = T.addDays(today, -daysAgo); return new Date(`${d}T${String(hour + 6).padStart(2, "0")}:00:00Z`).toISOString(); };   // mid-afternoon Chicago, any season
  const ins = (doneAt, due, extra = {}) => db.prepare("INSERT INTO tasks (series_id, title, assignee, created_by, due_date, done_at, done_by, skipped, deleted_at) VALUES (1,'x',?,?,?,?,?,?,?)")
    .run(email, E.alex, due, doneAt, doneAt ? email : null, extra.skipped || 0, extra.deleted || null);
  // finished on each of the last 3 days (today, yesterday, 2 days ago), and one 5 days ago (a gap before it)
  for (const n of [0, 1, 2, 5]) ins(at(n), T.addDays(today, -n));
  ins(at(0), T.addDays(today, -1), { skipped: 1 });        // skipped: not a finish
  ins(at(0), today, { deleted: "2026-01-01T00:00:00Z" });  // deleted: not a finish
  let p = S.progress(email);
  assert.strictEqual(p.week_done, 4, "4 real finishes in the last 7 days");
  assert.strictEqual(p.streak, 3, "today, yesterday and the day before");
  assert.strictEqual(p.today_done, 1);
  assert.strictEqual(p.all_done, true, "nothing open that is due, and something finished today: the day is done");
  // open task due today -> the ring has 1 of 2 and the day is not done
  db.prepare("INSERT INTO tasks (series_id, title, assignee, created_by, due_date) VALUES (2,'open one',?,?,?)").run(email, E.alex, today);
  p = S.progress(email);
  assert.deepStrictEqual([p.today_done, p.today_total, p.all_done], [1, 2, false]);
  // a future-dated open task does not count against today
  db.prepare("INSERT INTO tasks (series_id, title, assignee, created_by, due_date) VALUES (3,'later',?,?,?)").run(email, E.alex, T.addDays(today, 3));
  assert.strictEqual(S.progress(email).today_total, 2);
  // finishing the last open one flips all_done
  const open = db.prepare("SELECT id FROM tasks WHERE assignee=? AND title='open one'").get(email).id;
  assert.strictEqual((await as("lily").post(`/api/tasks/${open}/done`)).status, 200);
  p = S.progress(email);
  assert.deepStrictEqual([p.today_done, p.today_total, p.all_done], [2, 2, true]);
  // the API gives a kid their own progress, and nobody else any
  const mine = (await as("lily").get("/api/tasks?done=today")).body;
  assert.ok(mine.progress && mine.progress.all_done === true && typeof mine.progress.streak === "number");
  assert.strictEqual((await as("alex").get("/api/tasks?done=today")).body.progress, undefined, "adults get no kid progress block");
  assert.strictEqual((await as("max").get("/api/tasks?done=today")).body.progress.week_done, 0, "another kid's history is not mixed in");
});

test("TD-4: a streak survives a morning with nothing done yet, and a broken one is just zero", async () => {
  const S = require("../src/store");
  const email = E.max;
  db.prepare("DELETE FROM tasks WHERE assignee=?").run(email);
  const at = (daysAgo) => new Date(`${T.addDays(today, -daysAgo)}T21:00:00Z`).toISOString();
  for (const n of [1, 2]) db.prepare("INSERT INTO tasks (series_id, title, assignee, created_by, due_date, done_at, done_by) VALUES (1,'x',?,?,?,?,?)").run(email, E.alex, T.addDays(today, -n), at(n), email);
  assert.strictEqual(S.progress(email).streak, 2, "nothing yet today, but yesterday and the day before still count");
  db.prepare("DELETE FROM tasks WHERE assignee=?").run(email);
  db.prepare("INSERT INTO tasks (series_id, title, assignee, created_by, due_date, done_at, done_by) VALUES (1,'x',?,?,?,?,?)").run(email, E.alex, T.addDays(today, -3), at(3), email);
  assert.strictEqual(S.progress(email).streak, 0, "a gap of 2 empty days ends it");
});

test("TD2-2: a task a kid made for themselves does not count toward the week, streak or ring", async () => {
  const S = require("../src/store");
  const email = E.max;
  db.prepare("DELETE FROM tasks WHERE assignee=?").run(email);
  const now = new Date().toISOString();
  const ins = (by) => db.prepare("INSERT INTO tasks (series_id, title, assignee, created_by, due_date, done_at, done_by) VALUES (9,'t',?,?,?,?,?)").run(email, by, today, now, email);
  ins(email);
  let p = S.progress(email);
  assert.deepStrictEqual([p.week_done, p.streak, p.today_done], [0, 0, 0], "self-made finish counts for nothing");
  ins(E.alex);
  p = S.progress(email);
  assert.deepStrictEqual([p.week_done, p.streak, p.today_done], [1, 1, 1], "a parent's task counts");
  db.prepare("DELETE FROM tasks WHERE assignee=?").run(email);
});

test("TD2-1: a kid's note on a parent's task pushes the giver once per 10 minutes; nobody else", async () => {
  const t = await given();
  sent.length = 0;
  assert.strictEqual((await as("max").post(`/api/tasks/${t.id}/note`, { text: "I'm stuck, need the ladder" })).status, 200);
  await new Promise((r) => setTimeout(r, 30));
  assert.strictEqual(sent.length, 1);
  assert.strictEqual(sent[0].to, E.alex); assert.match(sent[0].title, /Max wrote on: Take out the trash/); assert.match(sent[0].body, /ladder/);
  await as("max").post(`/api/tasks/${t.id}/note`, { text: "never mind" });
  await new Promise((r) => setTimeout(r, 30));
  assert.strictEqual(sent.length, 1, "second note in the same window stays quiet");
  sent.length = 0;
  await as("alex").post(`/api/tasks/${t.id}/note`, { text: "ok, ladder is in the garage" });
  await new Promise((r) => setTimeout(r, 30));
  assert.strictEqual(sent.length, 0, "the giver's own note pushes nobody");
});
