// Chores front end. Plain JS, relative URLs only ("api/board", never "/api/board"): the hub serves this app under /chores/.
// Loading, empty and error states come from the shared familyUI (C:\Apps\shared\ui.js); a failed LOAD is shown in the view
// with a Try again button, a failed SAVE is a toast.
//
// Two faces of one page: a KID sees what they can take, what they hold and their own money; an ADULT (Alex, Sam) gets tabs
// to watch the board, approve finished work, pay out on payday and manage the chores and their prices.
const viewEl = document.getElementById("view");
const tabsEl = document.getElementById("tabs");
const CI = {"board":"📋","approve":"✅","pay":"💵","chores":"🧹","family":"👨‍👩‍👧"};   // tab icons (2026-11-14)
const ledeEl = document.getElementById("lede");
const esc = (s) => familyUI.esc(s);

const money = (c) => `$${((Number(c) || 0) / 100).toFixed((Number(c) || 0) % 100 === 0 ? 0 : 2)}`;
const toCents = (v) => { const n = Number(String(v).replace(/[$,\s]/g, "")); return Number.isFinite(n) ? Math.round(n * 100) : NaN; };
const names = (a) => a.length < 3 ? a.join(" and ") : `${a.slice(0, -1).join(", ")} and ${a[a.length - 1]}`;
const dayLabel = (iso) => new Date(iso + "T12:00:00").toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });

async function api(path, opts) {
  const r = await fetch(path, { credentials: "same-origin", headers: { "Content-Type": "application/json" }, ...opts });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
  return j;
}
const post = (path, body) => api(path, { method: "POST", body: JSON.stringify(body || {}) });

let me = null;        // { name, kid, adult }
let data = null;      // what the current view was drawn from
let tab = ["board", "approve", "pay", "chores", "family"].includes(location.hash.slice(1)) ? location.hash.slice(1) : "board"; // adult tab

// Run an action, say what happened, redraw. Errors (the rotation's "Not yet. Max gets first say") are shown as they are.
async function act(fn, done, undo) {
  try { await fn(); if (done) familyUI.toast(done, undo ? { undo: () => act(() => post(undo), "Taken back. It is yours again."), ms: 8000 } : {}); } catch (e) { familyUI.toast(e.message, { tone: "bad" }); }
  refresh();
  if (me && me.kid && familyUI.cheers) familyUI.cheers({ delayMs: 1500 });   // kids loop: "well done" after finishing a chore (waits for the toast above)
}
// Wire every [data-act="url"] button inside `root`; data-two makes it a two-tap (for anything that moves money or removes work).
function wire(root) {
  root.querySelectorAll("[data-act]").forEach((b) => {
    const run = () => act(() => post(b.dataset.act, b.dataset.body ? JSON.parse(b.dataset.body) : {}), b.dataset.done, b.dataset.undo);
    if (b.dataset.two) familyUI.twoTap(b, run, { armedLabel: b.dataset.two }); else b.addEventListener("click", run);
  });
}
const btn = (label, url, { cls = "", body, done, two, undo } = {}) =>
  `<button type="button" class="btn small ${cls}" data-act="${esc(url)}"${body ? ` data-body='${esc(JSON.stringify(body))}'` : ""}${done ? ` data-done="${esc(done)}"` : ""}${two ? ` data-two="${esc(two)}"` : ""}${undo ? ` data-undo="${esc(undo)}"` : ""}>${esc(label)}</button>`;

// CH2-4 "away": a kid who is away counts as an automatic pass. A parent can set it for any kid; a kid only for themself.
function awayCard(b, who) {
  const list = (b.away && b.away.list) || [], kidsAll = (b.away && b.away.kids) || [];
  const names = who.kid ? kidsAll.filter((k) => k === who.name) : kidsAll;
  if (!names.length) return "";
  const rows = names.map((k) => {
    const a = list.find((x) => x.kid === k);
    return a ? `<li class="row"><div class="grow"><div class="title">${esc(k)}</div><div class="sub">Away until ${esc(dayLabel(a.until))}. Counts as a pass.</div></div><div class="btns"><button type="button" class="btn small" data-back="${esc(k)}">Back</button></div></li>`
      : `<li class="row"><div class="grow"><div class="title">${esc(k)}</div><div class="sub">Here</div></div><div class="btns"><input type="date" class="duepick" data-away-date="${esc(k)}" aria-label="Last day ${esc(k)} is away"> <button type="button" class="btn small" data-away-set="${esc(k)}">Away</button></div></li>`;
  }).join("");
  return `<div class="section-head section-gap"><h2>${who.kid ? "Going to be away?" : "Away"}</h2></div><div class="card flush"><ul class="list">${rows}</ul></div>`;
}
function wireAway(root) {
  root.querySelectorAll("[data-away-set]").forEach((b) => b.addEventListener("click", () => {
    const k = b.dataset.awaySet, d = root.querySelector(`[data-away-date="${k}"]`).value;
    if (!d) return familyUI.toast("Pick the last day first.", { tone: "bad" });
    act(() => api(`api/away/${encodeURIComponent(k)}`, { method: "PUT", body: JSON.stringify({ until: d }) }), `${k} is away`);
  }));
  root.querySelectorAll("[data-back]").forEach((b) => b.addEventListener("click", () => act(() => api(`api/away/${encodeURIComponent(b.dataset.back)}`, { method: "DELETE" }), "Welcome back")));
}

