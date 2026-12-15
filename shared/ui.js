/*
 * ui.js - small shared behaviours for the family apps (2026-10-18, design audit). No dependencies.
 *   <script src="_shared/ui.js" defer></script>      then  familyUI.toast("Saved")
 *
 * Before v2, toast() was written 10 times, two-tap delete 8 times, the sheet 6 times, and every app
 * showed load failures its own way (one crashed, one showed nothing). These are the one copy.
 *
 *   familyUI.toast(msg, { undo: fn, ms: 4000, tone: "bad" })
 *   familyUI.twoTap(button, fn, { armedLabel: "Tap again to delete", ms: 3000 })
 *   familyUI.loading(el, rows = 3)                     skeleton rows
 *   familyUI.error(el, err, retry, { title })          plain-language failure + Retry
 *   familyUI.empty(el, html, { label, onClick })       "nothing here" (+ one optional action)
 *   await familyUI.confirm("Delete X?", { confirmLabel: "Delete", danger: true })   modal Cancel / Delete (HB2-7)
 *   familyUI.quickDates(dateInput)                      adds Today / Tomorrow buttons beside a date input
 *   familyUI.sheet.open(dialog) / .close(dialog)       <dialog class="sheet">, closes on backdrop tap
 *   familyUI.load(el, fetcher, render, { rows, title }) loading -> render(data) | error with Retry
 *   familyUI.esc(text)
 *   await familyUI.cheers()                            a kid's unseen "well done" toasts from the hub, each shown once (kids loop)
 *   familyUI.themeButton()                             the light/dark switch (see theme.js)
 */
