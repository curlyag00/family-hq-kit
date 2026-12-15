/*
 * overnight.js - the Overnight page (2026-12-14, Alex: "a live page on Family HQ: what you need my input for and what is waiting and why").
 * Alex only (the Tech gate). Read only: nothing here writes, starts or stops anything.
 *
 * Reads, fresh on every request (small files, no cache needed):
 *   docs\OVERNIGHT-QUEUE.md   the open queue ("## The queue"), and "## For Alex in the morning"
 *   docs\OVERNIGHT-DONE.md    ticked items moved out of the queue (only for "finished lately")
 *   logs\overnight\*.log      the newest runner log: running / waiting / stopped, usage, run results
 *   logs\overnight\*.jsonl    the newest run's raw output: its last message ("what it is doing now")
 * The service reads them through two grants in scripts\nightly-fix\grants.json (docs and logs\overnight, (OI)(CI)RX).
 *
 * Each open item gets a kind and a plain "why":
 *   you    needs Alex: a planning chat (re-grill), hardware he buys, his test / approval
 *   duet   a Claude Duet session has it; the runner skips it
 *   wait   a date, data piling up, or an earlier step
 *   ready  nothing in the entry blocks it: the runner can take it
 * The rules read the entry's head (the text before "What:"), so a gate written there is all it needs.
 */
const fs = require("fs");
const path = require("path");

const ROOT = path.join(__dirname, "..", "..");
const DEF = {
  queue: process.env.OVERNIGHT_QUEUE || path.join(ROOT, "docs", "OVERNIGHT-QUEUE.md"),
  done: process.env.OVERNIGHT_DONE || path.join(ROOT, "docs", "OVERNIGHT-DONE.md"),
  logs: process.env.OVERNIGHT_LOGS || path.join(ROOT, "logs", "overnight"),
};
const ITEM_LIMIT_MS = 3.25 * 3600e3;   // run.ps1 kills an item after 3 h ($ItemHours); a quarter hour of slack
const TAIL_BYTES = 256 * 1024;