// Winter-break mode (2026-12-09): a parent sets break dates; a kid on a break or a trip sees a banner and nothing is overdue or missed.
function pauseBanner(p) {
  if (!p) return "";
  return `<div class="card pausebanner" data-pause role="status"><div class="title">${p.kind === "trip" ? "🧳 On a trip, chores paused" : "🏖️ On break until " + esc(dayLabel(p.until))}</div>
    <div class="sub">${p.kind === "trip" ? `${esc(p.name)} until ${esc(dayLabel(p.until))}. No` : `${esc(p.name)}. No`} due dates count and your streak is safe. Pay for work you do still counts.</div></div>`;
}
function breakCard(b) {
  const list = b.breaks || [];
  const rows = list.map((x) => `<li class="row"><div class="grow"><div class="title">${esc(x.name)}</div><div class="sub">${esc(dayLabel(x.start_on))} to ${esc(dayLabel(x.end_on))}</div></div><div class="btns"><button type="button" class="btn small" data-break-del="${x.id}">End it</button></div></li>`).join("");
  const paused = (b.paused || []).map((x) => `<span class="tag warn">${esc(x.kid)}: ${esc(x.pause.kind === "trip" ? "on a trip" : "on break")}</span>`).join(" ");
  return `<div class="section-head section-gap"><h2>Winter break</h2></div><div class="card flush" data-breaks><ul class="list">${rows || `<li class="row"><div class="grow"><div class="sub">No break set. During a break no due date counts and streaks are frozen. Kids on a Trips trip pause by themselves.</div></div></li>`}</ul>
    <form class="addform" data-break-form autocomplete="off"><label class="sr-only" for="bName">Name</label><input type="text" id="bName" maxlength="40" value="Winter break" style="width:9em">
    <label class="sr-only" for="bFrom">First day</label><input type="date" id="bFrom" class="duepick"><label class="sr-only" for="bTo">Last day</label><input type="date" id="bTo" class="duepick">
    <button type="submit" class="btn small primary">Set break</button></form>${paused ? `<div class="sub" style="padding:8px 12px">Paused today: ${paused}</div>` : ""}</div>`;
}
function wireBreaks(root) {
  const f = root.querySelector("[data-break-form]");
  if (f) f.addEventListener("submit", (e) => {
    e.preventDefault();
    const start_on = f.querySelector("#bFrom").value, end_on = f.querySelector("#bTo").value;
    if (!start_on || !end_on) return familyUI.toast("Pick the first and last day.", { tone: "bad" });
    act(() => api("api/breaks", { method: "POST", body: JSON.stringify({ name: f.querySelector("#bName").value, start_on, end_on }) }), "Break set");
  });
  root.querySelectorAll("[data-break-del]").forEach((b) => b.addEventListener("click", () => act(() => api(`api/breaks/${b.dataset.breakDel}`, { method: "DELETE" }), "Break ended")));
}

