// To-do front end. Plain JS, relative URLs only ("api/tasks", never "/api/tasks"): the hub serves this app under /todo/.
// The SERVER decides who may do what (every task arrives with a `can` block); this page only hides what the server would refuse.
// Loading and error states come from familyUI (C:\Apps\shared\ui.js). Fast-add parsing is parse.js, the same file the tests run.
const listEl = document.getElementById("list");
const esc = (s) => familyUI.esc(s);
const $ = (id) => document.getElementById(id);
const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const DAYS_LONG = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

let me = null, people = [], view = "mine", data = null, filter = null;

async function api(path, opts = {}) {
  const r = await fetch(path, { credentials: "same-origin", headers: { "Content-Type": "application/json" }, ...opts, body: opts.body === undefined ? undefined : JSON.stringify(opts.body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) { const e = new Error(j.error || `HTTP ${r.status}`); e.status = r.status; throw e; }
  return j;
}

// ---- time in the household's zone (the same one the server uses)
function nowParts() {
  const f = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Chicago", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  const o = Object.fromEntries(f.formatToParts(new Date()).map((p) => [p.type, p.value]));
  return { date: `${o.year}-${o.month}-${o.day}`, time: `${o.hour}:${o.minute}` };
}
const utc = (iso) => Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10));
const diffDays = (a, b) => Math.round((utc(b) - utc(a)) / 86400000);
const fmtTime = (t) => todoParse.fmtTime(t);
function dayLabel(date, today) {
  const d = diffDays(today, date);
  if (d === 0) return "Today";
  if (d === 1) return "Tomorrow";
  if (d === -1) return "Yesterday";
  if (d < 0) return `${-d} days ago`;
  const w = new Date(utc(date));
  if (d < 7) return DAYS_LONG[w.getUTCDay()];
  return `${DAYS[w.getUTCDay()]} ${MONTHS[w.getUTCMonth()]} ${w.getUTCDate()}`;
}

// ---- one row
function meta(t, today, now, showWho) {
  const bits = [];
  if (t.due_date) {
    const late = !t.done_at && (t.due_date < today || (t.due_date === today && t.due_time && t.due_time < now));
    const lbl = dayLabel(t.due_date, today) + (t.due_time ? ` ${fmtTime(t.due_time)}` : "");
    bits.push(`<span class="${late ? "late" : t.due_date === today ? "soon" : ""}">${esc(lbl)}</span>`);
  }
  if (showWho) bits.push(`for ${esc(t.assignee_name)}`);
  else if (t.created_by !== me.email) bits.push(`from ${esc(t.created_by_name)}`);
  if (t.repeat_text) bits.push(`↻ ${esc(t.repeat_text.toLowerCase())}`);
  if (t.checklist_total) bits.push(`${t.checklist_done}/${t.checklist_total}`);
  if (t.last_note && me.adult && t.assignee !== me.email) bits.push(`💬 ${esc(t.last_note.who)}: ${esc(t.last_note.text.slice(0, 60))}`);
  return bits.join(" · ");
}
function row(t, today, now, { showWho = false } = {}) {
  const late = !t.done_at && t.due_date && t.due_date < today;
  const done = !!t.done_at;
  return `<li class="trow${done ? " done" : ""}" data-id="${t.id}">
    <button type="button" class="tchk${done ? " on" : ""}${t.important ? " imp" : ""}${late ? " late" : ""}" data-check="${t.id}" ${done ? (t.can.reopen ? "" : "disabled") : (t.can.complete ? "" : "disabled")}
      aria-label="${done ? "Mark not done" : "Mark done"}: ${esc(t.title)}"><i></i></button>
    ${t.icon ? `<span class="ticon" aria-hidden="true">${esc(t.icon)}</span>` : ""}
    <button type="button" class="tbody" data-open="${t.id}"><span class="tt1">${esc(t.title)}</span><span class="tt2">${meta(t, today, now, showWho)}</span></button>
    ${t.important ? '<span class="tstar" aria-label="Important">★</span>' : ""}
    ${me.kid && CAN_SPEAK && !done ? `<button type="button" class="tsay" data-say="${t.id}" aria-label="Read it out: ${esc(t.title)}">🔊</button>` : ""}
  </li>`;
}
const section = (title, rows, cls = "") => rows ? `<section class="todo-sec ${cls}"><h2>${esc(title)} <span class="n">${(rows.match(/<li /g) || []).length}</span></h2><ul class="todo-list">${rows}</ul></section>` : "";

// ---- screens
// TD-4's ring + streak strip now live in the v3 headline card (heroHtml).
// TD2-4: read a task out loud for a kid who reads little (the browser's own voice, nothing leaves the phone)
const CAN_SPEAK = "speechSynthesis" in window && typeof SpeechSynthesisUtterance === "function";
function say(t) {
  if (!CAN_SPEAK || !t) return;
  const today = (data && data.today) || nowParts().date;
  const when = t.due_date ? (t.due_date < today ? ", it was due " + dayLabel(t.due_date, today) : t.due_date === today ? (t.due_time ? ", by " + fmtTime(t.due_time) : ", today") : ", " + dayLabel(t.due_date, today)) : "";
  const steps = t.checklist_total ? `. ${t.checklist_total - t.checklist_done} step${t.checklist_total - t.checklist_done === 1 ? "" : "s"} left` : "";
  speechSynthesis.cancel();
  const u = new SpeechSynthesisUtterance(t.title + when + steps); u.rate = 0.9; speechSynthesis.speak(u);
}

