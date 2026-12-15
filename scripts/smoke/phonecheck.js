#!/usr/bin/env node
/*
 * phonecheck.js - every app's main pages on a phone screen (queue item "Phone-screen checks for every app", 2026-12-11).
 * Boots the smoke test's staging copies (`run.js --serve`: temp data, the real hub, you are Alex, pushes off), opens each app's main pages
 * in headless Chrome at 390x760 light and 360x640 dark, and checks:
 *   - sideways scroll (the page is wider than the screen)
 *   - something cut off at the left or right edge
 *   - something under the bottom bar (.fambar) that a person cannot scroll clear of
 *   - tap targets under 40 px (links inside a sentence are not counted)
 *   - text contrast (axe-core's color-contrast rule when axe-core is installed, else the same WCAG 2 sums done here)
 *   - console errors and uncaught exceptions
 *   - page weight (bytes over the wire) and load time
 * Writes docs/PHONECHECK.md ranked worst first. Each run keeps the last run's scores in the report, so the next run shows before / after per app.
 *
 *   node scripts/smoke/phonecheck.js [--only house,trips] [--pages 4] [--out docs/PHONECHECK.md] [--hub http://127.0.0.1:8899] [--keep-shots dir]
 *     --hub   use a staging hub that is already running (run.js --serve) instead of booting one
 *
 * Needs Chrome or Edge (env CHROME, or the usual install paths), like faceoff-browser.js / share-browser.js: DevTools protocol, no npm packages.
 * axe-core is used if `require.resolve("axe-core")` finds it (env AXE_CORE can point at axe.min.js). Exit 0 when the report was written,
 * 2 when it could not run (no Chrome, staging did not start). Findings never fail the run: they are the report.
 *
 * Out of scope (the queue item): Dashboard (kiosk, its own repo), the TV party pages (Chrome 56), and fixes to Ledger (a branch for Alex).
 */
const fs = require("fs");
const os = require("os");
const net = require("net");
const path = require("path");
const http = require("http");
const { spawn } = require("child_process");

const ROOT = path.resolve(__dirname, "..", "..");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const PROFILES = [
  { name: "390x760 light", width: 390, height: 760, theme: "light" },
  { name: "360x640 dark", width: 360, height: 640, theme: "dark" },
];
const LIMITS = { tapPx: 40, weightBytes: 1.5 * 1024 * 1024, loadMs: 3000 };
// The TV party pages run on the Samsung's Chrome 56 and are checked at TV sizes (Games tv-old-browser test); never on a phone screen here.
const SKIP_PATH = /\/party\/|\/tv(\.html)?(\/|$|\?)|\/pair\.html/;
// Never a "page": API routes, downloads, the hub's own internals.
const NOT_A_PAGE = /\/api\/|\/_hub\/|\/_shared\/|\.(csv|pdf|ics|json|zip|png|jpe?g|webp|svg|txt|xml)(\?|$)/i;
const CHROMES = [
  process.env.CHROME,
  "C:/Program Files/Google/Chrome/Application/chrome.exe", "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "/usr/bin/google-chrome", "/usr/bin/google-chrome-stable", "/usr/bin/chromium", "/usr/bin/chromium-browser",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
].filter(Boolean);

// ---------------------------------------------------------------- pure parts (tested in test/phonecheck.test.js)

/** The apps to check: every hub app with a page, minus the ones not booted. Base-path entries (/scrutiny, /family) are their own app. */
function appsToCheck(registry, { only = [], skip = {} } = {}) {
  return registry
    .filter((a) => !skip[a.key])
    .filter((a) => !only.length || only.includes(a.key))
    .map((a) => ({ key: a.key, name: a.name || a.key, start: a.basePath ? `${a.basePath}/` : `/${a.key}/` }));
}

/** The app's main pages: its start page, then same-app links in the order the page shows them (nav / tabs first), at most `limit`. */
function mainPages(start, hrefs, limit = 4) {
  const out = [start];
  for (const raw of hrefs) {
    if (out.length >= limit) break;
    let p;
    try { const u = new URL(raw, "http://x" + start); if (u.host !== "x") continue; p = u.pathname + (u.search || ""); } catch { continue; }
    if (!p.startsWith(start) || NOT_A_PAGE.test(p) || SKIP_PATH.test(p)) continue;
    if (!out.includes(p)) out.push(p);
  }
  return out.filter((p) => !SKIP_PATH.test(p));
}