// ------------------------------------------------------------------ family target + badges (CH2-6), fairness (CH2-7)
const bar = (n, of) => `<span class="gbar" role="img" aria-label="${n} of ${of}"><i style="width:${of ? Math.min(100, Math.round((100 * n) / of)) : 0}%"></i></span>`;
const monthName = (ym) => new Date(ym + "-15T12:00:00").toLocaleDateString([], { month: "long" });
function badgeList(list) {
  return `<ul class="badges">${list.map((b) => `<li class="badge${b.earned ? " on" : ""}" title="${esc(b.how)}"><b>${b.earned ? "★" : "☆"} ${esc(b.label)}</b><span>${b.earned ? "Earned" : `${b.have} of ${b.need}`}</span></li>`).join("")}</ul>`;
}
function kidFamily(f) {
  if (!f) return "";
  const t = f.target;
  let html = "";
  if (t) html += `<div class="section-head section-gap"><h2>Family goal: ${esc(monthName(t.month))}</h2></div><div class="card">
      <div class="title">${t.reached ? "🎉 " : ""}${esc(t.reward)}</div><div class="sub">${t.goal} jobs by all of you together${t.reached ? " · you made it!" : ` · ${t.days_left} day${t.days_left === 1 ? "" : "s"} left`}</div>
      <div class="grow-row"><span>Family</span>${bar(t.done, t.goal)}<span class="n">${t.done}/${t.goal}</span></div>
      <div class="grow-row"><span>You</span>${bar(t.mine, t.goal)}<span class="n">${t.mine}</span></div></div>`;
  const mine = (f.badges[0] || {}).badges || [];
  if (mine.length) html += `<details class="v3-more section-gap"><summary>Your badges · ${mine.filter((x) => x.earned).length} of ${mine.length} earned</summary><div class="card">${badgeList(mine)}</div></details>`;
  return html;
}
function familyTab(f, fair, loop) {
  const t = f.target;
  const form = `<form class="card addform" id="targetForm" autocomplete="off">
      <div class="title" style="flex-basis:100%">Family goal for the month${t ? `: ${t.done} of ${t.goal} done${t.reached ? " 🎉" : ""}` : ""}</div>
      <label class="sr-only" for="tN">Jobs a month, all kids together</label><input type="number" id="tN" min="1" max="500" inputmode="numeric" value="${t ? t.goal : 12}" style="width:6em" aria-label="Jobs a month, all kids together">
      <label class="sr-only" for="tR">Reward</label><input type="text" id="tR" maxlength="80" value="${esc(t ? t.reward : "Pizza night")}" placeholder="Reward">
      <button type="submit" class="btn primary">${t ? "Save" : "Set"}</button>${t ? '<button type="button" class="btn" id="tOff">Turn off</button>' : ""}</form>`;
  const kidsNow = t ? `<div class="card">${t.kids.map((k) => `<div class="grow-row"><span>${esc(k.kid)}</span>${bar(k.done, t.goal)}<span class="n">${k.done}</span></div>`).join("")}
      <p class="note">${t.days_left} day${t.days_left === 1 ? "" : "s"} left in ${esc(monthName(t.month))}. A kid sees the family total and their own count, never their brother's or sister's.</p></div>` : "";
  const loopHtml = loop && loop.kids ? `<div class="section-head section-gap"><h2>Earnings, streaks and goals</h2></div><p class="note">Each kid sees only their own. Goals are theirs to set.</p>${loop.kids.map((k) => loopCard(k, false)).join("")}` : "";
  const badges = `${loopHtml}<div class="section-head section-gap"><h2>Badges</h2></div>${f.badges.map((k) => `<div class="card"><div class="title">${esc(k.kid)}</div>${badgeList(k.badges)}</div>`).join("")}`;
  const maxJobs = Math.max(1, ...fair.months.flatMap((m) => m.kids.map((k) => k.jobs)));
  const busy = fair.months.filter((m, i) => i === 0 || m.kids.some((k) => k.jobs || k.passes));   // a month with nothing in it is left out
  const months = busy.map((m) => `<li class="frow"><div class="fmonth">${esc(monthName(m.month))}</div>${m.kids.map((k) =>
    `<div class="grow-row"><span>${esc(k.kid)}</span>${bar(k.jobs, maxJobs)}<span class="n">${k.jobs} · ${money(k.cents)}${k.passes ? ` · ${k.passes} pass${k.passes === 1 ? "" : "es"}` : ""}</span></div>`).join("")}</li>`).join("");
  const tot = fair.totals.map((k) => `<li class="row"><div class="grow"><div class="title">${esc(k.kid)}</div><div class="sub">${k.jobs} job${k.jobs === 1 ? "" : "s"} · ${k.passes} pass${k.passes === 1 ? "" : "es"}</div></div><div class="pay">${money(k.cents)}</div></li>`).join("");
  const chores = fair.chores.length ? `<div class="card flush"><ul class="list">${fair.chores.map((c) => `<li class="row"><div class="grow"><div class="title">${esc(c.name)}</div><div class="sub">${c.posted} put up · ${c.passes_per_job} passes a job${c.passed_by_all ? ` · everyone passed ${c.passed_by_all}×` : ""}</div></div></li>`).join("")}</ul></div>
      <p class="note">If everyone keeps passing on one, its price may be too low.</p>` : `<div class="card"><div class="empty">Nobody has passed on anything in these months.</div></div>`;
  return `${form}${kidsNow}${badges}
    <div class="section-head section-gap"><h2>Fairness, last ${fair.months.length} months</h2></div><p class="note">Only you and Sam see this. Jobs finished, what they earned (approved or not yet) and passes, by kid.</p>
    <div class="card flush"><ul class="list">${tot}</ul></div><div class="card"><ul class="fmonths">${months}</ul>${busy.length < fair.months.length ? `<p class="note">${fair.months.length - busy.length} earlier month${fair.months.length - busy.length === 1 ? "" : "s"} with nothing done or passed left out.</p>` : ""}</div>
    <div class="section-head section-gap"><h2>Jobs the kids pass on</h2></div>${chores}`;
}
function wireFamily() {
  const f = document.getElementById("targetForm");
  if (!f) return;
  f.addEventListener("submit", (e) => { e.preventDefault(); act(() => api("api/family-target", { method: "PUT", body: JSON.stringify({ monthly_jobs: Number(document.getElementById("tN").value), reward: document.getElementById("tR").value }) }), "Goal saved"); });
  const off = document.getElementById("tOff");
  if (off) off.addEventListener("click", () => act(() => api("api/family-target", { method: "PUT", body: JSON.stringify({ monthly_jobs: null }) }), "Goal turned off"));
}