// TD2-6: the family goal. A kid sees the family total and their own count; a parent sees every kid and can change it.
function goalHtml(g, adult) {
  if (!g) return adult ? `<section class="todo-goal"><div><b>Family goal</b><span>None set. Something like "5 tasks each this week = movie night".</span></div><button type="button" class="btn small" data-goal>Set one</button></section>` : "";
  const bar = (n, of) => `<span class="gbar" role="img" aria-label="${n} of ${of}"><i style="width:${of ? Math.round((100 * n) / of) : 0}%"></i></span>`;
  const head = `<b>${g.reached ? "🎉 " : ""}${esc(g.reward)}</b><span>${g.per_kid} each by Sunday${g.reached ? " · everyone made it!" : ""}</span>`;
  if (adult) return `<section class="todo-goal"><div style="flex:1;min-width:0">${head}
      ${g.kids.map((k) => `<div class="grow-row"><span>${esc(k.name)}</span>${bar(k.done, g.per_kid)}<span class="n">${k.done}/${g.per_kid}</span></div>`).join("")}</div>
    <button type="button" class="btn small" data-goal>Change</button></section>`;
  return `<section class="todo-goal"><div style="flex:1;min-width:0">${head}
    ${g.mine ? `<div class="grow-row"><span>You</span>${bar(g.mine.done, g.per_kid)}<span class="n">${g.mine.done}/${g.per_kid}</span></div>` : ""}
    <div class="grow-row"><span>Family</span>${bar(g.total, g.target)}<span class="n">${g.total}/${g.target}</span></div></div></section>`;
}

let lastAllDone = null;   // confetti only when finishing the last task flips this from false to true

// Visual polish v3 (playful): the headline card is the task that needs you most (todoV3.next; else the next one coming up), with its own
// check-off and a ring of today's tasks done. It is left out of the lists below, so nothing shows twice.
function heroHtml(d, nx, up) {
  const { today, now } = d;
  const t = nx || up, ring = todoV3.todayRing(d.tasks, today), p = d.progress;
  const left = d.tasks.filter((x) => !x.done_at && x.due_date && x.due_date <= today).length;
  const bits = [left && `<span class="v3-num">${left}</span> left today`, p && p.streak >= 2 && `🔥 ${p.streak}-day streak`, p && p.week_done && `${p.week_done} done this week`].filter(Boolean).join(" · ");
  const kicker = nx ? (nx.due_date < today ? "Overdue" : "Due today") : up ? "Nothing due today · next up" : "All clear";
  return `<section class="v3-hero todo-hero"><div><div class="v3-k">${kicker}</div>
      <h2>${t ? `<button type="button" class="hero-open" data-open="${t.id}">${t.icon ? `<span aria-hidden="true">${esc(t.icon)}</span> ` : ""}${esc(t.title)}</button>` : ring.total && ring.done === ring.total ? "All done for today! 🎉" : "Nothing to do"}</h2>
      ${t || bits ? `<p>${t ? `<b>${meta(t, today, now)}</b>` : ""}${t && bits ? " · " : ""}${bits}</p>` : ""}
      ${nx ? `<div class="hero-btns">${t.can && t.can.complete ? `<button type="button" class="btn primary small" data-check="${t.id}">Done</button>` : ""}<button type="button" class="btn small" data-open="${t.id}">Open</button>${me.kid && CAN_SPEAK ? `<button type="button" class="btn small" data-say="${t.id}" aria-label="Read it out">🔊</button>` : ""}</div>` : ""}</div>
    ${ring.total ? `<div class="v3-side">${familyUI.ring(ring.pct, `${ring.done} of ${ring.total} done today`)}<span>${ring.done} of ${ring.total} done today</span></div>` : ""}</section>`;
}

function renderMine(d) {
  const { today, now } = d;
  const nx = todoV3.next(d.tasks, today), up = nx ? null : todoV3.soonest(d.tasks, today), top = nx || up;
  const open = d.tasks.filter((t) => !t.done_at && t !== top), done = d.tasks.filter((t) => t.done_at);
  const g = (f) => open.filter(f).map((t) => row(t, today, now)).join("");
  const left = section("Overdue", g((t) => t.due_date && t.due_date < today), "bad") + section("Today", g((t) => t.due_date === today));
  const right = section("Upcoming", g((t) => t.due_date && t.due_date > today)) + section("No date", g((t) => !t.due_date))
    + (done.length ? `<details class="v3-more"><summary>Done today · ${done.length}</summary><ul class="todo-list">${done.map((t) => row(t, today, now)).join("")}</ul></details>` : "")
    + goalHtml(d.goal, false);
  listEl.innerHTML = heroHtml(d, nx, up) + (left && right ? `<div class="v3-cols"><div>${left}</div><div>${right}</div></div>` : left + right);
  if (d.progress) {
    if (lastAllDone === false && d.progress.all_done && window.todoFx) todoFx.confetti();
    lastAllDone = d.progress.all_done;
  }
}
function renderFamily(d) {
  const { today, now } = d;
  const by = new Map();
  for (const t of d.tasks) { if (!by.has(t.assignee)) by.set(t.assignee, []); by.get(t.assignee).push(t); }
  const order = people.map((p) => p.email).filter((e) => by.has(e) || people.find((p) => p.email === e).kid);
  order.sort((a, b) => (by.get(b) || []).filter((t) => t.due_date < today).length - (by.get(a) || []).filter((t) => t.due_date < today).length);
  const chips = `<div class="chips" style="margin:0 0 14px"><button type="button" class="chip${filter ? "" : " on"}" data-filter="">Everyone</button>` +
    people.map((p) => `<button type="button" class="chip${filter === p.email ? " on" : ""}" data-filter="${esc(p.email)}">${esc(p.name)}</button>`).join("") + "</div>";
  const secs = order.filter((e) => !filter || e === filter).map((e) => {
    const ts = by.get(e) || [], p = people.find((x) => x.email === e);
    const over = ts.filter((t) => t.due_date && t.due_date < today).length;
    const body = ts.length ? ts.map((t) => row(t, today, now)).join("") : `<li class="trow"><span class="tbody tt2" style="cursor:default">All done. Nothing open.</span></li>`;
    return `<section class="todo-sec${over ? " bad" : ""}"><h2 class="todo-person"><span>${esc(p.name)}</span><span class="n">${over ? `${over} overdue · ` : ""}${ts.length} open <button type="button" class="tgear" data-settings="${esc(e)}" aria-label="${esc(p.name)}'s settings">⚙</button></span></h2><ul class="todo-list">${body}</ul></section>`;
  }).join("");
  // v3 headline: who has something overdue (needs-you-first), else how many are open.
  const late = order.map((e) => [people.find((x) => x.email === e), (by.get(e) || []).filter((t) => t.due_date && t.due_date < today).length]).filter(([, n]) => n);
  const openN = d.tasks.filter((t) => !t.done_at).length;
  const hero = `<section class="v3-hero todo-hero"><div><div class="v3-k">Family</div><h2>${late.length ? late.map(([p, n]) => `${esc(p.name)}: ${n} overdue`).join(" · ") : "Nobody is behind"}</h2>
    <p><span class="v3-num">${openN}</span> open across the family</p></div></section>`;
  listEl.innerHTML = hero + goalHtml(d.goal, true) + chips + secs;
}