/** "rgb(1, 2, 3)" / "rgba(1, 2, 3, 0.5)" / "#abc" -> [r, g, b, a] or null. */
function parseColor(s) {
  if (!s) return null;
  s = String(s).trim();
  let m = s.match(/^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:\s*[,/]\s*([\d.]+%?))?\s*\)$/i);
  if (m) {
    let a = m[4] === undefined ? 1 : m[4].endsWith("%") ? parseFloat(m[4]) / 100 : parseFloat(m[4]);
    return [Number(m[1]), Number(m[2]), Number(m[3]), a];
  }
  m = s.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i);
  if (m) {
    const h = m[1].length === 3 ? m[1].split("").map((c) => c + c).join("") : m[1];
    return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16), 1];
  }
  if (s === "transparent") return [0, 0, 0, 0];
  return null;
}

/** WCAG 2 contrast ratio of two opaque [r, g, b] colours (1 to 21). */
function contrastRatio(fg, bg) {
  const lum = ([r, g, b]) => {
    const c = [r, g, b].map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); });
    return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  };
  const a = lum(fg), b = lum(bg);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

/** A colour with alpha laid over an opaque one. */
function blend(top, under) {
  const a = top[3] === undefined ? 1 : top[3];
  return [0, 1, 2].map((i) => Math.round(top[i] * a + under[i] * (1 - a)));
}

/** Large text (WCAG): 24 px, or 18.66 px bold. Large text needs 3:1, the rest 4.5:1. */
function contrastNeeded(fontPx, weight) {
  return fontPx >= 24 || (fontPx >= 18.66 && Number(weight) >= 700) ? 3 : 4.5;
}

const WEIGHTS = { sideways: 5, cutOff: 3, underBar: 4, smallTaps: 1, contrast: 2, console: 3, heavy: 2, slow: 2 };
const CAPS = { cutOff: 3, smallTaps: 10, contrast: 10, console: 3 };

/** One page in one profile -> a score: bigger is worse. A page that did not load scores 20. */
function scorePage(r) {
  if (r.failed) return 20;
  const n = (k, v) => Math.min(v, CAPS[k] ?? v) * WEIGHTS[k];
  return (r.sideways ? WEIGHTS.sideways : 0) + n("cutOff", r.cutOff.length) + (r.underBar.length ? WEIGHTS.underBar : 0)
    + n("smallTaps", r.smallTaps.length) + n("contrast", r.contrast.length) + n("console", r.console.length)
    + (r.bytes > LIMITS.weightBytes ? WEIGHTS.heavy : 0) + (r.loadMs > LIMITS.loadMs ? WEIGHTS.slow : 0);
}

/** Per app: total score and counts, worst first (ties by name). */
function rank(results) {
  const by = new Map();
  for (const r of results) {
    const e = by.get(r.app) || { app: r.app, name: r.name, score: 0, pages: new Set(), sideways: 0, cutOff: 0, underBar: 0, smallTaps: 0, contrast: 0, console: 0, heavy: 0, slow: 0, failed: 0, rows: [] };
    e.score += scorePage(r);
    e.pages.add(r.path);
    if (r.failed) e.failed++;
    else {
      e.sideways += r.sideways ? 1 : 0; e.cutOff += r.cutOff.length; e.underBar += r.underBar.length ? 1 : 0; e.smallTaps += r.smallTaps.length;
      e.contrast += r.contrast.length; e.console += r.console.length; e.heavy += r.bytes > LIMITS.weightBytes ? 1 : 0; e.slow += r.loadMs > LIMITS.loadMs ? 1 : 0;
    }
    e.rows.push(r);
    by.set(r.app, e);
  }
  return [...by.values()].map((e) => ({ ...e, pages: e.pages.size })).sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));
}

const DATA_MARK = "phonecheck-data";