// ------------------------------------------------------------------ kids loop (CH-2, 2026-12-02): earnings, streak, savings goal
const streakText = (s) => (s.days ? `🔥 ${s.days}-day streak` : "No streak yet") + (s.days && !s.today ? " · finish a chore today to add to it" : "");
function loopCard(k, own) {
  const e = k.earnings, s = k.streak, g = k.goal;
  const tiles = `<div class="tiles"><div class="tile"><div class="v">${money(e.week_cents)}</div><div class="l">This week</div></div>
      <div class="tile"><div class="v">${money(e.month_cents)}</div><div class="l">This month</div></div>
      <div class="tile"><div class="v good">${money(e.lifetime_cents)}</div><div class="l">All time</div></div></div>`;
  let goal;
  if (g) {
    const pct = Math.min(100, Math.round((100 * g.saved_cents) / g.cents));
    goal = `<div class="goal" data-goal><div class="title">${g.reached ? "🎉 " : "🎯 "}${esc(g.name)}: ${money(g.cents)}</div>
      <div class="grow-row"><span>Saved</span>${bar(g.saved_cents, g.cents)}<span class="n">${pct}%</span></div>
      <div class="sub">${g.reached ? "You made it!" : `${money(g.left_cents)} to go`}${g.waiting_cents && !g.reached ? ` · ${money(g.waiting_cents)} more once a parent OKs it` : ""} · counting since ${esc(dayLabel(g.since))}</div>
      ${own ? `<div class="btns goalbtns"><button type="button" class="btn small" data-goal-edit>Change</button><button type="button" class="btn small" data-goal-del>Delete</button></div>` : ""}</div>`;
  } else goal = own ? `<div class="goal"><div class="sub">Saving up for something? Set a goal and watch it fill.</div><div class="btns goalbtns"><button type="button" class="btn small primary" data-goal-edit>Set a goal</button></div></div>`
    : `<div class="goal"><div class="sub">No savings goal set.</div></div>`;
  const form = own ? `<form class="addform goalform" data-goal-form hidden autocomplete="off">
      <label class="sr-only" for="gName">What you're saving for</label><input type="text" id="gName" maxlength="40" placeholder="What for? (Lego set)" value="${esc(g ? g.name : "")}">
      <label class="sr-only" for="gAmt">How much, in dollars</label><input type="number" id="gAmt" min="1" max="10000" step="1" inputmode="decimal" placeholder="$" value="${g ? g.cents / 100 : ""}" style="width:6em">
      <button type="submit" class="btn primary">Save</button><button type="button" class="btn" data-goal-cancel>Cancel</button></form>` : "";
  return `<div class="card loopcard"${own ? "" : ` data-kid="${esc(k.kid)}"`}>${own ? "" : `<div class="title">${esc(k.kid)}</div>`}
    <div class="streak">${esc(streakText(s))}</div>${tiles}${goal}${form}</div>`;
}
function wireGoal(root) {
  const form = root.querySelector("[data-goal-form]");
  if (!form) return;
  root.querySelectorAll("[data-goal-edit]").forEach((b) => b.addEventListener("click", () => { form.hidden = false; form.querySelector("#gName").focus(); }));
  const cancel = form.querySelector("[data-goal-cancel]");
  cancel.addEventListener("click", () => { form.hidden = true; });
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    const cents = toCents(form.querySelector("#gAmt").value);
    if (!Number.isInteger(cents) || cents < 100) return familyUI.toast("Pick an amount of at least $1.", { tone: "bad" });
    act(() => api("api/goal", { method: "PUT", body: JSON.stringify({ name: form.querySelector("#gName").value, cents }) }), "Goal saved");
  });
  const del = root.querySelector("[data-goal-del]");
  if (del) familyUI.twoTap(del, () => act(() => api("api/goal", { method: "DELETE" }), "Goal deleted"), { armedLabel: "Tap again" });
}

