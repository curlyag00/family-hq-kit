// "Every app's electric bill" (2026-12-13, dream r1-07): what each service costs to run, in cents a month. Alex only (Tech page).
//
// scripts\power-sample.ps1 (task PowerSample, every 10 min) appends one line per run to data\power\samples-YYYY-MM.jsonl:
//   { at, interval_s, cpu_pct, cpu: { <group>: cpu seconds used since the last run }, io: { <group>: bytes read+written since }, measured_w? }
// A run that follows a gap (the machine was off, a sample was missed) is written with gap:true and NO per-group numbers; it is skipped
// here, never counted as zero. The UPS reports no watts, so the draw is ESTIMATED from total CPU load on a straight line between the
// idle and full-load figures below; a sample with measured_w (a power-measuring plug, set in data\power-settings.json) uses that instead.
// Cost of a group = its share of the CPU time used x the watts x the hours x Energy's electricity rate. Disk activity is shown, not billed.
"use strict";
const fs = require("fs");
const path = require("path");

// Published Dell HQ PC small-form-factor figures: about 20 W idle, about 65 W flat out. The Tech card names them.
const DEFAULTS = { idle_w: 20, max_w: 65, fallback_cents_per_kwh: 12, top: 10, max_interval_s: 1500 };
const OTHER = "Everything else";
const RUNNER = "Overnight runner";

const estimateW = (cpuPct, o = DEFAULTS) => {
  const p = Math.min(100, Math.max(0, Number(cpuPct) || 0));
  return o.idle_w + (o.max_w - o.idle_w) * (p / 100);
};

// A sample is usable when it is well formed, not after a gap and not too long since the one before.
function usable(s, o = DEFAULTS) {
  if (!s || s.gap || !s.cpu || typeof s.cpu !== "object") return false;
  const iv = Number(s.interval_s);
  return Number.isFinite(iv) && iv > 0 && iv <= o.max_interval_s && Number.isFinite(Date.parse(s.at));
}

const monthOf = (iso) => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Chicago", year: "numeric", month: "2-digit" }).format(new Date(iso));

// samples (any order) -> the month's table
function rollup(samples, { month, centsPerKwh, rateSource = "Energy's latest bill", settings = {} } = {}) {
  const o = { ...DEFAULTS, ...settings };
  const rate = Number.isFinite(centsPerKwh) && centsPerKwh > 0 ? centsPerKwh : o.fallback_cents_per_kwh;
  const groups = new Map();
  const add = (name) => { if (!groups.has(name)) groups.set(name, { name, cpu_s: 0, io_bytes: 0, kwh: 0, cents: 0 }); return groups.get(name); };
  let kwh = 0, hours = 0, used = 0, skipped = 0, measured = 0, wMin = Infinity, wMax = 0;
  for (const s of samples) {
    if (s && Number.isFinite(Date.parse(s.at)) && month && monthOf(s.at) !== month) continue;
    if (!usable(s, o)) { skipped++; continue; }
    const watts = Number.isFinite(s.measured_w) && s.measured_w > 0 ? s.measured_w : estimateW(s.cpu_pct, o);
    if (Number.isFinite(s.measured_w) && s.measured_w > 0) measured++;
    const k = (watts * s.interval_s) / 3600 / 1000;
    used++; kwh += k; hours += s.interval_s / 3600; wMin = Math.min(wMin, watts); wMax = Math.max(wMax, watts);
    const cpu = Object.entries(s.cpu).filter(([, v]) => Number.isFinite(v) && v > 0);
    const total = cpu.reduce((a, [, v]) => a + v, 0);
    if (total > 0) for (const [name, v] of cpu) { const g = add(name); g.cpu_s += v; g.kwh += k * (v / total); }
    else add(OTHER).kwh += k;   // nothing measurable ran: the idle draw goes to everything else
    for (const [name, v] of Object.entries(s.io || {})) if (Number.isFinite(v) && v > 0) add(name).io_bytes += v;
  }
  for (const g of groups.values()) g.cents = g.kwh * rate;
  // the overnight runner is always its own line; the rest are the top N by cost, the tail folds into "Everything else"
  const all = [...groups.values()].sort((a, b) => b.cents - a.cents || a.name.localeCompare(b.name));
  const runner = all.find((g) => g.name === RUNNER);
  const named = all.filter((g) => g.name !== OTHER && g !== runner);
  const keep = named.slice(0, o.top - (runner ? 1 : 0));
  const rest = [...named.slice(keep.length), ...all.filter((g) => g.name === OTHER)];
  const other = { name: OTHER, cpu_s: 0, io_bytes: 0, kwh: 0, cents: 0 };
  for (const g of rest) { other.cpu_s += g.cpu_s; other.io_bytes += g.io_bytes; other.kwh += g.kwh; other.cents += g.cents; }
  const rows = [...keep, ...(runner ? [runner] : [])].sort((a, b) => b.cents - a.cents);
  if (rest.length) rows.push(other);
  const r2 = (x) => Math.round(x * 100) / 100;
  return {
    month, samples: used, skipped, kwh: r2(kwh), total_cents: r2(kwh * rate), cents_per_kwh: rate, rate_source: Number.isFinite(centsPerKwh) && centsPerKwh > 0 ? rateSource : "a fallback of 12 c (no Energy bill read)",
    estimated: measured < used, measured_samples: measured,
    watts: used ? { min: r2(wMin), max: r2(wMax), avg: r2((kwh * 1000) / hours) } : null,
    numbers: { idle_w: o.idle_w, max_w: o.max_w },
    rows: rows.map((g) => ({ name: g.name, cents: r2(g.cents), kwh: Math.round(g.kwh * 1e4) / 1e4, cpu_hours: r2(g.cpu_s / 3600), io_gb: r2(g.io_bytes / 1e9) })),
  };
}

// ---- files
function readSamples(dir, months) {
  const out = [];
  for (const m of months) {
    let text = "";
    try { text = fs.readFileSync(path.join(dir, `samples-${m}.jsonl`), "utf8"); } catch { continue; }
    for (const line of text.split(/\r?\n/)) { if (!line.trim()) continue; try { out.push(JSON.parse(line)); } catch { /* a half-written last line */ } }
  }
  return out;
}
function readSettings(file) { try { return JSON.parse(fs.readFileSync(file, "utf8")) || {}; } catch { return {}; } }

// the last N month keys, newest first, in the house's time zone
function recentMonths(now, n = 6) {
  const out = [];
  for (let k = 0; k < n; k++) { const d = new Date(now); d.setUTCDate(15); d.setUTCMonth(d.getUTCMonth() - k); out.push(monthOf(d.toISOString())); }
  return out;
}

// Energy's newest bill rate (loopback; a request with no X-Forwarded-Prefix is allowed)
async function energyRate(fetchImpl = fetch, base = process.env.ENERGY_URL || "http://127.0.0.1:8832") {
  try {
    const r = await fetchImpl(`${base}/api/bills`, { signal: AbortSignal.timeout(8000) });
    if (!r.ok) return null;
    const j = await r.json();
    const c = ((j.bills || []).find((b) => Number.isFinite(b.cents_per_kwh) && b.cents_per_kwh > 0) || {}).cents_per_kwh;
    return Number.isFinite(c) ? c : null;
  } catch { return null; }
}

module.exports = { DEFAULTS, OTHER, RUNNER, estimateW, usable, rollup, readSamples, readSettings, recentMonths, energyRate, monthOf };