const read = (f) => { try { return fs.readFileSync(f, "utf8").replace(/^﻿/, ""); } catch { return null; } };
// Markdown to plain text: bold / code marks and links go, text stays.
const plain = (s) => String(s || "").replace(/\*\*|`/g, "").replace(/\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/\s+/g, " ").trim();
const clip = (s, n) => (s.length > n ? s.slice(0, n - 1).trimEnd() + "…" : s);
const ymd = (ms) => new Date(ms).toLocaleDateString("en-CA", { timeZone: "America/Chicago" });

// Lines of one "## " section (heading text starts with `name`).
function section(md, name) {
  const lines = md.split(/\r?\n/);
  const i = lines.findIndex((l) => l.startsWith("## ") && l.slice(3).startsWith(name));
  if (i < 0) return [];
  const out = [];
  for (let j = i + 1; j < lines.length && !lines[j].startsWith("## "); j++) out.push(lines[j]);
  return out;
}

// "- [ ] ..." / "- [x] ..." items with their indented continuation lines, and the "### " group each sits under.
function items(lines) {
  const out = []; let group = "", cur = null;
  for (const l of lines) {
    if (l.startsWith("### ")) { group = plain(l.slice(4)).replace(/\s*\(.*$/, ""); cur = null; continue; }
    const m = /^- \[( |x|X)\] (.*)$/.exec(l);
    if (m) { cur = { done: m[1] !== " ", group, raw: m[2] }; out.push(cur); continue; }
    if (cur && /^\s+\S/.test(l)) cur.raw += " " + l.trim();
    else if (!l.trim()) cur = null;
  }
  return out.map((it) => {
    const tags = []; let r = it.raw;
    for (let t; (t = /^\[(opus|sonnet)\]\s*/i.exec(r)); r = r.slice(t[0].length)) tags.push(t[1].toLowerCase());
    // The title is the first bold part that is not a status mark ("**DONE ...**", "**TAKEN BY ...**").
    let b = null;
    for (const m of r.matchAll(/\*\*(.+?)\*\*/g)) if (!/^(DONE|TAKEN|NOT before|Grill)/i.test(m[1])) { b = m; break; }
    const title = plain(b ? b[1] : r.split(/[.(]/)[0]);
    const after = b ? r.slice(b.index + b[0].length) : r;
    const cut = after.search(/\bWhat:|\bDone when:/);
    const head = plain(cut < 0 ? after : after.slice(0, cut));
    const doneOn = (/DONE (\d{4}-\d{2}-\d{2})/.exec(r) || [])[1] || null;
    return { done: it.done, group: it.group, title, model: tags[0] || null, head, text: plain(r), doneOn };
  });
}

// "Ride coach, step 2: the voice" -> { series: "ride coach", step: 2 }
const stepOf = (title) => { const m = /^(.*?),\s*steps?\s*(\d+)/i.exec(title); return m ? { series: m[1].toLowerCase(), step: +m[2] } : null; };

function classify(it, all, today) {
  const h = it.head;
  const duet = /TAKEN BY CLAUDE DUET[^(]*\(branch ([^)]+)\)/i.exec(h);
  if (duet || /TAKEN BY CLAUDE DUET/i.test(h)) return { kind: "duet", why: `Claude Duet is building it${duet ? ` (branch ${duet[1].replace(/,.*$/, "")})` : ""}; the runner skips it.` };
  if (/re-?grill|grill again/i.test(h + " " + it.title)) {
    const when = (/about (\d{4}-\d{2}-\d{2})/i.exec(h) || [])[1];
    const after = (/after (Alex's [^),.;]+)/i.exec(h) || [])[1];
    return { kind: "you", why: `Needs a planning chat (grill) with you first${after ? `, after ${after.replace(/^Alex's/, "your")}` : ""}${when ? `, around ${when}` : ""}.` };
  }
  const buys = /NOT before (the [^(]+?)\s*(?:\(|$)/i.exec(h);
  if (buys && /Alex buys/i.test(h)) {
    const what = (/Alex buys ([^,;)]+)/i.exec(h) || [])[1];
    return { kind: "you", why: `Needs hardware: ${what ? `buy ${clip(what.trim(), 90)}; ` : ""}it starts once ${buys[1].trim()}.` };
  }
  if (/Alex has approved|Alex made it public|after Alex's/i.test(h)) {
    const m = /(not before Alex has approved [^;)]+|after Alex made it public|after Alex's [^;),]+)/i.exec(h);
    return { kind: "you", why: `Waits for you: ${m ? m[1].replace(/Alex has/i, "you have").replace(/Alex made/i, "you made").replace(/Alex's/i, "your") : "your go"}.` };
  }
  const date = /not before (\d{4}-\d{2}-\d{2})/i.exec(h);
  if (date && date[1] > today) return { kind: "wait", why: `Not before ${date[1]}.` };
  const counted = /not before (\d+ [^,;)*]+)/i.exec(h);
  if (counted) return { kind: "wait", why: `Waits for data: ${counted[1].trim()}.` };
  const st = stepOf(it.title), after = /after step (\d+)\s*([^;)]*)/i.exec(h);
  if (st && after) {
    const prev = all.find((x) => { const s = stepOf(x.title); return s && s.series === st.series && s.step === +after[1]; });
    const rest = after[2].replace(/^[,\s]+/, "").replace(/^and\s+/i, "").trim();
    if (!prev || !prev.done) return { kind: "wait", why: `Waits for step ${after[1]}${prev ? ` (${prev.title.replace(/^.*?:\s*/, "")})` : ""}.` };
    if (rest) return { kind: "wait", why: `Step ${after[1]} is done; still waits for: ${rest}.` };
  }
  const named = /after "([^"]+)"/i.exec(h);
  if (named) {
    const prev = all.find((x) => x.title.toLowerCase().startsWith(named[1].toLowerCase()));
    if (!prev || !prev.done) return { kind: "wait", why: `Waits for "${named[1]}".` };
  }
  if (/runner skips/i.test(h)) return { kind: "wait", why: clip(h, 160) };
  return { kind: "ready", why: "Nothing in the entry blocks it: the runner can take it." };
}

// "## For Alex in the morning" bullets: those that ask something of Alex, and FYIs.
function morning(md, today) {
  const out = []; let cur = null;
  for (const l of section(md, "For Alex in the morning")) {
    if (l.startsWith("- ")) { cur = { raw: l.slice(2) }; out.push(cur); }
    else if (cur && /^\s+\S/.test(l)) cur.raw += " " + l.trim();
    else if (!l.trim()) cur = null;
  }
  return out.map((b) => {
    const t = /\*\*(.+?)\*\*/.exec(b.raw);
    const text = plain(b.raw);
    const date = (/(\d{4}-\d{2}-\d{2})/.exec(text) || [])[1] || null;
    const fyi = /nothing to do|nothing required|^DONE\b|DROPPED|FYI|handled\)/i.test(text.slice(0, 300));
    const age = date ? Math.round((Date.parse(today) - Date.parse(date)) / 864e5) : null;
    return { title: clip(plain(t ? t[1] : text), 200), detail: clip(text, 900), date, fyi, age };
  });
}