// ------------------------------------------------------------------ kid
function kidView(b, hist, fam, loop) {
  const bal = b.balance || { pending_cents: 0, owed_cents: 0, paid_cents: 0 };
  const others = b.jobs.filter((j) => j.you === "taken");
  const V = window.choresViz;

  // Visual polish v3 (playful): a headline card with the job to do next, then every job as a colour tile with a pill, what needs you first.
  const when = (j) => (j.due ? "Due " + dayLabel(j.due) : "Whenever this week");
  const jobBtns = (j, kind) => kind === "holding" ? btn("Done", `api/jobs/${j.id}/done`, { cls: "primary", done: "Nice. A parent will check it.", undo: `api/jobs/${j.id}/undo` }) + btn("Give back", `api/jobs/${j.id}/release`, { two: "Tap again", done: "Given back" })
    : kind === "can_take" ? btn("I'll do it", `api/jobs/${j.id}/take`, { cls: "primary", done: "It's yours" }) + btn("Pass", `api/jobs/${j.id}/pass`, { done: "Passed" })
    : kind === "passed" ? btn("Changed my mind", `api/jobs/${j.id}/take`, { done: "It's yours" }) : "";
  const jobLine = (j, kind) => kind === "waiting_approval" ? `${money(j.pay_cents)} when a parent says OK`
    : kind === "waits" ? `${money(j.pay_cents)} · ${names(j.waiting_on || [])} ${(j.waiting_on || []).length > 1 ? "get" : "gets"} first say` : `${money(j.pay_cents)} · ${when(j)}`;
  const nx = V.kidNext(b.jobs);
  const me_ = loop && loop.me, goal = me_ && me_.goal;
  const toDo = b.jobs.filter((j) => j.you === "holding").length;
  const side = goal ? `<div class="v3-side">${familyUI.ring(Math.min(100, Math.round((100 * goal.saved_cents) / goal.cents)), `Saved for ${goal.name}`)}<span>for your ${esc(goal.name)}</span></div>`
    : `<div class="v3-side">${V.jarSvg(bal.owed_cents)}<span>your jar</span></div>`;
  let html = `<section class="v3-hero kidhero"><div>
      <div class="v3-k">${nx ? (nx.kind === "holding" ? "Yours to do" : "Your turn to say yes") : "All done for now"}</div>
      <h2>${nx ? `${nx.icon} ${esc(nx.job.name)}` : "Nothing for you right now"}</h2>
      <p>${nx ? `<b>${esc(jobLine(nx.job, nx.kind))}</b>${toDo > 1 ? ` · <span class="v3-num">${toDo}</span> to do` : ""}<br>` : ""}<span class="v3-num">${money(bal.owed_cents)}</span> in your jar${b.payday ? ` · ${esc(V.paydayText(b.payday.days))}` : ""}${bal.pending_cents ? ` · ${money(bal.pending_cents)} waiting for OK` : ""}</p>
      ${nx ? `<div class="btns hero-btns">${jobBtns(nx.job, nx.kind)}</div>` : ""}</div>${side}</section>`;

  const tiles = V.kidTiles(b.jobs).filter((t) => !nx || t.job.id !== nx.job.id);
  let left = tiles.length ? `<div class="v3-grid v3-anim chore-grid">${tiles.map((t, i) => familyUI.tile({ icon: t.icon, pill: t.pill, title: t.job.name, text: jobLine(t.job, t.kind), i, color: V.choreColor(t.job.name),
    body: jobBtns(t.job, t.kind) ? `<div class="btns">${jobBtns(t.job, t.kind)}</div>` : "" })).join("")}</div>`
    : nx ? "" : `<div class="card"><div class="empty">Nothing is up right now. Check back soon.</div></div>`;
  if (others.length) left += `<p class="note section-gap">${others.map((j) => `${esc(j.claimed_by)} has ${esc(j.name)}`).join(" · ")}</p>`;

  let right = "";
  if (me_) right += `<div class="section-head section-gap"><h2>Your money</h2></div>${loopCard(me_, true)}`;
  right += kidFamily(fam);
  const ring = (b.rotation || []).filter((r) => r.kids.some((k) => k.state === "waits"));
  if (ring.length) right += `<details class="v3-more section-gap"><summary>Whose turn is it?</summary><div class="card"><ul class="rings">${ring.map((r) => {
    const t = r.kids.filter((k) => k.state === "turn").map((k) => k.kid), w = r.kids.filter((k) => k.state === "waits").map((k) => k.kid);
    return `<li class="ringrow">${V.ringSvg(r.kids)}<div class="grow"><div class="title">${esc(r.name)}</div><div class="sub">${esc(t.length ? names(t) : "Nobody")} can take it now${w.length ? "; " + esc(names(w)) + " wait" + (w.length === 1 ? "s" : "") : ""}.</div></div></li>`;
  }).join("")}</ul></div></details>`;
  const histRow = (h) => `<li class="row"><div class="grow"><div class="title">${esc(h.name)}</div><div class="sub">${esc(dayLabel(h.on))}</div></div>
      <div class="pay">${money(h.pay_cents)}</div><span class="tag ${h.state === "paid" ? "good" : h.state === "approved" ? "accent" : ""}">${h.state === "paid" ? "Paid" : h.state === "approved" ? "OK'd" : "Checking"}</span></li>`;
  if (hist.length) right += `<div class="section-head section-gap"><h2>Lately</h2></div><div class="card flush"><ul class="list">${hist.slice(0, 3).map(histRow).join("")}</ul></div>`
    + (hist.length > 3 ? `<details class="v3-more"><summary>${Math.min(hist.length, 12) - 3} more</summary><div class="card flush"><ul class="list">${hist.slice(3, 12).map(histRow).join("")}</ul></div></details>` : "");
  return `${html}<div class="v3-cols"><div>${left}</div><div>${right}</div></div>`;
}

// ------------------------------------------------------------------ adult
const kidChip = (k) => `<span class="tag ${k.status === "can_take" ? "good" : k.status === "passed" ? "" : "warn"}">${esc(k.kid)}: ${k.status === "can_take" ? "can take" : k.status === "passed" ? "passed" : "waits"}</span>`;