/** The scores a report carries for the next run's "before" column. */
function previousScores(md) {
  const m = String(md || "").match(new RegExp(`<!-- ${DATA_MARK} (\\{.*?\\}) -->`));
  if (!m) return {};
  try { return JSON.parse(m[1]).scores || {}; } catch { return {}; }
}

const kb = (b) => `${Math.round(b / 1024)} KB`;
const list = (xs, max = 5) => xs.slice(0, max).join("; ") + (xs.length > max ? `; and ${xs.length - max} more` : "");

function findingLines(r) {
  if (r.failed) return [`did not load: ${r.failed}`];
  const out = [];
  if (r.sideways) out.push(`scrolls sideways: the page is ${r.sideways} px wide on a ${r.width} px screen`);
  if (r.cutOff.length) out.push(`cut off at the edge: ${list(r.cutOff)}`);
  if (r.underBar.length) out.push(`under the bottom bar after scrolling to the end: ${list(r.underBar)}`);
  if (r.smallTaps.length) out.push(`${r.smallTaps.length} tap target${r.smallTaps.length > 1 ? "s" : ""} under ${LIMITS.tapPx} px: ${list(r.smallTaps)}`);
  if (r.contrast.length) out.push(`${r.contrast.length} low-contrast text${r.contrast.length > 1 ? "s" : ""}: ${list(r.contrast)}`);
  if (r.console.length) out.push(`console errors: ${list(r.console, 3)}`);
  if (r.bytes > LIMITS.weightBytes) out.push(`heavy: ${kb(r.bytes)}`);
  if (r.loadMs > LIMITS.loadMs) out.push(`slow: loaded in ${(r.loadMs / 1000).toFixed(1)} s`);
  return out;
}

/** The markdown report: summary worst first with before / after, then each app's findings, then the scores for the next run. */
function report(results, { previous = {}, at = new Date().toISOString(), contrastBy = "built-in WCAG check", notes = [] } = {}) {
  const ranked = rank(results);
  const lines = [
    "# Phone-screen check",
    "",
    `Written by \`node scripts/smoke/phonecheck.js\` on ${at.slice(0, 16).replace("T", " ")} UTC, on the smoke test's staging copies (temp data, you are Alex).`,
    `Screens: ${PROFILES.map((p) => p.name).join(", ")}. Tap targets under ${LIMITS.tapPx} px, contrast by ${contrastBy}, heavy over ${kb(LIMITS.weightBytes)}, slow over ${LIMITS.loadMs / 1000} s.`,
    "Score: bigger is worse (sideways scroll 5, under the bottom bar 4, each cut-off or console error 3, each low-contrast text 2, each small tap target 1; a page that did not load 20). Before is the last run's score.",
    ...notes.map((n) => `\n${n}`),
    "",
    "## Worst first",
    "",
    "| App | Score | Before | Pages | Sideways | Cut off | Bottom bar | Small taps | Contrast | Console | Heavy | Slow |",
    "|---|---|---|---|---|---|---|---|---|---|---|---|",
  ];
  for (const e of ranked) {
    const before = previous[e.app] === undefined ? "new" : String(previous[e.app]);
    lines.push(`| ${e.name} | ${e.score} | ${before} | ${e.pages}${e.failed ? ` (${e.failed} failed)` : ""} | ${e.sideways} | ${e.cutOff} | ${e.underBar} | ${e.smallTaps} | ${e.contrast} | ${e.console} | ${e.heavy} | ${e.slow} |`);
  }
  const gone = Object.keys(previous).filter((k) => !ranked.some((e) => e.app === k));
  if (gone.length) lines.push("", `Not checked this run (last score in brackets): ${gone.map((k) => `${k} (${previous[k]})`).join(", ")}.`);
  for (const e of ranked) {
    lines.push("", `## ${e.name}`, "");
    const bad = e.rows.filter((r) => findingLines(r).length);
    if (!bad.length) { lines.push("Nothing found."); continue; }
    for (const r of bad) {
      const f = findingLines(r);
      lines.push(`- \`${r.path}\` at ${r.profile}${r.failed ? "" : ` (${kb(r.bytes)}, ${(r.loadMs / 1000).toFixed(1)} s)`}: ${f.join(". ")}.`);
    }
  }
  const scores = Object.fromEntries(ranked.map((e) => [e.app, e.score]));
  lines.push("", `<!-- ${DATA_MARK} ${JSON.stringify({ at, scores })} -->`, "");
  return lines.join("\n");
}