(function () {
  "use strict";
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

  // ---- toast: one element per page, reused
  let toastEl, toastTimer;
  function toast(msg, opts = {}) {
    if (!toastEl) {
      toastEl = document.createElement("div");
      toastEl.className = "toast"; toastEl.setAttribute("role", "status"); toastEl.setAttribute("aria-live", "polite");
      document.body.appendChild(toastEl);
    }
    clearTimeout(toastTimer);
    toastEl.classList.toggle("bad", opts.tone === "bad");
    toastEl.classList.toggle("cheer", opts.tone === "cheer");
    toastEl.textContent = msg;
    if (opts.undo) {
      const b = document.createElement("button");
      b.type = "button"; b.textContent = opts.undoLabel || "Undo";
      b.onclick = () => { hide(); opts.undo(); };
      toastEl.appendChild(b);
    }
    toastEl.classList.add("show");
    const hide = () => toastEl.classList.remove("show");
    toastTimer = setTimeout(hide, opts.ms || (opts.undo ? 6000 : 3000));
  }

  // ---- two-tap: first tap arms (red, new label), second within ms runs fn. No confirm() dialogs.
  function twoTap(btn, fn, opts = {}) {
    const ms = opts.ms || 3000, label = btn.textContent, armedLabel = opts.armedLabel || "Tap again to confirm";
    let timer = null;
    btn.addEventListener("click", (e) => {
      if (!btn.classList.contains("armed")) {
        e.preventDefault();
        btn.classList.add("armed"); btn.textContent = armedLabel;
        timer = setTimeout(() => { btn.classList.remove("armed"); btn.textContent = label; }, ms);
        return;
      }
      clearTimeout(timer); btn.classList.remove("armed"); btn.textContent = label;
      fn(e);
    });
  }

  // ---- states
  function loading(el, rows = 3) {
    el.innerHTML = `<div class="skel-rows" aria-busy="true" aria-label="Loading">${'<div class="skel"></div>'.repeat(rows)}</div>`;
  }
  function plain(err) {
    const m = String((err && err.message) || err || "");
    if (/failed to fetch|networkerror|load failed/i.test(m)) return "Can't reach the server. Check the connection and try again.";
    if (/\b(401|403)\b/.test(m)) return "You're signed out. Reload the page to sign in again.";
    if (/\b5\d\d\b|server error/i.test(m)) return "The server had a problem. It usually clears up in a minute.";
    return "Something went wrong loading this.";
  }
  function error(el, err, retry, opts = {}) {
    const detail = String((err && err.message) || err || "").slice(0, 160);
    el.innerHTML = `<div class="state-error" role="alert"><div class="title">${esc(opts.title || "Couldn't load this")}</div>` +
      `<p>${esc(opts.message || plain(err))}</p>${detail ? `<div class="detail">${esc(detail)}</div>` : ""}` +
      (retry ? `<button type="button" class="btn small">Try again</button>` : "") + `</div>`;
    if (retry) el.querySelector(".state-error .btn").onclick = () => retry();
  }
  function empty(el, html, opts = {}) {
    el.innerHTML = `<div class="empty">${html}${opts.label ? `<div><button type="button" class="btn small primary">${esc(opts.label)}</button></div>` : ""}</div>`;
    if (opts.label && opts.onClick) el.querySelector(".empty .btn").onclick = opts.onClick;
  }
  async function load(el, fetcher, render, opts = {}) {
    loading(el, opts.rows);
    try { render(await fetcher()); }
    catch (e) { error(el, e, () => load(el, fetcher, render, opts), { title: opts.title }); }
  }

  // ---- sheet
  const sheet = {
    open(d) {
      if (!d.dataset.familyWired) {
        d.dataset.familyWired = "1";
        d.addEventListener("click", (e) => { if (e.target === d) sheet.close(d); }); // backdrop tap
      }
      if (!d.open) d.showModal();
    },
    close(d) { if (d && d.open) d.close(); },
  };

  // HB2-7: a modal "Delete X?  Cancel / Delete" on a <dialog class="sheet">. Resolves true on the confirm button, false on Cancel, Escape or a backdrop tap.
  //   if (await familyUI.confirm("Delete the oven?", { confirmLabel: "Delete", danger: true })) ...
  // Built from text nodes only (the message is never parsed as HTML). Use twoTap for a quick in-place delete; confirm when there is something to explain.
  function confirm(message, opts = {}) {
    return new Promise((resolve) => {
      const d = document.createElement("dialog"); d.className = "sheet";
      d.setAttribute("aria-label", opts.title || "Please confirm");
      const inner = document.createElement("div"); inner.className = "sheet-inner";
      const head = document.createElement("div"); head.className = "sheet-head";
      const h = document.createElement("h2"); h.textContent = opts.title || String(message); head.appendChild(h); inner.appendChild(head);
      if (opts.title) { const p = document.createElement("p"); p.textContent = String(message); inner.appendChild(p); }
      const row = document.createElement("div"); row.style.cssText = "display:flex;gap:10px;justify-content:flex-end;padding-top:12px;flex-wrap:wrap";
      const no = document.createElement("button"); no.type = "button"; no.className = "btn"; no.textContent = opts.cancelLabel || "Cancel";
      const yes = document.createElement("button"); yes.type = "button"; yes.className = "btn " + (opts.danger ? "danger armed" : "primary"); yes.textContent = opts.confirmLabel || "OK";
      row.appendChild(no); row.appendChild(yes); inner.appendChild(row); d.appendChild(inner);
      let answer = false;
      yes.addEventListener("click", () => { answer = true; sheet.close(d); });
      no.addEventListener("click", () => sheet.close(d));
      d.addEventListener("close", () => { if (d.remove) d.remove(); resolve(answer); });
      document.body.appendChild(d);
      sheet.open(d);
      (opts.danger ? no : yes).focus && (opts.danger ? no : yes).focus();       // a danger prompt starts on Cancel
    });
  }

  // HB2-7: "Today" / "Tomorrow" buttons next to a date input (type=date). Sets the local date and fires input + change. Returns the row it added.
  function quickDates(input, opts = {}) {
    const iso = (offset) => { const t = new Date(Date.now() + offset * 864e5); return `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, "0")}-${String(t.getDate()).padStart(2, "0")}`; };
    const row = document.createElement("span"); row.className = "quick-dates"; row.style.cssText = "display:inline-flex;gap:6px;margin-left:6px";
    for (const [label, off] of [[opts.todayLabel || "Today", 0], [opts.tomorrowLabel || "Tomorrow", 1]]) {
      const b = document.createElement("button"); b.type = "button"; b.className = "btn small"; b.textContent = label;
      b.addEventListener("click", () => { input.value = iso(off); for (const t of ["input", "change"]) input.dispatchEvent(new Event(t, { bubbles: true })); });
      row.appendChild(b);
    }
    if (input.parentNode) input.parentNode.insertBefore(row, input.nextSibling);
    return row;
  }

  // Link that opens Google Calendar's own "new event" form, filled in; the person picks the calendar there.
  // date = "YYYY-MM-DD" (all-day event) or omitted (Google then starts from now).
  function calUrl({ title, date, details }) {
    const q = new URLSearchParams({ action: "TEMPLATE", text: title || "" });
    if (details) q.set("details", details);
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(date || "");
    if (m) {
      const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3] + 1)).toISOString().slice(0, 10).replace(/-/g, "");
      q.set("dates", `${m[1]}${m[2]}${m[3]}/${d}`);
    }
    return "https://calendar.google.com/calendar/render?" + q;
  }

  // ---- refresh on resume (I2-4, 2026-11-12): a PWA brought back to the front (or back online) after minHiddenMs calls fn,
  // so it never shows hours-old data. Never while a sheet / dialog is open or a field has focus (it would wipe what the person
  // is typing): it waits, checking every 3 s, and runs once they are done. Returns a function that switches it off.
  function busy() {
    if (document.querySelector("dialog[open]")) return true;
    const a = document.activeElement;
    return !!(a && (a.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName)));
  }
  function onResume(fn, opts = {}) {
    const minHidden = opts.minHiddenMs ?? 30000;
    let hiddenAt = document.hidden ? Date.now() : null, waiting = null, running = false;
    const run = () => {
      if (waiting) { clearInterval(waiting); waiting = null; }
      if (document.hidden || running) return;
      if (busy()) { waiting = setInterval(() => { if (!busy() && !document.hidden) run(); }, 3000); return; }
      running = true;
      Promise.resolve().then(fn).catch(() => {}).finally(() => { running = false; });
    };
    const onVis = () => {
      if (document.hidden) { hiddenAt = Date.now(); return; }
      if (hiddenAt != null && Date.now() - hiddenAt >= minHidden) run();
      hiddenAt = null;
    };
    const onShow = (e) => { if (e.persisted) run(); };   // restored from the back/forward cache
    document.addEventListener("visibilitychange", onVis);
    window.addEventListener("pageshow", onShow);
    window.addEventListener("online", run);
    return () => { document.removeEventListener("visibilitychange", onVis); window.removeEventListener("pageshow", onShow); window.removeEventListener("online", run); if (waiting) clearInterval(waiting); };
  }

  // I2-6 (2026-11-13): a CSV from rows (arrays of cells) and a download helper. Cells are quoted per RFC 4180 and a cell that starts with = + - @ gets a leading
  // apostrophe, so a spreadsheet never runs text from a note as a formula (plain negative numbers are left alone). download() makes a Blob link and clicks it
  // (UTF-8 with a BOM so Excel reads accents).
  function csv(rows) {
    const cell = (v) => {
      let s = v == null ? "" : String(v);
      if (/^[=+\-@\t\r]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s)) s = "'" + s;
      return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
    };
    return rows.map((r) => r.map(cell).join(",")).join("\r\n") + "\r\n";
  }
  function download(filename, text, type) {
    const blob = new Blob(["﻿", text], { type: type || "text/csv;charset=utf-8" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob); a.download = filename;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  }


  // Jump bar (2026-11-14, Alex: buttons that take you to the sections of a long single page, Media and Tech): the standard Picks tab bar
  // (.subtabs.icons), pinned under the family bar, one tile per section; tap = scroll to it, the tile for the section you are in is highlighted.
  // A tile gets a red badge (problems, .dot.bad) or an amber one (warnings, .dot.warn and "can't read" lines) counted from the section itself,
  // plus any items[].bad / .warn the page adds. Call it again after every redraw (the page refreshes itself): it keeps one bar.
  //   familyUI.jumpBar([{ el: sectionElement, icon: "💾", label: "Storage", warn: 0, bad: 0 }, ...])
  function jumpBar(items) {
    const list = items.filter((i) => i && i.el);
    let nav = document.getElementById("jumpbar");
    if (!list.length) { if (nav) nav.remove(); return; }
    if (!nav) {
      nav = document.createElement("nav");
      nav.id = "jumpbar"; nav.className = "subtabs icons"; nav.setAttribute("aria-label", "Sections on this page");
      const wrap = document.querySelector(".wrap");
      document.body.insertBefore(nav, wrap || document.body.firstChild);
      nav.addEventListener("click", (e) => {
        const a = e.target.closest("a[data-jump]"); if (!a) return;
        e.preventDefault();
        const el = document.getElementById(a.dataset.jump); if (el) el.scrollIntoView({ behavior: "smooth", block: "start" });
      });
      let raf = 0;
      const mark = () => {
        raf = 0;
        const line = nav.getBoundingClientRect().bottom + 24;
        let cur = null;
        for (const a of nav.querySelectorAll("a[data-jump]")) { const el = document.getElementById(a.dataset.jump); if (el && el.getBoundingClientRect().top <= line) cur = a; }
        for (const a of nav.querySelectorAll("a[data-jump]")) { const on = a === cur; a.classList.toggle("on", on); if (on) a.setAttribute("aria-current", "true"); else a.removeAttribute("aria-current"); }
      };
      addEventListener("scroll", () => { if (!raf) raf = requestAnimationFrame(mark); }, { passive: true });
      nav._mark = mark;
    }
    nav.innerHTML = list.map((i, n) => {
      const id = i.el.id || (i.el.id = "sec-" + (n + 1));
      const dom = i.dom !== false;   // dom:false = do not count the dots in the section (Plex shows a warn dot for a transcode, which is not a problem)
      const bad = (i.bad || 0) + (dom ? i.el.querySelectorAll(".dot.bad").length : 0);
      const warn = (i.warn || 0) + (dom ? i.el.querySelectorAll(".dot.warn, .err").length : 0);
      const badge = bad ? `<span class="badge" title="${bad} problem${bad === 1 ? "" : "s"}">${bad}</span>` : warn ? `<span class="badge warn" title="${warn} warning${warn === 1 ? "" : "s"}">${warn}</span>` : "";
      return `<a href="#${id}" data-jump="${id}" aria-label="${esc(i.label)}${bad ? ", " + bad + " problems" : warn ? ", " + warn + " warnings" : ""}"><span class="ic" aria-hidden="true">${i.icon || "•"}</span><span class="lb">${esc(i.label)}</span>${badge}</a>`;
    }).join("");
    const zoom = parseFloat(getComputedStyle(document.documentElement).zoom) || 1;
    const h = Math.round(nav.getBoundingClientRect().height / zoom);
    for (const i of list) i.el.style.scrollMarginTop = (h + 10) + "px";
    nav._mark();
  }

  // ---- cheers (kids loop, 2026-12-02): a kid's "well done" lines from the hub (/_hub/cheers; Chores, To-do and Games report the moment
  // through access\hubpush.js cheer()). The hub is asked to mark them seen FIRST and only the ids it newly marked are shown, so two tabs
  // or devices never show the same one twice. A toast already up (with its Undo) is left alone: each cheer waits for it to go.
  // Anyone who is not a kid simply gets an empty list. -> Promise<number shown>
  let cheering = false;
  const pause = (ms) => new Promise((r) => setTimeout(r, ms));
  async function waitForToast(maxMs = 15000) {
    for (let t = 0; toastEl && toastEl.classList.contains("show") && t < maxMs; t += 250) await pause(250);
  }
  async function cheers(opts = {}) {
    if (cheering) return 0;
    cheering = true;
    const f = opts.fetch || window.fetch.bind(window);
    try {
      if (opts.delayMs) await pause(opts.delayMs);   // after an action: the app reports the moment just after it answers
      await waitForToast(opts.waitMs);               // wait BEFORE marking seen, so a page closed meanwhile keeps the cheer for next time
      const list = ((await (await f("/_hub/cheers", { credentials: "same-origin", cache: "no-store" })).json()) || {}).cheers || [];
      if (!list.length) return 0;
      const r = await (await f("/_hub/cheers/seen", { method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ids: list.map((c) => c.id) }) })).json();
      const fresh = new Set((r && r.ids) || []);
      let n = 0;
      for (const c of list) {
        if (!fresh.has(c.id)) continue;
        if (n) await waitForToast(opts.waitMs);
        toast(`🎉 ${c.what}`, { tone: "cheer", ms: 5000 });
        n++;
      }
      return n;
    } catch { return 0; } finally { cheering = false; }
  }

  // ---- Visual polish v3 (2026-12-05): HTML strings for the shared components in family.css ("v3 components" in STYLE.md).
  // ring(pct, label?) -> a progress ring; track(marks, label?) -> a time strip, marks = [{ pct, title?, color? }];
  // tile({ icon, big, pill: {cls, text}, title, text, href, color, body }) -> one .v3-tile (an <a> when href is given).
  function ring(pct, label, size = 112) {
    const p = Math.max(0, Math.min(100, Math.round(Number(pct) || 0))), r = 44, c = 2 * Math.PI * r;
    return `<svg class="v3-ring" viewBox="0 0 100 100" width="${size}" height="${size}" role="img" aria-label="${esc(label || p + "%")}"><circle class="bg" cx="50" cy="50" r="${r}"/>`
      + (p > 0 ? `<circle class="fg" cx="50" cy="50" r="${r}" stroke-dasharray="${((p / 100) * c).toFixed(1)} ${c.toFixed(1)}" transform="rotate(-90 50 50)"/>` : "")
      + `<text x="50" y="50">${p}%</text></svg>`;
  }
  function track(marks, label) {
    return `<span class="v3-track" role="img" aria-label="${esc(label || "")}">${(marks || []).map((m) => `<i style="left:${Math.max(0, Math.min(100, Number(m.pct) || 0))}%${m.color ? ";background:" + esc(m.color) : ""}"${m.title ? ` title="${esc(m.title)}"` : ""}></i>`).join("")}</span>`;
  }
  function tile(o) {
    const tag = o.href ? "a" : "div";
    return `<${tag} class="v3-tile${o.href ? "" : ""}"${o.href ? ` href="${esc(o.href)}"` : ""}${o.color ? ` style="--tile:${esc(o.color)}${o.i != null ? ";--i:" + Number(o.i) : ""}"` : o.i != null ? ` style="--i:${Number(o.i)}"` : ""}>
      <div class="v3-band">${o.big != null ? `<span class="v3-big">${esc(o.big)}</span>` : `<span class="v3-icon" aria-hidden="true">${esc(o.icon || "")}</span>`}${o.pill ? `<span class="v3-pill ${esc(o.pill.cls || "")}">${esc(o.pill.text)}</span>` : ""}</div>
      <div class="v3-body"><h3>${esc(o.title || "")}</h3>${o.text ? `<p>${esc(o.text)}</p>` : ""}${o.body || ""}</div></${tag}>`;
  }

  window.familyUI = { jumpBar, calUrl, confirm, quickDates, toast, twoTap, loading, error, empty, load, sheet, esc, plain, onResume, busy, csv, download, cheers, ring, track, tile,
    themeButton: () => (window.familyTheme ? window.familyTheme.button() : document.createElement("span")) };
})();