async function load() {
  lastAllDone = null;   // a fresh load (first open, tab switch) never celebrates
  const url = view === "family" ? "api/tasks?view=family" : "api/tasks?done=today";
  return familyUI.load(listEl, () => api(url), (d) => { data = d; (view === "family" ? renderFamily : renderMine)(d); }, { title: "Couldn't load your tasks" });
}
async function reload() { try { data = await api(view === "family" ? "api/tasks?view=family" : "api/tasks?done=today"); (view === "family" ? renderFamily : renderMine)(data); } catch (e) { familyUI.toast(`Couldn't refresh: ${e.message}`, { tone: "bad" }); } }

// ---- check off / undo
async function toggle(id, btn) {
  const t = data.tasks.find((x) => x.id === id);
  if (!t) return;
  const li = btn.closest(".trow");
  if (t.done_at) { // reopen
    try { await api(`api/tasks/${id}/reopen`, { method: "POST", body: {} }); todoFx.play("undo"); reload(); } catch (e) { familyUI.toast(e.message, { tone: "bad" }); }
    return;
  }
  btn.classList.add("on"); todoFx.play("done");
  try {
    await api(`api/tasks/${id}/done`, { method: "POST", body: {} });
  } catch (e) { btn.classList.remove("on"); familyUI.toast(e.message, { tone: "bad" }); return; }
  if (li) setTimeout(() => li.classList.add("gone"), 380);   // the headline card's Done button has no row
  familyUI.toast("Done", { undo: async () => { try { await api(`api/tasks/${id}/reopen`, { method: "POST", body: {} }); todoFx.play("undo"); } catch (e) { familyUI.toast(e.message, { tone: "bad" }); } reload(); }, ms: 6000 });
  setTimeout(reload, 700);
  if (familyUI.cheers) familyUI.cheers({ delayMs: 1500 });   // kids loop: a kid's "well done" (the hub sends nobody else one)
}

listEl.addEventListener("click", (e) => {
  const chk = e.target.closest("[data-check]");
  if (chk && !chk.disabled) return toggle(Number(chk.dataset.check), chk);
  const op = e.target.closest("[data-open]");
  if (op) return openTask(Number(op.dataset.open));
  const f = e.target.closest("[data-filter]");
  if (f) { filter = f.dataset.filter || null; renderFamily(data); }
  const sy = e.target.closest("[data-say]");
  if (sy) return say(data.tasks.find((t) => t.id === Number(sy.dataset.say)));
  if (e.target.closest("[data-goal]")) return openGoal();
  const st = e.target.closest("[data-settings]");
  if (st) return openSettings(st.dataset.settings);
});

// ---- small sheets: the family goal and a person's settings (TD2-5 / TD2-6). Parents only in the page; the server checks too.
let miniSheet = null;
function mini(html) {
  if (!miniSheet) { miniSheet = document.createElement("dialog"); miniSheet.className = "sheet"; document.body.appendChild(miniSheet); }
  miniSheet.innerHTML = `<form class="sheet-inner todo-task" method="dialog" autocomplete="off">${html}</form>`;
  miniSheet.querySelector("[data-x]").onclick = () => familyUI.sheet.close(miniSheet);
  familyUI.sheet.open(miniSheet);
  return miniSheet.querySelector("form");
}
function openGoal() {
  const g = data && data.goal;
  const f = mini(`<div class="sheet-head"><h2>Family goal</h2><button type="button" class="todo-x" data-x aria-label="Close">×</button></div>
    <p class="muted">Every kid finishes this many tasks a parent gave them, Monday to Sunday, and the family earns the reward. Only counts are shown: a kid sees their own and the family total.</p>
    <div class="t2"><div class="tfield"><label for="gN">Tasks each</label><input type="number" id="gN" min="1" max="50" inputmode="numeric" value="${g ? g.per_kid : 5}"></div>
    <div class="tfield"><label for="gR">Reward</label><input type="text" id="gR" maxlength="80" value="${esc(g ? g.reward : "Movie night")}"></div></div>
    <div class="tbar">${g ? '<button type="button" class="btn" id="gOff">Turn off</button>' : ""}<button type="submit" class="btn primary">Save</button></div>`);
  const put = async (body) => { try { await api("api/goal", { method: "PUT", body }); familyUI.sheet.close(miniSheet); familyUI.toast(body.per_kid ? "Goal saved" : "Goal turned off"); reload(); } catch (err) { familyUI.toast(err.message, { tone: "bad" }); } };
  f.onsubmit = (e) => { e.preventDefault(); put({ per_kid: Number($("gN").value), reward: $("gR").value }); };
  if ($("gOff")) $("gOff").onclick = () => put({ per_kid: null });
}
async function openSettings(email) {
  let s;
  try { s = (await api("api/settings")).people.find((p) => p.email === email); } catch (err) { return familyUI.toast(err.message, { tone: "bad" }); }
  if (!s) return;
  const f = mini(`<div class="sheet-head"><h2>${esc(s.name)}</h2><button type="button" class="todo-x" data-x aria-label="Close">×</button></div>
    <div class="tfield"><label for="sDue">Due time for a task with only a date</label><input type="time" id="sDue" value="${esc(s.due_time)}">
      <p class="muted" style="font-size:12.5px;margin:4px 0 0">The "Due now" push comes then. Usually 6 pm; earlier suits a kid who should be done before dinner.</p></div>
    <div class="tfield"><label class="tcheckline"><input type="checkbox" id="sList" ${s.list_push ? "checked" : ""}> A quiet morning push with the day's tasks</label>
      <input type="time" id="sListAt" value="${esc(s.list_time)}" aria-label="Morning push time">
      <p class="muted" style="font-size:12.5px;margin:4px 0 0">Only on days with something due. It never buzzes during quiet hours.</p></div>
    <div class="tbar"><button type="submit" class="btn primary">Save</button></div>`);
  f.onsubmit = async (e) => {
    e.preventDefault();
    try { await api(`api/settings/${encodeURIComponent(email)}`, { method: "PUT", body: { due_time: $("sDue").value || null, list_push: $("sList").checked, list_time: $("sListAt").value || "07:00" } }); familyUI.sheet.close(miniSheet); familyUI.toast("Saved"); }
    catch (err) { familyUI.toast(err.message, { tone: "bad" }); }
  };
}