// Newest file in the log folder with this ending.
function newest(dir, ext) {
  let best = null;
  try {
    for (const f of fs.readdirSync(dir)) {
      if (!f.endsWith(ext) || (ext === ".jsonl" && !/_run\d+\.jsonl$/.test(f))) continue;   // not usage-probe.jsonl
      const st = fs.statSync(path.join(dir, f));
      if (!best || st.mtimeMs > best.mtime) best = { file: path.join(dir, f), name: f, mtime: st.mtimeMs };
    }
  } catch { /* no folder: no runner yet */ }
  return best;
}

function tail(file, bytes) {
  try {
    const fd = fs.openSync(file, "r");
    try {
      const size = fs.fstatSync(fd).size, n = Math.min(size, bytes), buf = Buffer.alloc(n);
      fs.readSync(fd, buf, 0, n, size - n);
      return buf.toString("utf8");
    } finally { fs.closeSync(fd); }
  } catch { return ""; }
}

const at = (date, hhmm) => Date.parse(`${date}T${hhmm}:00`);   // local time of the machine (the HQ PC is on Central)

// The runner's state from its newest log. The last line that says something about the state wins.
function runnerState(logs, now) {
  const log = newest(logs, ".log");
  if (!log) return { state: "none", label: "No runner log yet." };
  const lines = tail(log.file, TAIL_BYTES).split(/\r?\n/);
  const r = { state: "unknown", label: "", since: null, until: null, stopAt: null, mode: null, usage: null, results: [], lastLine: null, lastAt: null, log: log.name };
  for (const l of lines) {
    const m = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}):\d{2}\s+(.*)$/.exec(l);
    if (!m) continue;
    const t = at(m[1], m[2]), msg = m[3];
    r.lastLine = msg; r.lastAt = t;
    let x;
    if ((x = /overnight runner started; stop at (\d{4}-\d{2}-\d{2} \d{2}:\d{2})/.exec(msg))) { Object.assign(r, { state: "between", since: t, stopAt: x[1], results: [] }); }
    else if ((x = /^mode: (\S+)/.exec(msg))) r.mode = x[1];
    else if (/run \d+ starting|starting it again on/.test(msg)) { r.state = "working"; r.since = /starting it again/.test(msg) ? r.since || t : t; r.onModel = (/again on (\w+)/.exec(msg) || [])[1] || null; }
    else if ((x = /run (\d+) -> (\w+)\s*\((.*)\)\s*$/.exec(msg))) {
      r.state = "between";
      const said = x[3].split(" | ").map((s) => s.replace(/^[-*\s]+/, "")).filter((s) => !/^OVERNIGHT-RESULT/.test(s));
      r.results.push({ at: t, run: +x[1], result: x[2], said: clip(plain(said.join(" ")), 500) });
    }
    else if ((x = /waiting until (\d{2}:\d{2})/.exec(msg))) { r.state = "waiting"; r.since = t; let u = at(m[1], x[1]); if (u < t) u += 864e5; r.until = u; r.why = /usage|headroom/.test(msg) ? "usage" : "other"; }
    else if (/still working; waiting for it/.test(msg)) { r.state = "waiting"; r.since = t; r.why = "another run"; }
    else if (/^dreaming for night|^moonshot (develop|pitches)|^end-of-week build \d/.test(msg)) { r.state = "working"; r.since = t; r.mode = msg.split(/[ :]/)[0]; }
    else if (/overnight runner finished|runner stopped by hand|: stopping|stopping \(|^STOP file: stopping$|usage limit, and the stop time comes first|stopping after one/.test(msg)) { r.state = "stopped"; r.since = t; }
    if ((x = /5-hour (\d+)% used, weekly (\d+)% used/.exec(msg))) r.usage = { five: +x[1], week: +x[2], at: t };
  }
  const quiet = now - (r.lastAt || log.mtime);
  if (r.state === "working" && quiet > ITEM_LIMIT_MS) { r.state = "silent"; }
  if (r.state === "waiting" && r.until && now > r.until + 20 * 60e3) r.state = "silent";
  if (r.state === "between" && quiet > 20 * 60e3) r.state = "silent";
  if (r.stopAt && r.state !== "stopped" && now > Date.parse(r.stopAt.replace(" ", "T") + ":00") + 30 * 60e3) r.state = "silent";
  const hm = (ms) => new Date(ms).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", timeZone: "America/Chicago" });
  r.label = {
    working: `Working${r.onModel ? ` (on ${r.onModel})` : ""} since ${r.since ? hm(r.since) : "?"}`,
    waiting: r.why === "usage" ? `Waiting for the usage reset at ${r.until ? hm(r.until) : "?"}` : "Waiting for an earlier run to finish",
    between: "Between items",
    stopped: `Stopped at ${r.since ? hm(r.since) : "?"}`,
    silent: `No word since ${r.lastAt ? hm(r.lastAt) : "?"}: probably not running`,
    unknown: "Unknown",
  }[r.state];
  r.results = r.results.slice(-8).reverse();
  // What it is doing now: the last thing the current run said.
  const run = newest(logs, ".jsonl");
  if (run && (r.state === "working" || r.state === "between") && run.mtime >= (r.since || 0) - 60e3) {
    // Its last words ("said") and the last step it took (a tool's own description, e.g. "Run the Smart Home tests").
    const tl = tail(run.file, 4 * TAIL_BYTES).split("\n").reverse();
    r.now = { at: run.mtime, said: null, doing: null };
    for (const l of tl) {
      if (!l.includes('"type":"assistant"')) continue;
      try {
        const c = (JSON.parse(l).message || {}).content || [];
        const txt = c.filter((x) => x.type === "text").map((x) => x.text).join(" ").trim();
        // Headless runs rarely describe their tool calls: fall back to the tool's name and its command / file.
        const step = c.filter((x) => x.type === "tool_use" && x.input).map((x) => x.input.description
          || `${x.name}: ${String(x.input.command || x.input.file_path || x.input.pattern || x.input.description || "").split("\n")[0]}`).pop();
        if (!r.now.said && txt) r.now.said = clip(plain(txt), 400);
        if (!r.now.doing && step) r.now.doing = clip(plain(step), 160);
        if (r.now.said && r.now.doing) break;
      } catch { /* a line cut by the tail */ }
    }
  }
  return r;
}