// ---------------------------------------------------------------- the in-page probe (runs in Chrome; no closures over Node)

/* eslint-disable no-undef */
function probe(tapPx, useBuiltInContrast) {
  const W = document.documentElement.clientWidth;
  // inside a closed <details> (not its summary): Chrome still gives the rows a box, but nobody can see them until it is opened (2026-12-11: the
  // House / Aquarium / Turf "under the bottom bar" finds were all folded rows)
  const folded = (el) => { const d = el.closest("details:not([open])"); if (!d) return false; const sm = d.querySelector(":scope > summary"); return !(sm && sm.contains(el)) || folded(d.parentElement || document.body); };
  const vis = (el) => { if (el !== document.body && folded(el)) return false; const s = getComputedStyle(el); if (s.visibility === "hidden" || s.display === "none" || Number(s.opacity) === 0) return false; const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
  const label = (el) => {
    const t = (el.getAttribute("aria-label") || el.innerText || el.value || el.getAttribute("title") || el.getAttribute("alt") || "").trim().replace(/\s+/g, " ").slice(0, 40);
    const id = el.id ? `#${el.id}` : el.classList.length ? `.${[...el.classList].slice(0, 2).join(".")}` : "";
    return `${el.tagName.toLowerCase()}${id}${t ? ` "${t}"` : ""}`;
  };
  const inBar = (el) => !!el.closest(".fambar, .famnav-wrap, .famsheet");
  const out = { sideways: 0, cutOff: [], underBar: [], smallTaps: [], contrast: [] };

  // sideways scroll: anything wider than the screen that the page lets you scroll to
  const sw = Math.max(document.documentElement.scrollWidth, document.body ? document.body.scrollWidth : 0);
  if (sw > W + 1) out.sideways = sw;

  const all = [...document.querySelectorAll("body *")].filter((el) => !["SCRIPT", "STYLE", "TEMPLATE", "svg", "path", "use", "BR"].includes(el.tagName));
  // cut off: a visible leaf box (or a control) poking past the left or right edge, not inside something that scrolls sideways on purpose
  const scrollsX = (el) => { for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) { const s = getComputedStyle(p); if (/(auto|scroll)/.test(s.overflowX) && p.scrollWidth > p.clientWidth) return true; } return false; };
  for (const el of all) {
    if (out.cutOff.length >= 20) break;
    if (inBar(el) || !vis(el)) continue;
    const leaf = !el.children.length || /^(A|BUTTON|INPUT|SELECT|TEXTAREA|IMG|CANVAS|TABLE)$/.test(el.tagName);
    if (!leaf) continue;
    const r = el.getBoundingClientRect();
    if ((r.right > W + 1 || r.left < -1) && !scrollsX(el)) out.cutOff.push(`${label(el)} (${Math.round(r.left)} to ${Math.round(r.right)} px)`);
  }

  // tap targets: links, buttons and controls a finger has to hit; a link inside a sentence is exempt (WCAG 2.5.8)
  const taps = document.querySelectorAll("a[href], button, input:not([type=hidden]), select, textarea, [role=button], [role=tab], [role=link], [onclick], summary");
  for (const el of taps) {
    if (!vis(el) || el.disabled) continue;
    const r = el.getBoundingClientRect();
    if (r.width >= tapPx && r.height >= tapPx) continue;
    // shared/family.css grows small controls with an absolutely placed ::after (inset: -5px -2px): that is the real tap area
    const pc = getComputedStyle(el, "::after");
    if (pc.content !== "none" && pc.position === "absolute") {
      const grow = (v) => { const n = parseFloat(v); return isNaN(n) ? 0 : -n; };
      const w = r.width + Math.max(0, grow(pc.left)) + Math.max(0, grow(pc.right));
      const h = r.height + Math.max(0, grow(pc.top)) + Math.max(0, grow(pc.bottom));
      if (w >= tapPx && h >= tapPx) continue;
    }
    if (el.tagName === "A" && getComputedStyle(el).display === "inline" && el.parentElement && el.parentElement.innerText.trim().length > el.innerText.trim().length + 10) continue;
    if ((el.type === "checkbox" || el.type === "radio") && el.closest("label")) { const l = el.closest("label").getBoundingClientRect(); if (l.width >= tapPx && l.height >= tapPx) continue; }
    out.smallTaps.push(`${label(el)} ${Math.round(r.width)}x${Math.round(r.height)}`);
  }

  // contrast: each element with its own text, its colour against the first opaque background behind it
  if (useBuiltInContrast) {
    const seen = new Set();
    for (const el of all) {
      if (out.contrast.length >= 30) break;
      const own = [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim());
      if (!own || !vis(el)) continue;
      const s = getComputedStyle(el);
      const fg = parseColor(s.color);
      if (!fg) continue;
      let bg = null, img = false;
      const layers = [];
      for (let p = el; p; p = p.parentElement) {
        const ps = getComputedStyle(p);
        if (ps.backgroundImage && ps.backgroundImage !== "none") { img = true; break; }
        const c = parseColor(ps.backgroundColor);
        if (c && c[3] > 0) { layers.push(c); if (c[3] >= 1) { bg = c; break; } }
      }
      if (img) continue;   // text on a picture or gradient: not judged (axe calls it "needs review" too)
      let under = bg || [255, 255, 255, 1];
      for (let i = layers.length - (bg ? 2 : 1); i >= 0; i--) under = [...blend(layers[i], under), 1];
      const fgOpaque = blend(fg, under);
      const ratio = contrastRatio(fgOpaque, under);
      const need = contrastNeeded(parseFloat(s.fontSize), s.fontWeight);
      if (ratio + 0.005 < need) {
        const key = `${s.color}|${under.join(",")}|${label(el)}`;
        if (!seen.has(key)) { seen.add(key); out.contrast.push(`${label(el)} ${ratio.toFixed(2)}:1 (needs ${need}:1)`); }
      }
    }
  }

  // the bottom bar: scroll to the very end, then anything a person would want to read or tap that is still behind the bar
  const bar = document.querySelector(".fambar");
  if (bar && vis(bar)) {
    window.scrollTo({ top: document.documentElement.scrollHeight, behavior: "instant" }); // smooth scrolling would still be moving when we measure
    const b = bar.getBoundingClientRect();
    for (const el of all) {
      if (out.underBar.length >= 10) break;
      if (inBar(el) || !vis(el)) continue;
      const s = getComputedStyle(el);
      if (s.position === "fixed" && !el.closest("[aria-modal=true], dialog")) { /* fixed things are checked by their own rect below */ }
      const own = [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim()) || /^(A|BUTTON|INPUT|SELECT|TEXTAREA|IMG)$/.test(el.tagName);
      if (!own) continue;
      const r = el.getBoundingClientRect();
      if (r.bottom > b.top + 2 && r.top < b.bottom) {
        const hit = document.elementFromPoint(Math.min(Math.max(r.left + r.width / 2, 1), W - 1), Math.min(r.bottom - 2, b.bottom - 1));
        if (hit && (hit === bar || bar.contains(hit))) out.underBar.push(label(el));
      }
    }
    window.scrollTo({ top: 0, behavior: "instant" });
  }
  return out;
}
/* eslint-enable no-undef */