// ---- tabs
function setView(v) {
  view = v;
  document.querySelectorAll(".tt").forEach((b) => b.classList.toggle("on", b.dataset.view === v));
  load();
}
document.getElementById("tabs").addEventListener("click", (e) => { const b = e.target.closest(".tt"); if (b) setView(b.dataset.view); });

// ---- add (fast add)
const addSheet = $("addSheet"), addText = $("addText"), addChips = $("addChips");
let ov = {}; // what the person fixed by tapping a chip, over what the parser understood
function ctxNow() { const n = nowParts(); return { today: n.date, nowTime: n.time, people, viewer: { email: me.email, adult: me.adult } }; }
function understand() {
  const c = ctxNow();
  const p = todoParse.parse(addText.value, c);
  const eff = { ...p };
  if ("date" in ov) eff.due_date = ov.date;
  if ("time" in ov) eff.due_time = ov.time;
  if ("repeat" in ov) eff.repeat = ov.repeat;
  if ("important" in ov) eff.important = ov.important;
  if (eff.due_time && !eff.due_date) eff.due_date = c.today;
  eff.whoList = ov.who || [eff.assignee || me.email]; // adults may pick several: one task per person
  return { p, eff, c };
}
function renderChips() {
  const { p, eff, c } = understand();
  const out = [];
  for (const ch of p.chips.filter((x) => x.kind === "error")) out.push(`<span class="chip bad">${esc(ch.label)}</span>`);
  if (me.adult) $("addWho").innerHTML = `<span class="tlabel" style="margin:0 4px 0 0">For</span>` + people.map((x) => `<button type="button" class="chip${eff.whoList.includes(x.email) ? " on" : ""}" data-who="${esc(x.email)}" aria-pressed="${eff.whoList.includes(x.email)}">${esc(x.name)}</button>`).join("");
  if (eff.due_date) out.push(`<button type="button" class="chip on" data-chip="date" title="Tap to clear">${esc(todoParse.fmtDate(eff.due_date, c.today))} ×</button>`);
  if (eff.due_time) out.push(`<button type="button" class="chip on" data-chip="time" title="Tap to clear">${esc(fmtTime(eff.due_time))} ×</button>`);
  // the real, visible fields (a hidden picker opened from script is unreliable on Android); never overwrite one being edited
  if (document.activeElement !== $("pickDate")) $("pickDate").value = eff.due_date || "";
  if (document.activeElement !== $("pickTime")) $("pickTime").value = eff.due_time || "";
  if (eff.repeat) out.push(`<button type="button" class="chip on" data-chip="repeat" title="Tap to remove">↻ ${esc(todoParse.describeRepeat(eff.repeat))} ×</button>`);
  out.push(`<button type="button" class="chip${eff.important ? " on" : " ghost"}" data-chip="important">${eff.important ? "★ Important" : "☆ Important"}</button>`);
  addChips.innerHTML = out.join("");
  $("addGo").disabled = !p.title;
}
addText.addEventListener("input", renderChips);
$("addWho").addEventListener("click", (e) => {
  const b = e.target.closest("[data-who]");
  if (!b) return;
  const cur = understand().eff.whoList.slice(), em = b.dataset.who;
  const next = cur.includes(em) ? cur.filter((x) => x !== em) : [...cur, em];
  if (!next.length) { familyUI.toast("Pick at least one person."); return; }
  ov.who = next; renderChips();
});
addChips.addEventListener("click", (e) => {
  const b = e.target.closest("[data-chip]");
  if (!b) return;
  const { eff, c } = understand();
  switch (b.dataset.chip) {
    case "date": ov.date = null; renderChips(); break;
    case "time": ov.time = null; renderChips(); break;
    case "repeat": ov.repeat = null; renderChips(); break;
    case "important": ov.important = !eff.important; renderChips(); break;
  }
});
for (const ev of ["input", "change"]) {
  $("pickDate").addEventListener(ev, (e) => { ov.date = e.target.value || null; renderChips(); });
  $("pickTime").addEventListener(ev, (e) => { ov.time = e.target.value || null; renderChips(); });
}

function openAdd(prefill = "") {
  ov = {}; addText.value = prefill; renderChips();
  familyUI.sheet.open(addSheet);
  setTimeout(() => addText.focus(), 60);
}
$("fab").addEventListener("click", () => openAdd());
document.querySelectorAll("[data-close]").forEach((b) => b.addEventListener("click", () => familyUI.sheet.close(b.closest("dialog"))));
$("addForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const { p, eff } = understand();
  if (!p.title) { familyUI.toast("Give the task a name first.", { tone: "bad" }); return; }
  if (p.chips.some((c) => c.bad) && !eff.assignee) { /* the kid's error chip is shown; the task stays theirs */ }
  $("addGo").disabled = true;
  try {
    const r = await api("api/tasks", { method: "POST", body: { title: p.title, due_date: eff.due_date, due_time: eff.due_time, repeat: eff.repeat, assignees: eff.whoList, important: eff.important } });
    const names = r.tasks.map((t) => t.assignee_name);
    familyUI.sheet.close(addSheet); todoFx.play("add");
    const other = r.tasks.some((t) => t.assignee !== me.email);
    familyUI.toast(other ? `Added for ${names.join(", ")}` : "Added");
    if (view === "mine" || other) reload();
  } catch (err) { familyUI.toast(err.message, { tone: "bad" }); renderChips(); }
});

// ---- the task sheet
const taskSheet = $("taskSheet"), taskBody = $("taskBody");
let cur = null;