// v3: the away card folds away (it is a date box per kid, rarely used).
const foldAway = (html, label) => (html ? `<details class="v3-more section-gap"><summary>${esc(label)}</summary>${html.replace(/<div class="section-head section-gap">.*?<\/div>/, "")}</details>` : "");

// v3 headline card on the parents' Board: what needs them (work to OK, then payday), the board in numbers, and the family goal as a ring.
function boardHero(b, owed, fam) {
  const waiting = b.jobs.filter((j) => j.state === "done").length, up = b.jobs.filter((j) => j.state === "open").length, on = b.jobs.filter((j) => j.state === "claimed").length;
  const t = fam && fam.target;
  const days = b.payday ? b.payday.days : null;
  const h = waiting ? `${waiting} job${waiting === 1 ? "" : "s"} waiting for your OK` : owed ? `${money(owed)} to pay on payday` : up || on ? "Nothing needs you" : "Nothing is up";
  const go = waiting ? `<button type="button" class="btn primary small" data-go-tab="approve">Check them</button>` : owed ? `<button type="button" class="btn primary small" data-go-tab="pay">Pay</button>` : "";
  return `<section class="v3-hero"><div><div class="v3-k">Board</div><h2>${esc(h)}</h2>
      <p><span class="v3-num">${up}</span> up · <span class="v3-num">${on}</span> being done${days != null ? ` · ${esc(window.choresViz.paydayText(days))}` : ""}</p>${go ? `<div class="btns hero-btns">${go}</div>` : ""}</div>
      ${t ? `<div class="v3-side">${familyUI.ring(Math.min(100, Math.round((100 * t.done) / t.goal)), `Family goal: ${t.done} of ${t.goal}`)}<span>${t.done} of ${t.goal} for ${esc(t.reward)}</span></div>` : ""}</section>`;
}