/** The probe as a self-contained expression: the colour sums go in with it. */
function probeSource(useBuiltInContrast) {
  return `(() => { ${parseColor.toString()} ${contrastRatio.toString()} ${blend.toString()} ${contrastNeeded.toString()} return (${probe.toString()})(${LIMITS.tapPx}, ${useBuiltInContrast ? "true" : "false"}); })()`;
}

// ---------------------------------------------------------------- Chrome over the DevTools protocol

function findChrome() {
  return CHROMES.find((c) => { try { return fs.existsSync(c); } catch { return false; } }) || null;
}

function findAxe() {
  if (process.env.AXE_CORE && fs.existsSync(process.env.AXE_CORE)) return process.env.AXE_CORE;
  try { return require.resolve("axe-core/axe.min.js"); } catch { return null; }
}

const freePort = () => new Promise((res) => { const s = net.createServer().listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => res(p)); }); });

async function chrome(exe) {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "phonecheck-chrome-"));
  const port = await freePort();
  const proc = spawn(exe, [`--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, "--headless=new", "--no-first-run", "--no-default-browser-check",
    "--disable-gpu", "--mute-audio", "--hide-scrollbars", "about:blank"], { stdio: "ignore" });
  let wsUrl;
  for (let i = 0; i < 80 && !wsUrl; i++) { await sleep(250); try { wsUrl = (await (await fetch(`http://127.0.0.1:${port}/json/version`)).json()).webSocketDebuggerUrl; } catch { /* not up yet */ } }
  if (!wsUrl) { proc.kill(); throw new Error("Chrome did not start"); }
  const ws = new WebSocket(wsUrl);
  await new Promise((r, j) => { ws.addEventListener("open", r, { once: true }); ws.addEventListener("error", () => j(new Error("CDP socket")), { once: true }); });
  let seq = 0;
  const pending = new Map();
  const listeners = new Set();
  ws.addEventListener("message", (ev) => {
    const m = JSON.parse(ev.data);
    if (m.id && pending.has(m.id)) { const p = pending.get(m.id); pending.delete(m.id); m.error ? p.rej(new Error(m.error.message)) : p.res(m.result); }
    else if (m.method) for (const l of listeners) l(m);
  });
  const send = (method, params = {}, sessionId) => new Promise((res, rej) => { const id = ++seq; pending.set(id, { res, rej }); ws.send(JSON.stringify({ id, method, params, sessionId })); });
  const close = async () => { try { ws.close(); } catch { /* gone */ } try { proc.kill(); } catch { /* gone */ } await sleep(300); try { fs.rmSync(profile, { recursive: true, force: true }); } catch { /* locked */ } };
  return { send, on: (f) => { listeners.add(f); return () => listeners.delete(f); }, close };
}

/** Open one page in one profile and measure it. */
async function measure(cdp, hubUrl, pagePath, profile, { axeSource, shotDir } = {}) {
  const { browserContextId } = await cdp.send("Target.createBrowserContext");
  const { targetId } = await cdp.send("Target.createTarget", { url: "about:blank", browserContextId });
  const { sessionId: s } = await cdp.send("Target.attachToTarget", { targetId, flatten: true });
  const consoleErrors = [];
  const sizes = new Map();
  let loaded = null;
  const off = cdp.on((m) => {
    if (m.sessionId !== s) return;
    if (m.method === "Runtime.exceptionThrown") consoleErrors.push((m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text || "exception").split("\n")[0].slice(0, 160));
    if (m.method === "Runtime.consoleAPICalled" && m.params.type === "error") consoleErrors.push(m.params.args.map((a) => a.value ?? a.description ?? "").join(" ").slice(0, 160));
    if (m.method === "Log.entryAdded" && m.params.entry.level === "error") consoleErrors.push(`${m.params.entry.text}${m.params.entry.url ? ` (${m.params.entry.url.replace(hubUrl, "")})` : ""}`.slice(0, 160));
    if (m.method === "Network.loadingFinished") sizes.set(m.params.requestId, m.params.encodedDataLength);
    if (m.method === "Page.loadEventFired") loaded = Date.now();
  });
  const result = { path: pagePath, profile: profile.name, width: profile.width, sideways: 0, cutOff: [], underBar: [], smallTaps: [], contrast: [], console: consoleErrors, bytes: 0, loadMs: 0 };
  try {
    for (const d of ["Page.enable", "Runtime.enable", "Log.enable", "Network.enable"]) await cdp.send(d, {}, s);
    await cdp.send("Emulation.setDeviceMetricsOverride", { width: profile.width, height: profile.height, deviceScaleFactor: 3, mobile: true }, s);
    await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 }, s);
    await cdp.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: profile.theme }] }, s);
    // theme.js reads localStorage "parker-theme" first: set it before any page script runs
    await cdp.send("Page.addScriptToEvaluateOnNewDocument", { source: `try { localStorage.setItem("parker-theme", ${JSON.stringify(profile.theme)}); } catch (e) {}` }, s);
    const t0 = Date.now();
    const nav = await cdp.send("Page.navigate", { url: hubUrl + pagePath }, s);
    if (nav.errorText) { result.failed = nav.errorText; return result; }
    for (let i = 0; i < 120 && !loaded; i++) await sleep(100);
    if (!loaded) { result.failed = "no load event in 12 s"; return result; }
    result.loadMs = loaded - t0;
    await sleep(800);   // let the app fetch and draw its data
    const status = await cdp.send("Runtime.evaluate", { expression: "document.title + '|' + (document.body ? document.body.innerText.length : 0)", returnByValue: true }, s);
    if (/^(403|404|502)\b/.test(status.result.value || "")) { result.failed = status.result.value.split("|")[0]; return result; }
    const r = await cdp.send("Runtime.evaluate", { expression: probeSource(!axeSource), returnByValue: true, awaitPromise: true }, s);
    if (r.exceptionDetails) { result.failed = `probe: ${r.exceptionDetails.text}`; return result; }
    Object.assign(result, r.result.value, { console: consoleErrors });
    if (axeSource) {
      await cdp.send("Runtime.evaluate", { expression: axeSource }, s);
      const a = await cdp.send("Runtime.evaluate", {
        expression: `axe.run(document, { runOnly: ["color-contrast"], resultTypes: ["violations"] }).then((r) => r.violations.flatMap((v) => v.nodes.map((n) => (n.target.join(" ") + " " + (n.any[0] && n.any[0].data ? n.any[0].data.contrastRatio + ":1 (needs " + n.any[0].data.expectedContrastRatio + ")" : "")).trim())).slice(0, 30))`,
        awaitPromise: true, returnByValue: true,
      }, s);
      result.contrast = (a.result && a.result.value) || [];
    }
    if (shotDir) {
      const shot = await cdp.send("Page.captureScreenshot", { format: "png" }, s);
      fs.mkdirSync(shotDir, { recursive: true });
      fs.writeFileSync(path.join(shotDir, `${pagePath.replace(/[^\w]+/g, "_")}-${profile.width}.png`), Buffer.from(shot.data, "base64"));
    }
    result.bytes = [...sizes.values()].reduce((a, b) => a + b, 0);
    return result;
  } catch (e) {
    result.failed = e.message;
    return result;
  } finally {
    off();
    try { await cdp.send("Target.closeTarget", { targetId }); await cdp.send("Target.disposeBrowserContext", { browserContextId }); } catch { /* gone */ }
  }
}

