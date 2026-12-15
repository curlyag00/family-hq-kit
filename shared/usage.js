/*
 * usage.js - the friction lab, step 1 (2026-12-13): Family HQ notices WHERE an app gets in the way, never WHAT anyone types or reads.
 * nav.js loads it on every hub page; Grammy's phone page and her Games / Family Tree overlays load it with window.FAMILY_USAGE_URL
 * pointing at Grammy's relay. Off the hub with no such URL it does nothing.
 *
 * Sent (batched; sendBeacon when the page is hidden, a plain POST every 30 s otherwise), each event only these fields:
 *   view    the page / tab (path words and the first word of the hash; ids and names become ":x") and the ms it was on screen
 *   form    a form typed in and left without sending: the form's id (or its first class name), never a field value
 *   search0 a search that found nothing: the fact and the app, never the words
 *   deadtap a tap on something that is not a link, button, field or pointer-cursor element: its tag.class path, never its text
 *   slow    a page load over 3 s, in ms
 *   error   a script error: message trimmed and scrubbed (no URLs, quotes, emails, long numbers), script path without query, line
 * The hub refuses any event with another field (Hub/src/friction.js), so nothing typed can ride along.
 *
 * Plain ES5 on purpose: it must parse on the Samsung TV (Chrome 56) and older iPad Safari (Hub/test/friction.test.js checks the syntax).
 */