function report(opts = {}) {
  const o = { ...DEF, ...opts }, now = o.now ? o.now() : Date.now(), today = ymd(now);
  const md = read(o.queue);
  if (md == null) return { error: "Cannot read docs\\OVERNIGHT-QUEUE.md (the hub needs its read grant: scripts\\nightly-fix\\grants.json)." };
  const all = items(section(md, "The queue"));
  const doneMd = read(o.done) || "";
  const doneAll = items(doneMd.split(/\r?\n/));
  const open = all.filter((i) => !i.done).map((i, n) => ({ n: n + 1, title: i.title, group: i.group, model: i.model, head: clip(i.head, 400), ...classify(i, [...all, ...doneAll], today) }));
  const since = ymd(now - 864e5);
  const finished = [...all, ...doneAll].filter((i) => i.done && i.doneOn && i.doneOn >= since)
    .sort((a, b) => (a.doneOn < b.doneOn ? 1 : a.doneOn > b.doneOn ? -1 : 0))
    .map((i) => ({ title: i.title, doneOn: i.doneOn, note: clip((/DONE \d{4}-\d{2}-\d{2}[^)]*/.exec(i.text) || [""])[0].replace(/^DONE \d{4}-\d{2}-\d{2}:?\s*/, ""), 220) }));
  const runner = runnerState(o.logs, now);
  // The runner takes the first item it can; while it is working that is the best guess at "the item now".
  const firstReady = open.find((i) => i.kind === "ready");
  if (runner.state === "working" && (!runner.mode || runner.mode === "queue") && firstReady) runner.item = firstReady.title;
  const notes = morning(md, today);
  const count = (k) => open.filter((i) => i.kind === k).length;
  return {
    at: now, runner, open, finished,
    counts: { open: open.length, ready: count("ready"), you: count("you"), wait: count("wait"), duet: count("duet"), asks: notes.filter((b) => !b.fyi).length },
    morning: notes,
  };
}

module.exports = { report, items, section, classify, morning, runnerState };