function repeatControl(t, can) {
  const r = t.repeat;
  if (!can) return `<div class="tread">${esc(t.repeat_text || "Doesn't repeat")}</div>`;
  const opt = (v, l) => `<option value="${v}"${(r ? r.type : "") === v ? " selected" : ""}>${l}</option>`;
  return `<select id="fRepeat" aria-label="Repeat">${opt("", "Doesn't repeat")}${opt("daily", "Every day")}${opt("weekdays", "Every weekday")}${opt("weekly", "Every week")}${opt("monthly", "Every month (same date)")}${opt("monthly_last", "Every month on the last…")}${opt("yearly", "Every year")}${opt("after", "A few days after I finish it")}</select>
    <div id="rptMore" style="margin-top:8px"></div>`;
}
function renderRepeatMore(t) {
  const sel = $("fRepeat"); if (!sel) return;
  const type = sel.value, r = t.repeat && t.repeat.type === type ? t.repeat : {};
  const n = r.n || 1;
  let h = "";
  if (["daily", "weekly", "monthly", "monthly_last", "after"].includes(type)) {
    const unit = { daily: "day(s)", weekly: "week(s)", monthly: "month(s)", monthly_last: "month(s)", after: "day(s) after" }[type];
    h += `<div class="tcheck" style="gap:8px"><span>Every</span><input type="number" id="fN" min="1" max="52" value="${n}" style="width:80px;min-height:44px;font-size:16px"><span>${unit}</span></div>`;
  }
  if (type === "weekly") {
    const days = r.days && r.days.length ? r.days : [new Date(utc($("fDate").value || nowParts().date)).getUTCDay()];
    h += `<div class="tdays" id="fDays">${DAYS.map((d, i) => `<button type="button" data-day="${i}" class="${days.includes(i) ? "on" : ""}" aria-pressed="${days.includes(i)}">${d[0]}</button>`).join("")}</div>`;
  }
  if (type === "monthly_last") {
    const wd = r.weekday ?? new Date(utc($("fDate").value || nowParts().date)).getUTCDay();
    h += `<select id="fWd" style="margin-top:8px" aria-label="Which day">${DAYS_LONG.map((d, i) => `<option value="${i}"${i === wd ? " selected" : ""}>${d}</option>`).join("")}</select>`;
  }
  $("rptMore").innerHTML = h;
}
function readRepeat() {
  const type = $("fRepeat").value;
  if (!type) return null;
  const n = Math.max(1, Math.min(52, Number(($("fN") || {}).value) || 1));
  const date = $("fDate").value || nowParts().date;
  switch (type) {
    case "daily": return { type, n };
    case "weekdays": return { type };
    case "weekly": return { type, n, days: [...document.querySelectorAll("#fDays button.on")].map((b) => Number(b.dataset.day)) };
    case "monthly": return { type, n, day: Number(date.slice(8, 10)) };
    case "monthly_last": return { type, n, weekday: Number($("fWd").value) };
    case "yearly": return { type, month: Number(date.slice(5, 7)), day: Number(date.slice(8, 10)) };
    case "after": return { type, n };
  }
  return null;
}

function checkRow(c, editable) {
  return `<div class="tcheck" data-item="${c.id || ""}"><input type="checkbox" ${c.done ? "checked" : ""} aria-label="Done: ${esc(c.text)}">
    ${editable ? `<input type="text" value="${esc(c.text)}" maxlength="140" aria-label="Checklist item">
    <button type="button" class="trm" data-rm aria-label="Remove item">×</button>` : `<span class="tx${c.done ? " done" : ""}">${esc(c.text)}</span>`}</div>`;
}
// TD-2: a kid asks for more time; an adult answers. The kid never edits the date.
function timeRequestBlock(t) {
  const r = t.time_request;
  const when = r ? `${dayLabel(r.new_date, nowParts().date)}${r.new_time ? " " + fmtTime(r.new_time) : ""}` : "";
  if (r) {
    return `<div class="tfield treq"><span class="tlabel">More time</span>
      <div class="tread">${esc(r.by_name)} asked for ${esc(when)}${r.note ? ": " + esc(r.note) : ""}</div>
      ${t.can.decide_time ? `<div class="tnote"><input type="text" id="fReqNote" maxlength="300" placeholder="Add a reply (optional)" aria-label="Reply"></div>
        <div style="display:flex;gap:8px"><button type="button" class="btn primary" id="fReqYes" style="flex:1;min-height:48px">Give the time</button><button type="button" class="btn" id="fReqNo" style="flex:1;min-height:48px">Say no</button></div>` : ""}
      ${t.can.withdraw_time ? `<button type="button" class="btn" id="fReqBack" style="min-height:48px">Take my request back</button>` : (!t.can.decide_time ? '<div class="tread">Waiting for a parent to answer.</div>' : "")}
    </div>`;
  }
  if (!t.can.ask_time) return "";
  const min = t.due_date && t.due_date > nowParts().date ? t.due_date : nowParts().date;
  return `<div class="tfield treq"><button type="button" class="btn" id="fAskTime" style="min-height:48px">Ask for more time</button>
    <div id="fAskForm" hidden><div class="t2"><div class="tfield"><label for="fAskDate">New date</label><input type="date" id="fAskDate" min="${esc(min)}" value="${esc(min)}"></div>
      <div class="tfield"><label for="fAskTimeIn">Time (optional)</label><input type="time" id="fAskTimeIn" value="${esc(t.due_time || "")}"></div></div>
      <div class="tnote"><input type="text" id="fAskNote" maxlength="300" placeholder="Why? (short)" aria-label="Why"><button type="button" class="btn primary" id="fAskSend">Send</button></div></div></div>`;
}
function logHtml(t) {
  return t.activity.map((a) => `<li class="${a.kind === "note" ? "note" : ""}">${a.kind === "note" ? `<b>${esc(a.who_name || "")}:</b> ${esc(a.text)}` : esc(a.text)}<span class="when">${esc(whenLabel(a.at))}</span></li>`).join("");
}
function whenLabel(iso) {
  const d = new Date(iso), n = new Date();
  const same = d.toDateString() === n.toDateString();
  return same ? d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }) : d.toLocaleDateString([], { month: "short", day: "numeric" });
}