function boardTab(b) {
  const live = b.jobs;
  if (!live.length) return `<div class="card"><div class="empty">Nothing is up. Put a chore up from the Chores tab.</div></div>`;
  return `<div class="card flush"><ul class="list">${live.map((j) => {
    let sub, btns = "";
    if (j.state === "open") {
      sub = `<div class="sub">Up since ${esc(dayLabel(j.posted_on))}${j.due ? " · due " + esc(dayLabel(j.due)) : ""}</div><div class="kidline">${j.kids.map(kidChip).join("")}</div>` +
        (j.everyone_passed ? `<div class="note">Everyone passed. It stays open and nobody is paid until someone takes it.</div>` : "");
      const canPass = j.kids.filter((k) => k.status !== "passed");
      btns = canPass.map((k) => btn(`Pass for ${k.kid}`, `api/jobs/${j.id}/pass-for`, { body: { kid: k.kid } })).join("") + btn("Cancel", `api/jobs/${j.id}/cancel`, { two: "Tap again", done: "Cancelled" });
    } else if (j.state === "claimed") {
      sub = `<div class="sub">${esc(j.claimed_by)} is on it</div>`;
      btns = btn("Done + approve", `api/jobs/${j.id}/complete`, { cls: "primary", two: "Tap again: it was done", done: "Approved" }) + btn("Cancel", `api/jobs/${j.id}/cancel`, { two: "Tap again", done: "Cancelled" });
    } else {
      sub = `<div class="sub">${esc(j.claimed_by)} says it's done</div>`;
      btns = btn("Approve", `api/jobs/${j.id}/approve`, { cls: "primary", done: "Approved" }) + btn("Send back", `api/jobs/${j.id}/reject`, { done: "Sent back" });
    }
    return `<li class="row job"><div class="grow"><div class="title">${esc(j.name)}</div>${sub}</div><div class="pay">${money(j.pay_cents)}</div><div class="btns">${btns}</div></li>`;
  }).join("")}</ul></div>`;
}

function approveTab(b) {
  const done = b.jobs.filter((j) => j.state === "done");
  if (!done.length) return `<div class="card"><div class="empty">Nothing is waiting for you.</div></div>`;
  return `<div class="card flush"><ul class="list">${done.map((j) => `<li class="row job"><div class="grow"><div class="title">${esc(j.name)}</div>
      <div class="sub">${esc(j.claimed_by)} says it's done</div></div><div class="pay">${money(j.pay_cents)}</div>
      <div class="btns"><input type="number" class="payadj" data-adj-input="${j.id}" min="0" max="1000" step="0.01" inputmode="decimal" value="${(j.pay_cents / 100).toFixed(2)}" aria-label="Pay for ${esc(j.name)} in dollars" style="width:5.5em">
        <button type="button" class="btn small primary" data-adj-ok="${j.id}">Approve</button>
        ${btn("Send back", `api/jobs/${j.id}/reject`, { done: "Sent back to " + j.claimed_by })}</div></li>`).join("")}</ul></div>`;
}

function payTab(p) {
  const days = p.payday ? Math.round((new Date(p.payday + "T12:00:00") - new Date(new Date().toLocaleDateString("en-CA") + "T12:00:00")) / 86400000) : null;
  const rows = p.balances.map((bal) => {
    const jobs = p.jobs.filter((j) => j.kid === bal.kid);
    return `<div class="card paycard"><div class="card-head"><h2>${esc(bal.kid)}</h2></div>
      <div class="big">${money(bal.owed_cents)}</div>
      <div class="sub">${bal.owed_jobs ? `${bal.owed_jobs} approved job${bal.owed_jobs > 1 ? "s" : ""}` : "Nothing approved to pay"}${bal.pending_cents ? ` · ${money(bal.pending_cents)} still waiting for your OK` : ""} · ${money(bal.paid_cents)} paid all time</div>
      ${jobs.length ? `<ul class="list">${jobs.map((j) => `<li class="row"><div class="grow">${esc(j.name)} <span class="muted">${esc(dayLabel(j.on))}</span></div><div class="pay">${money(j.pay_cents)}</div></li>`).join("")}</ul>` : ""}
      ${bal.owed_cents ? `<div class="form-actions">${btn(`Mark ${money(bal.owed_cents)} paid`, "api/payouts", { cls: "primary", body: { kid: bal.kid, expect_cents: bal.owed_cents }, two: "Tap again: they were paid", done: `${bal.kid} paid` })}</div>` : ""}</div>`;
  }).join("");
  const hist = p.payouts.length ? `<div class="section-head section-gap"><h2>Recent payouts</h2></div><div class="card flush"><ul class="list">${p.payouts.map((x) =>
    `<li class="row"><div class="grow"><div class="title">${esc(x.kid)}</div><div class="sub">${esc(dayLabel(x.on))} · ${x.jobs_count} job${x.jobs_count > 1 ? "s" : ""}${x.note ? " · " + esc(x.note) : ""}</div></div><div class="pay">${money(x.total_cents)}</div></li>`).join("")}</ul></div>` : "";
  return `<p class="note">Payday is ${esc(dayLabel(p.payday))}${days != null && days > 0 ? " (" + esc(window.choresViz.paydayText(days).replace("Payday ", "")) + ")" : days === 0 ? " (today)" : ""}. Pay the kids however you like, then tap here to record it.</p>${rows}${hist}`;
}

function choresTab(list) {
  const form = `<form class="card addform" id="addChore" autocomplete="off">
      <label class="sr-only" for="newName">New chore</label><input type="text" id="newName" maxlength="40" placeholder="New chore, like Wash the truck">
      <label class="sr-only" for="newPay">Pay in dollars</label><input type="number" id="newPay" min="0" max="1000" step="0.25" inputmode="decimal" placeholder="$ pay">
      <button type="submit" class="btn primary">Add</button></form>`;
  const rows = list.map((c) => `<div class="edit-row" data-id="${c.id}">
      <div class="edit-fields">
        <input type="text" data-f="name" maxlength="40" value="${esc(c.name)}" aria-label="Name">
        <input type="number" data-f="pay" min="0" max="1000" step="0.25" inputmode="decimal" value="${c.pay_cents ? (c.pay_cents / 100) : ""}" placeholder="$ pay" aria-label="Pay in dollars">
        <input type="number" data-f="repeat" min="1" max="365" step="1" inputmode="numeric" value="${c.repeat_days || ""}" placeholder="Repeat (days)" aria-label="Put it up again every this many days">
      </div>
      <div class="edit-fields">
        <label><input type="checkbox" data-f="auto" ${c.auto_approve ? "checked" : ""}> Pay without checking</label>
        <label><input type="checkbox" data-f="active" ${c.active ? "checked" : ""}> On</label>
        <button type="button" class="btn small" data-save>Save</button>
        ${c.active ? `<input type="date" data-due aria-label="Due date (optional)" class="duepick"> <button type="button" class="btn small primary" data-post>Put it up now</button>` : `<span class="muted">Set a price to turn it on</span>`}
        ${c.live ? `<span class="tag accent">${c.live} live</span>` : ""}
      </div></div>`).join("");
  return `${form}<div class="card">${rows}</div>
    <p class="note">A new price applies to jobs nobody has taken yet. Work already taken keeps the price it was taken at. Leave "every N days" blank to put jobs up by hand.</p>`;
}

function wireChores(list) {
  const form = document.getElementById("addChore");
  if (form) form.addEventListener("submit", (e) => {
    e.preventDefault();
    const name = document.getElementById("newName").value.trim();
    const pay = document.getElementById("newPay").value;
    if (!name) return;
    const cents = pay === "" ? 0 : toCents(pay);
    if (Number.isNaN(cents)) return familyUI.toast("That price doesn't look right.", { tone: "bad" });
    act(() => post("api/chores", { name, pay_cents: cents }), pay === "" ? "Added. Set a price to turn it on." : "Added");
  });
  viewEl.querySelectorAll(".edit-row").forEach((row) => {
    const id = row.dataset.id, f = (k) => row.querySelector(`[data-f=${k}]`);
    row.querySelector("[data-save]").addEventListener("click", () => {
      const cents = f("pay").value === "" ? 0 : toCents(f("pay").value);
      if (Number.isNaN(cents)) return familyUI.toast("That price doesn't look right.", { tone: "bad" });
      act(() => api(`api/chores/${id}`, { method: "PUT", body: JSON.stringify({ name: f("name").value, pay_cents: cents,
        repeat_days: f("repeat").value === "" ? null : Number(f("repeat").value), auto_approve: f("auto").checked, active: f("active").checked }) }), "Saved");
    });
    const p = row.querySelector("[data-post]");
    if (p) p.addEventListener("click", () => { const due = row.querySelector("[data-due]"); act(() => post(`api/chores/${id}/post`, due && due.value ? { due: due.value } : {}), "Put up. The kids can see it now."); });
  });
}

// ------------------------------------------------------------------ draw
async function fetchAll() {
  const board = await api("api/board");
  if (me.kid) { const [h, fam, loop] = await Promise.all([api("api/history"), api("api/family"), api("api/kids-loop")]); return { board, hist: h.jobs, fam, loop }; }
  const [chores, payroll, fam, fair, loop] = await Promise.all([api("api/chores"), api("api/payroll"), api("api/family"), api("api/fairness?months=6"), api("api/kids-loop")]);
  return { board, chores: chores.chores, payroll, fam, fair, loop };
}

function draw() {
  const d = data;
  if (me.kid) {
    document.body.classList.add("v3-playful");
    ledeEl.textContent = `Hi ${me.name}!`;
    viewEl.innerHTML = pauseBanner(d.board.pause) + kidView(d.board, d.hist, d.fam, d.loop) + foldAway(awayCard(d.board, me), "Going to be away?");
    wireAway(viewEl);
    wireGoal(viewEl);
  } else {
    const waiting = d.board.jobs.filter((j) => j.state === "done").length;
    ledeEl.textContent = "";
    ledeEl.hidden = true;
    const owed = d.payroll.balances.reduce((s, x) => s + x.owed_cents, 0);
    const T = [["board", "Board"], ["approve", `Approve${waiting ? " (" + waiting + ")" : ""}`], ["pay", `Pay${owed ? " " + money(owed) : ""}`], ["chores", "Chores"], ["family", "Family"]];
    tabsEl.hidden = false;
    tabsEl.innerHTML = T.map(([k, n]) => `<button type="button" data-tab="${k}" ${k === tab ? 'class="on" aria-selected="true"' : ""}><span class="ic" aria-hidden="true">${CI[k] || ""}</span><span class="lb">${esc(n)}</span></button>`).join("");
    tabsEl.querySelectorAll("[data-tab]").forEach((b) => b.addEventListener("click", () => { tab = b.dataset.tab; draw(); }));
    viewEl.innerHTML = tab === "approve" ? approveTab(d.board) : tab === "pay" ? payTab(d.payroll) : tab === "chores" ? choresTab(d.chores) : tab === "family" ? familyTab(d.fam, d.fair, d.loop) : boardHero(d.board, owed, d.fam) + boardTab(d.board);
    if (tab === "chores") wireChores(d.chores);
    if (tab === "family") wireFamily();
    if (tab === "board") {
      viewEl.insertAdjacentHTML("beforeend", foldAway(awayCard(d.board, me), "Away") + breakCard(d.board));
      wireAway(viewEl);
      wireBreaks(viewEl);
      viewEl.querySelectorAll("[data-go-tab]").forEach((b) => b.addEventListener("click", () => { tab = b.dataset.goTab; draw(); }));
    }
    viewEl.querySelectorAll("[data-adj-ok]").forEach((b) => b.addEventListener("click", () => {
      const id = b.dataset.adjOk, inp = viewEl.querySelector(`[data-adj-input="${id}"]`);
      const cents = Math.round(parseFloat(inp.value) * 100);
      if (Number.isNaN(cents) || cents < 0) return familyUI.toast("That amount doesn't look right.", { tone: "bad" });
      act(() => post(`api/jobs/${id}/approve`, { pay_cents: cents }), "Approved");
    }));
  }
  wire(viewEl);
}

// First load shows the skeleton; later refreshes (after a tap) redraw in place so the page doesn't flash.
let loaded = false;
function refresh() {
  if (!loaded) {
    return familyUI.load(viewEl, async () => (data = await fetchAll()), () => { loaded = true; draw(); }, { title: "Couldn't load the chores" });
  }
  return fetchAll().then((d) => { data = d; draw(); }).catch((e) => familyUI.toast(`Couldn't refresh: ${e.message}`, { tone: "bad" }));
}

(async function start() {
  try { me = await api("api/me"); } catch (e) { return familyUI.error(viewEl, e, start, { title: "Couldn't load Chores" }); }
  if (!me.name) { viewEl.innerHTML = `<div class="card"><div class="empty">Sign in with your family account to see the chores.</div></div>`; return; }
  refresh();
  if (me.kid && familyUI.cheers) familyUI.cheers();
  if (familyUI.onResume) familyUI.onResume(() => { refresh(); if (me.kid && familyUI.cheers) familyUI.cheers(); });   // I2-4: fresh board after the app comes back to the front
})();

if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(() => {});