/** Same-app links on the start page, in page order (the app's own nav and tabs come first; the family bar is left out). */
async function linksOn(cdp, hubUrl, start) {
  const { browserContextId } = await cdp.send("Target.createBrowserContext");
  const { targetId } = await cdp.send("Target.createTarget", { url: hubUrl + start, browserContextId });
  const { sessionId: s } = await cdp.send("Target.attachToTarget", { targetId, flatten: true });
  try {
    await sleep(1500);
    const r = await cdp.send("Runtime.evaluate", {
      expression: `[...document.querySelectorAll("a[href]")].filter((a) => !a.closest(".fambar, .famnav-wrap, .famsheet")).map((a) => a.getAttribute("href"))`,
      returnByValue: true,
    }, s);
    return (r.result && r.result.value) || [];
  } catch { return []; } finally {
    try { await cdp.send("Target.closeTarget", { targetId }); await cdp.send("Target.disposeBrowserContext", { browserContextId }); } catch { /* gone */ }
  }
}

// ---------------------------------------------------------------- staging

function getStatus(url) {
  return new Promise((res) => {
    const r = http.get(url, { timeout: 3000 }, (x) => { x.resume(); res(x.statusCode); });
    r.on("error", () => res(0)); r.on("timeout", () => { r.destroy(); res(0); });
  });
}