// Snooze (TD-6): moves the due moment with the same edit the Date / Time boxes make, so the due push is re-armed by the server.
const isoPlus = (iso, n) => new Date(Date.parse(iso + "T12:00:00Z") + n * 86400000).toISOString().slice(0, 10);
function snoozeTarget(kind, t, now) {
  if (kind === "later") {
    const [h, m] = now.time.split(":").map(Number);
    const mins = Math.ceil((h * 60 + m + 120) / 15) * 15;                // two hours on, to the next quarter hour
    if (mins >= 22 * 60) return { due_date: isoPlus(now.date, 1), due_time: "09:00" };
    return { due_date: now.date, due_time: String(Math.floor(mins / 60)).padStart(2, "0") + ":" + String(mins % 60).padStart(2, "0") };
  }
  const from = t.due_date && t.due_date > now.date ? t.due_date : now.date;
  return { due_date: isoPlus(from, kind === "week" ? 7 : 1), due_time: t.due_time || null };
}
const snoozeRow = () => `<div class="tfield"><span class="tlabel">Snooze</span><div class="tpeople"><button type="button" data-snooze="later">Later today</button><button type="button" data-snooze="tomorrow">Tomorrow</button><button type="button" data-snooze="week">Next week</button></div></div>`;

function renderTask(t) {
  cur = t;
  const ed = t.can.edit;
  const now = nowParts();
  const people_ = me.adult ? people : people.filter((p) => p.email === t.assignee);
  const lock = !ed ? `<div class="tlock">${esc(t.created_by_name)} gave you this task, so you can tick it off and add a note. Only they can change it.</div>` : "";
  taskBody.innerHTML = `
    <div class="sheet-head"><h2 id="taskHead">${t.done_at ? "Done" : t.created_by === t.assignee ? "Your task" : `For ${esc(t.assignee_name)} · from ${esc(t.created_by_name)}`}</h2><button type="button" class="todo-x" data-close aria-label="Close">×</button></div>
    ${lock}
    <div class="tfield">${ed ? `<input type="text" id="fTitle" class="ttitle" maxlength="140" value="${esc(t.title)}" aria-label="Title">` : `<div class="tread big">${esc(t.title)}</div>`}</div>
    <div class="tfield"><span class="tlabel">Checklist</span><div id="fItems">${t.checklist.map((c) => checkRow(c, ed)).join("")}</div>
      ${ed ? `<div class="tnote"><input type="text" id="fNewItem" maxlength="140" placeholder="Add a step" enterkeyhint="done" aria-label="New checklist item"><button type="button" class="btn" id="fAddItem">Add</button></div>
      <div class="tlists"><button type="button" class="btn small" id="fUseList">Use a saved list</button> <button type="button" class="btn small" id="fSaveList">Save these steps as a list</button></div>
      <div id="fLists" hidden></div>` : ""}</div>
    ${ed ? `<div class="tfield"><span class="tlabel">Picture</span><div class="ticons" id="fIcon">${[""].concat(todoParse.ICON_CHOICES).map((i) => `<button type="button" data-icon="${i}" class="${(t.icon || "") === i ? "on" : ""}" aria-label="${i ? "Picture " + i : "No picture"}">${i || "—"}</button>`).join("")}</div></div>` : ""}
    ${ed ? `    <div class="t2">
      <div class="tfield"><label for="fDate">Date</label>${ed ? `<input type="date" id="fDate" value="${esc(t.due_date || "")}">` : `<div class="tread">${t.due_date ? esc(dayLabel(t.due_date, now.date)) : "No date"}</div>`}</div>
      <div class="tfield"><label for="fTime">Time</label>${ed ? `<input type="time" id="fTime" value="${esc(t.due_time || "")}">` : `<div class="tread">${t.due_time ? esc(fmtTime(t.due_time)) : "—"}</div>`}</div>
    </div>
    <div class="tfield"><label for="fRemind">Remind me at</label>${ed ? `<input type="time" id="fRemind" value="${esc(t.remind_at || "")}">` : `<div class="tread">${t.remind_at ? esc(fmtTime(t.remind_at)) : "—"}</div>`}</div>
    <div class="tfield"><label for="fRepeat">Repeat</label>${repeatControl(t, ed)}</div>
    ${me.adult ? `<div class="tfield"><span class="tlabel">For</span><div class="tpeople" id="fWho">${people_.map((p) => `<button type="button" data-who="${esc(p.email)}" class="${p.email === t.assignee ? "on" : ""}">${esc(p.name)}</button>`).join("")}</div></div>` : ""}
    ${ed ? `<div class="tfield"><span class="tlabel">Flag</span><div class="tpeople"><button type="button" id="fImp" class="${t.important ? "on" : ""}" aria-pressed="${t.important}">★ Important</button></div></div>` : (t.important ? '<div class="tfield"><span class="tlabel">Flag</span><div class="tread">★ Important</div></div>' : "")}
    <div class="tfield"><label for="fNotes">Notes</label>${ed ? `<textarea id="fNotes" maxlength="4000">${esc(t.notes)}</textarea>` : `<div class="tread">${t.notes ? esc(t.notes) : "—"}</div>`}</div>` : `${(() => {
      const bits = [t.due_date ? dayLabel(t.due_date, now.date) + (t.due_time ? " " + fmtTime(t.due_time) : "") : "", t.remind_at ? "remind at " + fmtTime(t.remind_at) : "", t.repeat_text ? "↻ " + t.repeat_text : "", t.important ? "★ Important" : ""].filter(Boolean);
      return (bits.length ? `<div class="tfield"><div class="tread">${esc(bits.join(" · "))}</div></div>` : "") + (t.notes ? `<div class="tfield"><span class="tlabel">Notes</span><div class="tread">${esc(t.notes)}</div></div>` : "");
    })()}`}
    ${timeRequestBlock(t)}
    <div class="tfield"><span class="tlabel">Activity</span>${t.can.note ? `<div class="tnote"><input type="text" id="fNote" maxlength="1000" placeholder="Add a note…" enterkeyhint="send" aria-label="Add a note"><button type="button" class="btn" id="fAddNote">Send</button></div>` : ""}
      <ul class="tlog" id="fLog">${logHtml(t)}</ul></div>
    ${t.can.skip || t.can.delete ? `<div class="tfield" style="display:flex;gap:8px">${t.can.skip ? '<button type="button" class="btn" id="fSkip" style="flex:1;min-height:48px">Skip this one</button>' : ""}${t.can.delete ? '<button type="button" class="btn danger" id="fDel" style="flex:1;min-height:48px">Delete</button>' : ""}</div>` : ""}
    ${ed && !t.done_at ? snoozeRow() : ""}
    <div class="tbar">
      ${ed ? '<button type="button" class="btn" id="fSave">Save</button>' : ""}
      ${t.done_at ? (t.can.reopen ? '<button type="button" class="btn primary" id="fReopen">Not done</button>' : "") : (t.can.complete ? '<button type="button" class="btn primary" id="fDone">✓ Done</button>' : "")}
    </div>`;
  if (ed) renderRepeatMore(t);
  if ($("fDel")) familyUI.twoTap($("fDel"), removeTask, { armedLabel: "Tap again to delete" });
}

