/*
 * theme.js - light / dark for every family app (2026-10-18, user: "light dark switch").
 * Load it FIRST in <head>, synchronously, so the right theme is set before the page paints:
 *   <script src="_shared/theme.js"></script>
 *
 * Follows the device (prefers-color-scheme) until someone taps the switch; the choice is kept in
 * localStorage, so on the hub (one origin) it applies to every app at once. Sets
 * <html data-theme="light|dark">, keeps <meta name="theme-color"> in step, and fires
 * a "themechange" event on window (apps that draw charts with colours re-draw on it).
 *
 *   familyTheme.get()            "light" | "dark"
 *   familyTheme.set("light")     choose explicitly
 *   familyTheme.toggle()
 *   familyTheme.button()         a ready-made 44px switch button (nav.js places one in .page-head)
 *   familyTheme.color("--bg")    a token's current value, for canvas/SVG drawing
 */
(function () {
  var KEY = "parker-theme";
  var mq = window.matchMedia ? window.matchMedia("(prefers-color-scheme: light)") : null;
  function stored() { try { var v = localStorage.getItem(KEY); return v === "light" || v === "dark" ? v : null; } catch (e) { return null; } }
  function system() { return mq && mq.matches ? "light" : "dark"; }
  function current() { return stored() || system(); }
  var root = document.documentElement;

  function syncMeta() {
    var bg = getComputedStyle(root).getPropertyValue("--bg").trim() || (current() === "light" ? "#f3f6fb" : "#0b1220");
    var m = document.querySelectorAll('meta[name="theme-color"]');
    if (!m.length && document.head) { var n = document.createElement("meta"); n.name = "theme-color"; document.head.appendChild(n); m = [n]; }
    for (var i = 0; i < m.length; i++) m[i].setAttribute("content", bg);
  }
  function apply(fire) {
    var t = current();
    root.setAttribute("data-theme", t);
    var btns = document.querySelectorAll(".theme-btn");
    for (var i = 0; i < btns.length; i++) paint(btns[i]);
    if (document.readyState !== "loading") syncMeta();
    if (fire) { try { window.dispatchEvent(new CustomEvent("themechange", { detail: { theme: t } })); } catch (e) {} }
  }
  var SUN = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="4.5"/><path d="M12 2v2.5M12 19.5V22M2 12h2.5M19.5 12H22M4.9 4.9l1.8 1.8M17.3 17.3l1.8 1.8M4.9 19.1l1.8-1.8M17.3 6.7l1.8-1.8"/></svg>';
  var MOON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" aria-hidden="true"><path d="M20.5 14.5A8.5 8.5 0 0 1 9.5 3.5a8.5 8.5 0 1 0 11 11z"/></svg>';
  function paint(b) {
    var light = current() === "light";
    b.innerHTML = light ? MOON : SUN; // shows what a tap switches TO
    b.setAttribute("aria-label", light ? "Switch to dark mode" : "Switch to light mode");
    b.title = b.getAttribute("aria-label");
  }
  var api = {
    get: current,
    set: function (t) { try { localStorage.setItem(KEY, t); } catch (e) {} apply(true); },
    toggle: function () { api.set(current() === "light" ? "dark" : "light"); },
    button: function () {
      var b = document.createElement("button");
      b.type = "button"; b.className = "theme-btn";
      b.addEventListener("click", api.toggle);
      paint(b);
      return b;
    },
    color: function (name) { return getComputedStyle(document.body || root).getPropertyValue(name).trim(); },
  };
  window.familyTheme = api;
  apply(false);

  // HB2-6: text size for older eyes. Opt-in and per device: <html data-textsize="large|larger"> (tokens.css zooms the page 15% / 30%).
  // Kept in localStorage, so on the hub it applies to every app at once. Rollback: remove the attribute (or this block).
  var TKEY = "parker-textsize", SIZES = ["normal", "large", "larger"];
  function tstored() { try { var v = localStorage.getItem(TKEY); return SIZES.indexOf(v) > -1 ? v : "normal"; } catch (e) { return "normal"; } }
  function tapply() { var t = tstored(); if (t === "normal") root.removeAttribute("data-textsize"); else root.setAttribute("data-textsize", t);
    var b = document.querySelectorAll(".text-btn"); for (var i = 0; i < b.length; i++) tpaint(b[i]); }
  function tpaint(b) { var t = tstored(); b.textContent = t === "normal" ? "A+" : t === "large" ? "A++" : "A";
    b.setAttribute("aria-label", t === "normal" ? "Make the text bigger" : t === "large" ? "Make the text bigger still" : "Back to normal text size"); b.title = b.getAttribute("aria-label"); }
  window.familyText = {
    get: tstored,
    set: function (t) { if (SIZES.indexOf(t) < 0) return; try { localStorage.setItem(TKEY, t); } catch (e) {} tapply(); },
    next: function () { window.familyText.set(SIZES[(SIZES.indexOf(tstored()) + 1) % SIZES.length]); },
    button: function () { var b = document.createElement("button"); b.type = "button"; b.className = "text-btn"; b.addEventListener("click", window.familyText.next); tpaint(b); return b; },
  };
  tapply();
  window.addEventListener("storage", function (e) { if (e.key === TKEY) tapply(); });
  if (mq) { var on = function () { if (!stored()) apply(true); }; mq.addEventListener ? mq.addEventListener("change", on) : mq.addListener(on); }
  window.addEventListener("storage", function (e) { if (e.key === KEY) apply(true); }); // another tab switched
  document.addEventListener("DOMContentLoaded", syncMeta);
})();