async function bootStaging(only) {
  const port = await freePort();
  const args = [path.join(__dirname, "run.js"), "--serve", "--port", String(port)];
  if (only.length) args.push("--only", only.join(","));
  const child = spawn(process.execPath, args, { cwd: ROOT, stdio: ["ignore", "pipe", "pipe"] });
  let log = "";
  child.stdout.on("data", (d) => { log = (log + d).slice(-4000); });
  child.stderr.on("data", (d) => { log = (log + d).slice(-4000); });
  let code;
  child.on("exit", (c) => { code = c; });
  const url = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 1200; i++) {   // first run installs modules (npm ci) and boots every app: up to ~5 minutes
    if (code !== undefined) throw new Error(`staging exited (${code}): ${log.slice(-400)}`);
    if (/STAGING:/.test(log) && (await getStatus(url + "/healthz")) === 200) break;
    await sleep(250);
  }
  if (!/STAGING:/.test(log)) { child.kill("SIGTERM"); throw new Error(`staging did not start: ${log.slice(-400)}`); }
  const booted = Number((log.match(/STAGING: (\d+) apps/) || [])[1] || 0);
  const stop = async () => { child.kill("SIGTERM"); for (let i = 0; i < 40 && code === undefined; i++) await sleep(250); if (code === undefined) child.kill("SIGKILL"); };
  return { url, booted, log, stop };
}