async function openTask(id) {
  try { renderTask(await api(`api/tasks/${id}`)); familyUI.sheet.open(taskSheet); }
  catch (e) { familyUI.toast(e.status === 404 ? "That task isn't there any more." : e.message, { tone: "bad" }); }
}

async function removeTask() {
  const id = cur.id;
  try { await api(`api/tasks/${id}`, { method: "DELETE" }); } catch (e) { familyUI.toast(e.message, { tone: "bad" }); return; }
  familyUI.sheet.close(taskSheet); reload();
  familyUI.toast("Deleted", { undo: async () => { try { await api(`api/tasks/${id}/restore`, { method: "POST", body: {} }); } catch (e) { familyUI.toast(e.message, { tone: "bad" }); } reload(); } });
}

// TD2-3: saved checklists
let templatesCache = [];
async function showLists(keep) {
  const box = $("fLists");
  if (!keep) { try { templatesCache = (await api("api/templates")).templates; } catch (err) { return familyUI.toast(err.message, { tone: "bad" }); } }
  box.hidden = false;
  box.innerHTML = templatesCache.length ? `<ul class="tlist-pick">${templatesCache.map((tp) => `<li><button type="button" class="tlp-use" data-use-list="${tp.id}"><b>${esc(tp.name)}</b><span>${tp.items.length} step${tp.items.length === 1 ? "" : "s"}: ${esc(tp.items.slice(0, 3).join(", "))}${tp.items.length > 3 ? " …" : ""}</span></button>${tp.created_by === me.email || me.adult ? `<button type="button" class="tlp-del" data-del-list="${tp.id}" aria-label="Delete the list ${esc(tp.name)}">×</button>` : ""}</li>`).join("")}</ul>`
    : `<p class="muted">No saved lists yet. Add steps to a task, then "Save these steps as a list".</p>`;
}

function addItemRow(text) {
  const wrap = document.createElement("div");
  wrap.innerHTML = checkRow({ id: "", text, done: false }, true);
  $("fItems").appendChild(wrap.firstElementChild);
}