(function (root) {
  "use strict";

  // ---- pure helpers (exported for the Node tests) ----
  var WORD = /^[a-z][a-z-]{0,23}$/;
  function seg(s) {
    var w = String(s || "").toLowerCase();
    return WORD.test(w) ? w : ":x";
  }
  // "/games/blackjack/42" + "#/person/Ann" on the hub, app "games" -> "blackjack/:x#person"
  function pageOf(pathname, hash, appKey) {
    var parts = String(pathname || "").split("/").filter(function (p) { return p; });
    if (appKey && parts[0] === appKey) parts.shift();
    var p = parts.slice(0, 3).map(seg).join("/");
    var h = String(hash || "").replace(/^#!?\/?/, "").split(/[\/?&=]/)[0];
    if (h) p += "#" + seg(h);
    return p.slice(0, 80);
  }
  function scrub(s) {
    return String(s == null ? "" : s)
      .replace(/[\u0000-\u001f\u007f]/g, " ")
      .replace(/\b[a-z][a-z0-9+.-]*:\/\/\S+/gi, "<url>")
      .replace(/\S+@\S+/g, "<email>")
      .replace(/"[^"]*"|'[^']*'|`[^`]*`/g, "\"…\"")
      .replace(/\d{4,}/g, "<n>")
      .replace(/\s+/g, " ")
      .replace(/^\s+|\s+$/g, "")
      .slice(0, 120);
  }
  function cls(c) { return String(c || "").toLowerCase().replace(/\d+/g, "n").replace(/[^a-z0-9_-]/g, ""); }
  // An element -> "div.card > span.sub" (3 levels at most, 2 classes each, digits as n). Never text, never attributes' values.
  function selPath(el) {
    var out = [];
    for (var i = 0; el && el.nodeType === 1 && i < 3; i++, el = el.parentElement) {
      var tag = String(el.tagName || "").toLowerCase();
      if (tag === "body" || tag === "html") break;
      var c = typeof el.className === "string" ? el.className.split(/\s+/).map(cls).filter(function (x) { return x; }).slice(0, 2) : [];
      out.unshift(tag + (c.length ? "." + c.join(".") : ""));
    }
    return (out.join(" > ") || "body").slice(0, 120);
  }
  function formName(f) {
    var id = (f.getAttribute && (f.getAttribute("id") || f.getAttribute("name"))) || (typeof f.className === "string" ? f.className.split(/\s+/)[0] : "") || "form";
    id = String(id).replace(/\d+/g, "n").replace(/[^A-Za-z0-9_-]/g, "").slice(0, 40);
    return id || "form";
  }
  // A search API answer -> true when it found nothing. Arrays, or an object whose list fields are all empty.
  function emptyResult(j) {
    if (Array.isArray(j)) return j.length === 0;
    if (!j || typeof j !== "object") return false;
    var lists = 0, full = 0;
    for (var k in j) {
      if (!Object.prototype.hasOwnProperty.call(j, k)) continue;
      if (Array.isArray(j[k])) { lists++; if (j[k].length) full++; }
    }
    return lists > 0 && full === 0;
  }
  var api = { pageOf: pageOf, scrub: scrub, selPath: selPath, formName: formName, emptyResult: emptyResult };
  if (typeof module !== "undefined" && module.exports) { module.exports = api; return; }

  // ---- the browser part ----
  var w = root, d = w.document;
  if (!d || w.__familyUsage) return;
  var onHub = w.location.hostname === "apps.family.example" || w.location.port === "7800";
  var URL_ = w.FAMILY_USAGE_URL || (onHub ? "/_hub/usage" : "");
  if (!URL_) return;
  var first = String(w.location.pathname).split("/")[1] || "";
  var APP = String(w.FAMILY_USAGE_APP || (onHub ? (/^[a-z0-9-]{1,24}$/.test(first) ? first : "hub") : "app")).toLowerCase().slice(0, 24);
  var queue = [], sent = 0, MAX = 300, errors = 0;
  w.__familyUsage = api;

  function page() { return pageOf(w.location.pathname, w.location.hash, onHub ? APP : null); }
  function add(e) {
    if (sent >= MAX) return;
    sent++;
    e.app = APP;
    if (e.page === undefined) e.page = page();
    queue.push(e);
    if (queue.length >= 30) flush(false);
  }
  function flush(leaving) {
    if (!queue.length) return;
    var body = JSON.stringify({ e: queue.splice(0, 40) });
    try {
      if (leaving && w.navigator.sendBeacon && w.navigator.sendBeacon(URL_, new Blob([body], { type: "text/plain" }))) return;
      var x = new XMLHttpRequest();
      x.open("POST", URL_, true);
      x.setRequestHeader("Content-Type", "text/plain");
      x.send(body);
    } catch (e) { /* lost: it is only a measure */ }
    if (queue.length) flush(leaving);
  }

  // views: one per page / tab, with the time it was on screen (a hidden tab stops the clock)
  var cur = null;
  function startView() { cur = { page: page(), at: Date.now() }; }
  function endView() {
    if (!cur) return;
    var ms = Date.now() - cur.at;
    if (ms >= 300) add({ type: "view", page: cur.page, ms: Math.min(ms, 86400000) });
    cur = null;
  }

  // forms: typed in (an input event inside a <form>) and then left without a submit or a button press in it
  var forms = [];
  function formOf(t) { return t && t.closest ? t.closest("form") : null; }
  d.addEventListener("input", function (ev) {
    var f = formOf(ev.target);
    if (f && forms.indexOf(f) < 0) { f.__famDone = false; forms.push(f); }
  }, true);
  d.addEventListener("submit", function (ev) { var f = ev.target; if (f) f.__famDone = true; }, true);
  function leftForms(pg) {
    for (var i = 0; i < forms.length; i++) if (!forms[i].__famDone) add({ type: "form", page: pg, form: formName(forms[i]) });
    forms = [];
  }

  // taps on something that does nothing (not a link / button / field, no pointer cursor, not a big container)
  var LIVE = "a,button,input,select,textarea,label,summary,details,option,video,audio,canvas,iframe,svg,[role=button],[role=link],[role=tab],[role=checkbox],[role=radio],[role=switch],[role=menuitem],[role=option],[role=slider],[onclick],[tabindex],[contenteditable],[draggable=true]";
  d.addEventListener("click", function (ev) {
    var t = ev.target;
    if (!t || t.nodeType !== 1) return;
    var f = formOf(t);
    if (f && t.closest && t.closest("button,input[type=submit],input[type=button]")) f.__famDone = true;
    if (t.closest && t.closest(LIVE)) return;
    try { if (w.getSelection && String(w.getSelection()).length) return; } catch (e) { /* ignore */ }
    for (var el = t, i = 0; el && el.nodeType === 1 && i < 4; el = el.parentElement, i++) {
      if (el === d.body || el === d.documentElement) break;
      try { if (w.getComputedStyle(el).cursor === "pointer") return; } catch (e) { return; }
    }
    var r = t.getBoundingClientRect ? t.getBoundingClientRect() : null;
    if (r && r.width * r.height > 0.4 * w.innerWidth * w.innerHeight) return;   // the page background, a whole card list
    add({ type: "deadtap", sel: selPath(t) });
  }, true);

  // searches that found nothing: watch the page's own fetch calls to a search API with a q= (the words are never read or kept)
  if (w.fetch) {
    var realFetch = w.fetch;
    w.fetch = function (input) {
      var p = realFetch.apply(this, arguments);
      try {
        var u = typeof input === "string" ? input : (input && input.url) || "";
        if (/search/i.test(u) && /[?&]q=[^&]/.test(u)) {
          p.then(function (res) {
            if (!res || !res.ok) return;
            res.clone().json().then(function (j) { if (emptyResult(j)) add({ type: "search0" }); }, function () {});
          }, function () {});
        }
      } catch (e) { /* never break the page's fetch */ }
      return p;
    };
  }

  // script errors (5 a page at most)
  function err(msg, src, line) {
    if (errors >= 5) return;
    errors++;
    var s = "";
    try { s = src ? new URL(src, w.location.href).pathname : ""; } catch (e) { s = ""; }
    s = s.replace(/[^A-Za-z0-9\/._-]/g, "").slice(-80);
    add({ type: "error", msg: scrub(msg) || "error", src: s, line: Math.max(0, Math.min(10000000, Number(line) || 0)) });
  }
  w.addEventListener("error", function (ev) { if (ev && ev.message) err(ev.message, ev.filename, ev.lineno); });
  w.addEventListener("unhandledrejection", function (ev) {
    var r = ev && ev.reason;
    err("Unhandled: " + (r && r.message ? r.message : typeof r), r && r.fileName, 0);
  });

  // slow loads (navigation timing; Chrome 56 has performance.timing)
  function checkLoad() {
    try {
      var t = w.performance && w.performance.timing;
      if (!t || !t.loadEventEnd) return;
      var ms = t.loadEventEnd - t.navigationStart;
      if (ms > 3000 && ms <= 600000) add({ type: "slow", ms: ms });
    } catch (e) { /* no timing */ }
  }
  if (d.readyState === "complete") setTimeout(checkLoad, 0); else w.addEventListener("load", function () { setTimeout(checkLoad, 0); });

  // page / tab changes, leaving, hiding
  function changed() {
    var pg = cur ? cur.page : page();
    endView(); leftForms(pg); startView();
  }
  w.addEventListener("hashchange", changed);
  w.addEventListener("popstate", changed);
  d.addEventListener("visibilitychange", function () {
    if (d.visibilityState === "hidden") { endView(); flush(true); }
    else if (!cur) startView();
  });
  w.addEventListener("pagehide", function () { var pg = cur ? cur.page : page(); endView(); leftForms(pg); flush(true); });
  setInterval(function () { if (d.visibilityState !== "hidden") flush(false); }, 30000);
  startView();
})(typeof window !== "undefined" ? window : this);