// ---------------------------------------------------------------- main

async function main(argv) {
  const opt = (n, d) => (argv.includes(n) ? argv[argv.indexOf(n) + 1] : d);
  const only = (opt("--only", "") || "").split(",").filter(Boolean);
  const perApp = Number(opt("--pages", 4)) || 4;
  const outFile = path.resolve(ROOT, opt("--out", "docs/PHONECHECK.md"));
  const shotDir = opt("--keep-shots", null);

  const exe = findChrome();
  if (!exe) {
    console.error("phonecheck: no Chrome or Edge found (set CHROME to its path). Nothing was booted or written.");
    return 2;
  }
  const axePath = findAxe();
  const axeSource = axePath ? fs.readFileSync(axePath, "utf8") : null;
  const lib = require("./lib");
  const registry = require(path.join(ROOT, "Hub", "src", "apps.js"));

  let staging = null;
  let hubUrl = opt("--hub", null);
  const notes = [];
  if (!hubUrl) {
    try { staging = await bootStaging(only); } catch (e) { console.error(`phonecheck: ${e.message}`); return 2; }
    hubUrl = staging.url;
  }
  let cdp;
  const results = [];
  try {
    cdp = await chrome(exe);
    const apps = appsToCheck(registry, { only, skip: lib.SKIP });
    for (const app of apps) {
      const status = await getStatus(hubUrl + app.start);
      if (status !== 200 && status !== 302) { notes.push(`${app.name} was not checked: its start page answered ${status || "nothing"} (not booted here, e.g. a Python app with no .venv).`); continue; }
      const pages = mainPages(app.start, await linksOn(cdp, hubUrl, app.start), perApp);
      for (const p of pages) {
        for (const prof of PROFILES) {
          const r = await measure(cdp, hubUrl, p, prof, { axeSource, shotDir: shotDir && path.resolve(shotDir, app.key) });
          results.push({ app: app.key, name: app.name, ...r });
          process.stdout.write(`${r.failed ? "FAIL" : String(scorePage(r)).padStart(4)} ${p} ${prof.name}\n`);
        }
      }
    }
  } catch (e) {
    console.error(`phonecheck: ${e.message}`);
    return 2;
  } finally {
    if (cdp) await cdp.close();
    if (staging) await staging.stop();
  }
  const previous = fs.existsSync(outFile) ? previousScores(fs.readFileSync(outFile, "utf8")) : {};
  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  fs.writeFileSync(outFile, report(results, { previous, contrastBy: axeSource ? "axe-core (color-contrast)" : "the built-in WCAG 2 check", notes }));
  const ranked = rank(results);
  console.log(`\nphonecheck: ${results.length} page views in ${ranked.length} apps; worst: ${ranked.slice(0, 5).map((e) => `${e.name} ${e.score}`).join(", ") || "none"}`);
  console.log(`report: ${path.relative(ROOT, outFile)}`);
  return 0;
}

module.exports = { appsToCheck, mainPages, parseColor, contrastRatio, blend, contrastNeeded, scorePage, rank, previousScores, report, findingLines, probeSource, findChrome, bootStaging, PROFILES, LIMITS, SKIP_PATH };

if (require.main === module) main(process.argv.slice(2)).then((c) => process.exit(c), (e) => { console.error(e); process.exit(2); });