taskBody.addEventListener("click", async (e) => {
  const t = cur; if (!t) return;
  const id = t.id;
  if (e.target.closest("[data-close]")) return familyUI.sheet.close(taskSheet);
  if (e.target.closest("[data-rm]")) return e.target.closest(".tcheck").remove();
  if (e.target.closest("#fAddItem")) { const i = $("fNewItem"); if (i.value.trim()) { addItemRow(i.value.trim()); i.value = ""; } return i.focus(); }
  const day = e.target.closest("[data-day]"); if (day) { day.classList.toggle("on"); return day.setAttribute("aria-pressed", day.classList.contains("on")); }
  const who = e.target.closest("[data-who]"); if (who && t.can.assign) { document.querySelectorAll("#fWho button").forEach((b) => b.classList.toggle("on", b === who)); return; }
  if (e.target.closest("#fImp")) { const b = $("fImp"); b.classList.toggle("on"); return b.setAttribute("aria-pressed", b.classList.contains("on")); }
  if (e.target.closest("#fAddNote")) return sendNote();
  const ic = e.target.closest("[data-icon]"); if (ic) { document.querySelectorAll("#fIcon button").forEach((b) => b.classList.toggle("on", b === ic)); return; }
  if (e.target.closest("#fUseList")) return showLists();
  const use = e.target.closest("[data-use-list]");
  if (use) { const tp = templatesCache.find((x) => x.id === Number(use.dataset.useList)); if (tp) tp.items.forEach(addItemRow); $("fLists").hidden = true; return familyUI.toast(`Added ${tp ? tp.items.length : 0} steps. Save to keep them.`); }
  const rm = e.target.closest("[data-del-list]");
  if (rm) { try { templatesCache = (await api(`api/templates/${rm.dataset.delList}`, { method: "DELETE" })).templates; showLists(true); } catch (err) { familyUI.toast(err.message, { tone: "bad" }); } return; }
  if (e.target.closest("#fSaveList")) {
    const items = [...document.querySelectorAll("#fItems .tcheck input[type=text]")].map((i) => i.value.trim()).filter(Boolean);
    if (!items.length) return familyUI.toast("Add some steps first.");
    $("fLists").hidden = false;
    $("fLists").innerHTML = `<div class="tnote"><input type="text" id="fListName" maxlength="60" placeholder="Name, e.g. Bedtime routine" value="${esc(t.title)}" aria-label="Name for the saved list"><button type="button" class="btn" id="fListSave">Save</button></div>`;
    return $("fListName").focus();
  }
  if (e.target.closest("#fListSave")) {
    const items = [...document.querySelectorAll("#fItems .tcheck input[type=text]")].map((i) => i.value.trim()).filter(Boolean);
    try { templatesCache = (await api("api/templates", { method: "POST", body: { name: $("fListName").value, items } })).templates; $("fLists").hidden = true; familyUI.toast("Saved. Any task can use it now."); }
    catch (err) { familyUI.toast(err.message, { tone: "bad" }); }
    return;
  }
  const sn = e.target.closest("[data-snooze]");
  if (sn && t.can.edit) {
    try {
      const to = snoozeTarget(sn.dataset.snooze, t, nowParts());
      await api(`api/tasks/${id}`, { method: "PATCH", body: to });
      familyUI.sheet.close(taskSheet); familyUI.toast(sn.dataset.snooze === "later" ? "Snoozed to " + fmtTime(to.due_time) : sn.dataset.snooze === "tomorrow" ? "Snoozed to tomorrow" : "Snoozed a week");
      return reload();
    } catch (err) { familyUI.toast(err.message, { tone: "bad" }); return; }
  }
  try {
    if (e.target.closest("#fSave")) return await save();
    if (e.target.closest("#fDone")) { familyUI.sheet.close(taskSheet); const li = listEl.querySelector(`[data-check="${id}"]`); if (li) return toggle(id, li); await api(`api/tasks/${id}/done`, { method: "POST", body: {} }); todoFx.play("done"); return reload(); }
    if (e.target.closest("#fReopen")) { await api(`api/tasks/${id}/reopen`, { method: "POST", body: {} }); todoFx.play("undo"); familyUI.sheet.close(taskSheet); return reload(); }
    if (e.target.closest("#fAskTime")) { $("fAskForm").hidden = false; return $("fAskDate").focus(); }
    if (e.target.closest("#fAskSend")) {
      const r = await api(`api/tasks/${id}/time-request`, { method: "POST", body: { due_date: $("fAskDate").value, due_time: $("fAskTimeIn").value || null, note: $("fAskNote").value } });
      familyUI.toast("Asked. A parent will answer."); return renderTask(r.task);
    }
    if (e.target.closest("#fReqYes") || e.target.closest("#fReqNo")) {
      const yes = !!e.target.closest("#fReqYes");
      const r = await api(`api/tasks/${id}/time-request/decide`, { method: "POST", body: { approve: yes, note: $("fReqNote").value } });
      familyUI.toast(yes ? "More time given" : "Said no"); renderTask(r.task); return reload();
    }
    if (e.target.closest("#fReqBack")) { const r = await api(`api/tasks/${id}/time-request`, { method: "DELETE" }); familyUI.toast("Request taken back"); return renderTask(r.task); }
    if (e.target.closest("#fSkip")) { await api(`api/tasks/${id}/skip`, { method: "POST", body: {} }); familyUI.sheet.close(taskSheet); familyUI.toast("Skipped to the next one"); return reload(); }
  } catch (err) { familyUI.toast(err.message, { tone: "bad" }); }
});
taskBody.addEventListener("change", async (e) => {
  const t = cur; if (!t) return;
  if (e.target.id === "fRepeat") return renderRepeatMore({ ...t, repeat: null });
  if (e.target.id === "fDate" && $("fRepeat") && $("fRepeat").value === "weekly" && !t.repeat) return renderRepeatMore({ ...t, repeat: null });
  const box = e.target.closest(".tcheck input[type=checkbox]");
  if (box) {
    const rowEl = box.closest(".tcheck"), item = rowEl.dataset.item;
    const tx = rowEl.querySelector(".tx"); if (tx) tx.classList.toggle("done", box.checked);
    if (item) { // an existing step ticks at once, for everyone who may; a new, unsaved one waits for Save
      try { const r = await api(`api/tasks/${t.id}/check/${item}`, { method: "POST", body: { done: box.checked } }); cur.checklist = r.checklist; todoFx.play("tap"); reload(); }
      catch (err) { box.checked = !box.checked; familyUI.toast(err.message, { tone: "bad" }); }
    }
  }
});
taskBody.addEventListener("keydown", (e) => {
  if (e.key !== "Enter") return;
  if (e.target.id === "fNewItem") { e.preventDefault(); $("fAddItem").click(); }
  if (e.target.id === "fNote") { e.preventDefault(); sendNote(); }
});

async function sendNote() {
  const i = $("fNote"); const text = i.value.trim(); if (!text) return;
  try { const r = await api(`api/tasks/${cur.id}/note`, { method: "POST", body: { text } }); i.value = ""; cur.activity = r.activity; $("fLog").innerHTML = logHtml(r); }
  catch (err) { familyUI.toast(err.message, { tone: "bad" }); }
}

async function save() {
  const t = cur;
  const body = {
    title: $("fTitle").value, notes: $("fNotes").value, due_date: $("fDate").value || null, due_time: $("fTime").value || null,
    remind_at: $("fRemind").value || null, repeat: readRepeat(), important: $("fImp").classList.contains("on"),
    icon: ($("fIcon") && $("fIcon").querySelector("button.on") ? $("fIcon").querySelector("button.on").dataset.icon : (t.icon || "")) || null,
    checklist: [...document.querySelectorAll("#fItems .tcheck")].map((r) => ({ id: r.dataset.item || undefined, text: r.querySelector("input[type=text]").value, done: r.querySelector("input[type=checkbox]").checked })),
  };
  const who = document.querySelector("#fWho button.on"); if (who && t.can.assign) body.assignee = who.dataset.who;
  const r = await api(`api/tasks/${t.id}`, { method: "PATCH", body });
  familyUI.sheet.close(taskSheet); familyUI.toast("Saved"); reload();
  return r;
}

// ---- links from pushes and Today: #task=12 opens that task, #family opens the family view
function fromHash() {
  const h = location.hash;
  if (!h) return;
  const m = /task=(\d+)/.exec(h);
  const add = /^#add=(.*)$/.exec(h);   // other apps link here: "+ To-do" with the title filled in
  history.replaceState(null, "", location.pathname + location.search);
  if (add) { let t = ""; try { t = decodeURIComponent(add[1].replace(/\+/g, " ")); } catch {} openAdd(t.slice(0, 200)); return; }
  if (/family/.test(h) && me && me.adult) setView("family");
  if (m) openTask(Number(m[1]));
}
window.addEventListener("hashchange", fromHash);

async function start() {
  try {
    me = await api("api/me");
    if (!me.email) { familyUI.error(listEl, new Error("Sign in with your family account to use To-do."), null, { title: "Not signed in" }); return; }
    people = (await api("api/people")).people;
  } catch (e) { familyUI.error(listEl, e, start, { title: "Couldn't open To-do" }); return; }
  document.getElementById("tabs").hidden = !me.adult;
  document.getElementById("familyTab").hidden = !me.adult;
  await load();
  fromHash();
  if (familyUI.cheers) familyUI.cheers();
  if (familyUI.onResume) familyUI.onResume(reload);   // I2-4: fresh list after the app comes back to the front
}

if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(() => {});
start();
