/*
 * nav.js - the Family Apps top bar, shared by every app (2026-10-08).
 * Load it relatively from any page:  <script src="_shared/nav.js" defer></script>
 *
 * On the hub (apps.family.example, or the hub's local port) links are
 * root paths, so moving between apps stays inside the one installed PWA. On an
 * app's own legacy hostname the links point at the hub.
 *
 * Adding an app = one line in APPS (and its accent in family.css). Private
 * apps are only shown when the hub's /_hub/me says this viewer may see them;
 * Cloudflare Access is what actually enforces that.
 *
 * v2 (2026-10-18): accents are theme tokens (readable in light mode too); one row aligned with the page
 * content from 760px up; and it puts the light/dark switch (theme.js) in the page header.
 */
// The person's own order and hidden apps (Hub: Arrange apps). list = APPS entries (key at index 6); tiles = { order, hidden } from /_hub/me; here = the current app's key.
// The Hub pill stays first and the page you are on is never hidden, so you always know where you are. Only changes what is shown, never who may open what.
function famArrange(list, tiles, here) {
  const t = tiles || {}, hidden = new Set(t.hidden || []), rank = new Map((t.order || []).map((k, i) => [k, i]));
  const at = (a, i) => (rank.has(a[6]) ? rank.get(a[6]) : 1e6 + i);
  const shown = list.map((a, i) => ({ a, i })).filter(({ a }) => a[6] === "hub" || a[6] === here || !hidden.has(a[6]));
  shown.sort((x, y) => (x.a[6] === "hub" ? -1 : y.a[6] === "hub" ? 1 : at(x.a, x.i) - at(y.a, y.i)));
  return shown.map(({ a }) => a);
}
// Phones (HB-4, 2026-11-04): the bar is ONE row of six: Hub, the page you are on, the person's first pinned apps (their Arrange-apps order), then "More"
// (a sheet that lists every app the viewer may open). Returns the set of keys that stay in the row. list = the already-arranged apps; here = current key.
function famPhoneSet(list, here, slots) {
  const total = slots || 6, keys = list.map((a) => a[6]);
  if (keys.length <= total) return new Set(keys);          // everything fits (a small viewer): no More button needed
  const out = new Set(["hub"]);
  if (here && here !== "hub" && keys.includes(here)) out.add(here);
  for (const k of keys) { if (out.size >= total - 1) break; out.add(k); }   // one slot is the More button
  return out;
}
// Line icons (2026-12-09): one app icon as markup. The <svg> draws symbol "app-<key>" from the sprite shared/icons/apps.svg (Lucide line icons,
// drawn ones for Grammy / Hot Tub / Picks / Run) in `color`; the emoji beside it shows instead until the sprite has loaded, or for good if it fails
// (CSS on html[data-famicons], see ICON_CSS). The hub home page's tiles use it too (window.familyIcons.html).
function famIcon(key, emoji, color) {
  return `<svg class="famic" aria-hidden="true" focusable="false"${color ? ` style="color:${color}"` : ""}><use href="#app-${key}"></use></svg>` +
    `<span class="famemo">${emoji || ""}</span>`;
}
// Bottom bar on phones (2026-12-09, Alex's Family HQ concept sheet): under 760px the top row gives way to a bar fixed to the bottom:
// Home · [the app you are in, when not on the hub's own pages] · Apps · Alerts · More. Returns the tabs in order. here = the current
// app's key ("hub" on Family HQ's home page, null on hub pages that are not an app, e.g. /notifications/); path = location.pathname on the hub.
function famBarTabs(here, path, onHub) {
  const p = onHub ? path || "" : "";
  const tabs = [{ id: "home", current: here === "hub" }];
  if (here && here !== "hub") tabs.push({ id: "app", key: here, current: true });
  tabs.push({ id: "apps", current: false });
  tabs.push({ id: "alerts", current: /^\/notifications(\/|$)/.test(p) });
  tabs.push({ id: "more", current: false });
  return tabs;
}
// The badges on the bar from /_hub/me. Alerts: the unread count of "Around the house" (red; it used to belong on the Hub pill). Apps: what the
// old More button carried, the Tech problems (red) / warnings (amber) / stale "!" and the Great Black Friday deals count (Alex only).
function famBarBadges(me) {
  const m = me || {}, out = {};
  const u = Number(m.unread) || 0;
  if (u > 0) out.alerts = { text: u > 99 ? "99+" : String(u), cls: "alert-bad", title: `${u} new in Around the house` };
  const t = m.tech;
  const tn = t ? (t.stale ? "!" : t.bad || t.warn) : 0;
  if (tn) out.apps = { text: String(tn), cls: t.stale || t.bad ? "alert-bad" : "alert-warn",
    title: t.stale ? "Tech: the health check has stopped updating" : t.bad ? `Tech: ${t.bad} problem${t.bad === 1 ? "" : "s"}` : `Tech: ${t.warn} warning${t.warn === 1 ? "" : "s"}` };
  else if (m.deals && m.deals.great > 0) out.apps = { text: m.deals.great > 9 ? "9+" : String(m.deals.great), cls: "alert-bad", title: `Deals: ${m.deals.great} Great Black Friday deal${m.deals.great === 1 ? "" : "s"} you have not seen` };
  return out;
}
if (typeof document === "undefined") { module.exports = { famArrange, famPhoneSet, famIcon, famBarTabs, famBarBadges }; }      // so a Node test can load this file
else (function () {
  const APPS = [
    // [path, label, icon, accent token (family.css palette name), literal fallback, private, data-app key]
    ["/", "Hub", "🧩", "gold", "#f5c451", false, "hub"],  // the hub's pill says "Hub" (2026-10-24, was "Apps"); never "Home" (House exists)
    ["/house/", "House", "🏡", "gold", "#f5c451", false, "house"],
    ["/todo/", "To-do", "✅", "mint", "#6ee0c0", false, "todo"],
    ["/chores/", "Chores", "🧩", "gold", "#f5c451", false, "chores"],
    ["/tech/", "Tech", "🖥️", "mint", "#6ee0c0", true, "tech"],   // the HQ PC health page (2026-10-09)
  ];
  const HUB_HOST = "apps.family.example";
  const onHub = location.hostname === HUB_HOST || location.port === "7800";
  const base = onHub ? "" : `https://${HUB_HOST}`;
  const here = location.pathname;
  // The Family HQ logo (2026-12-08, scripts/brand/make-logo.py) on the Hub pill, loaded from the same _shared/ as this script, so it works on every app's host.
  const me = document.currentScript && document.currentScript.src;
  const LOGO = me ? new URL("brand/parker-icon.svg", me).href : `${base}/_shared/brand/parker-icon.svg`;
  // The app icon sprite, from the same _shared/ (so it works on an app's own host too). Fetched once and put inline in the page, so
  // <use href="#app-key"> works everywhere and a failed load simply leaves the emoji.
  const SPRITE = me ? new URL("icons/apps.svg", me).href : `${base}/_shared/icons/apps.svg`;
  // The friction lab (2026-12-13): usage.js notes the SHAPE of use (pages, time, left forms, empty searches, dead taps, slow loads, errors;
  // never what is typed) and posts it to the hub. Only on the hub, or where a page set window.FAMILY_USAGE_URL (Grammy's relay).
  (function loadUsage() {
    if (!(onHub || window.FAMILY_USAGE_URL) || window.__familyUsage || document.getElementById("famusage")) return;
    const s = document.createElement("script");
    s.id = "famusage"; s.async = true;
    s.src = me ? new URL("usage.js", me).href : `${base}/_shared/usage.js`;
    document.head.appendChild(s);
  })();
  const ICON_CSS = `
  .famic{display:none;width:1.15em;height:1.15em;flex:none}
  html[data-famicons] .famic{display:block}
  html[data-famicons] .famemo{display:none}
  .alert-bad .famic,.alert-warn .famic{color:inherit!important}
  .v3-icon .famic{color:#fff}`;   // the hub's app tiles: white on the app's colour band
  (function iconCss() { const st = document.createElement("style"); st.id = "famicons-css"; st.textContent = ICON_CSS; document.head.appendChild(st); })();
  async function loadIcons() {
    if (document.getElementById("famicons")) return;
    try {
      const r = await fetch(SPRITE, { credentials: "same-origin" });
      const text = r.ok ? await r.text() : "";
      if (!text.includes('<symbol id="app-')) return;          // keep the emoji
      const box = document.createElement("div");
      box.id = "famicons"; box.setAttribute("aria-hidden", "true");
      box.style.cssText = "position:absolute;width:0;height:0;overflow:hidden";
      box.innerHTML = text;
      document.body.appendChild(box);
      document.documentElement.setAttribute("data-famicons", "");
    } catch { /* keep the emoji */ }
  }
  window.familyIcons = { html: famIcon };

  // Phones: two rows of six, each button an icon over its name, like the Picks nav (user's request 2026-10-09).
  // From 760px: two rows (one row of 26 made the names unreadable, 2026-11-02), the same width as the page content (.wrap), so the bar lines up with what is under it.
  // Not sticky: two pinned rows plus an app's own pinned bar (Picks, Recomp) would cover a quarter of a
  // phone screen, so this bar scrolls away and --famnav-h stays 0 for the bars that pin below it.
  const css = `
  .famnav{display:grid;grid-template-columns:repeat(6,1fr);gap:5px;max-width:620px;margin:0 auto;
    padding:calc(8px + env(safe-area-inset-top)) 10px 8px}
  .famnav-wrap{border-bottom:1px solid var(--line,#25324d);background:var(--bg,#0b1220)}
  .famnav a{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:3px;min-width:0;min-height:48px;
    text-decoration:none;color:var(--ink,#eaf1fb);background:var(--surface,#131c2e);
    border:1px solid var(--line,#25324d);border-radius:12px;padding:7px 2px 6px;
    font:600 11px Inter,system-ui,sans-serif;line-height:1.1;white-space:nowrap}
  .famnav a:hover{border-color:var(--line-strong,#55678f)}
  .famnav a>span:last-child{max-width:100%;overflow:hidden;text-overflow:ellipsis}
  .famnav a .ic{font-size:19px;line-height:1;font-family:"Apple Color Emoji","Segoe UI Emoji","Noto Color Emoji",sans-serif}
  .famlogo{display:block;width:22px;height:22px}
  .famsheet-grid a .famlogo{width:26px;height:26px}
  .famnav a[aria-current="page"]{border-color:currentColor;background:var(--surface-2,#1a2640)}
  .famnav a{position:relative}
  .famnav a.alert-bad{color:var(--bad,#ef6b7b);border-color:var(--bad-line,rgba(239,107,123,.55));background:var(--bad-bg,rgba(239,107,123,.10))}
  .famnav a.alert-warn{color:var(--warn,#f0a04b);border-color:var(--warn-line,rgba(240,160,75,.6));background:var(--warn-bg,rgba(240,160,75,.10))}
  .famnav .badge{position:absolute;top:-6px;right:-4px;min-width:18px;height:18px;padding:0 5px;border-radius:9px;box-sizing:border-box;
    font:700 11px/18px Inter,system-ui,sans-serif;text-align:center;color:#fff;background:var(--bad,#ef6b7b);box-shadow:0 0 0 2px var(--bg,#0b1220)}
  .famnav a.alert-warn .badge{background:var(--warn,#f0a04b);color:#1a1205}
  .famnav button.famnav-more{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:3px;min-width:0;min-height:48px;position:relative;cursor:pointer;
    color:var(--ink,#eaf1fb);background:var(--surface,#131c2e);border:1px solid var(--line,#25324d);border-radius:12px;padding:7px 2px 6px;
    font:600 11px Inter,system-ui,sans-serif;line-height:1.1}
  .famnav button.famnav-more .ic{font-size:19px;line-height:1}
  .famnav button.famnav-more:hover{border-color:var(--line-strong,#55678f)}
  .famnav button.famnav-more.alert-bad{color:var(--bad,#ef6b7b);border-color:var(--bad-line,rgba(239,107,123,.55));background:var(--bad-bg,rgba(239,107,123,.10))}
  .famnav button.famnav-more.alert-warn{color:var(--warn,#f0a04b);border-color:var(--warn-line,rgba(240,160,75,.6));background:var(--warn-bg,rgba(240,160,75,.10))}
  .famnav .more-badge{position:absolute;top:-6px;right:-4px;min-width:18px;height:18px;padding:0 5px;border-radius:9px;box-sizing:border-box;
    font:700 11px/18px Inter,system-ui,sans-serif;text-align:center;color:#fff;background:var(--bad,#ef6b7b);box-shadow:0 0 0 2px var(--bg,#0b1220)}
  .famnav button.famnav-more.alert-warn .more-badge{background:var(--warn,#f0a04b);color:#1a1205}
  .famsheet{position:fixed;inset:0;z-index:2000;display:flex;align-items:flex-end;justify-content:center;background:rgba(0,0,0,.5)}
  .famsheet[hidden]{display:none}
  .famsheet-box{width:100%;max-width:620px;max-height:calc(80vh / var(--zoom,1));overflow:auto;background:var(--bg,#0b1220);border:1px solid var(--line,#25324d);border-bottom:0;
    border-radius:16px 16px 0 0;padding:12px 12px calc(14px + env(safe-area-inset-bottom))}
  .famsheet-head{display:flex;align-items:center;justify-content:space-between;margin:0 2px 10px;color:var(--ink,#eaf1fb);font:700 15px Inter,system-ui,sans-serif}
  .famsheet-head button{min-height:44px;min-width:44px;padding:0 14px;cursor:pointer;color:var(--ink,#eaf1fb);background:var(--surface,#131c2e);border:1px solid var(--line,#25324d);border-radius:12px;font:600 14px Inter,system-ui,sans-serif}
  .famsheet-grid{display:grid;grid-template-columns:repeat(3,1fr);gap:8px}
  .famsheet-grid a{position:relative;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:4px;min-height:64px;text-decoration:none;color:var(--ink,#eaf1fb);
    background:var(--surface,#131c2e);border:1px solid var(--line,#25324d);border-radius:12px;padding:8px 4px;font:600 12px Inter,system-ui,sans-serif;line-height:1.15;text-align:center}
  .famsheet-grid a .ic{font-size:22px;line-height:1;font-family:"Apple Color Emoji","Segoe UI Emoji","Noto Color Emoji",sans-serif}
  .famsheet-grid a[aria-current="page"]{border-color:currentColor;background:var(--surface-2,#1a2640)}
  .famsheet-grid a.alert-bad{color:var(--bad,#ef6b7b);border-color:var(--bad-line,rgba(239,107,123,.55));background:var(--bad-bg,rgba(239,107,123,.10))}
  .famsheet-grid a.alert-warn{color:var(--warn,#f0a04b);border-color:var(--warn-line,rgba(240,160,75,.6));background:var(--warn-bg,rgba(240,160,75,.10))}
  .famsheet-grid .badge{position:absolute;top:-6px;right:-4px;min-width:18px;height:18px;padding:0 5px;border-radius:9px;box-sizing:border-box;
    font:700 11px/18px Inter,system-ui,sans-serif;text-align:center;color:#fff;background:var(--bad,#ef6b7b)}
  .famsheet-grid a.alert-warn .badge{background:var(--warn,#f0a04b);color:#1a1205}
  @media (max-width:759px){ .famnav a.famnav-x{display:none} }
  @media (min-width:760px){ .famnav button.famnav-more,.famsheet{display:none!important} }
  @media (max-width:400px){ .famnav{gap:4px;padding-left:6px;padding-right:6px} .famnav a{font-size:10px} .famnav a .ic{font-size:17px} }
  @media (min-width:760px){ .famnav{grid-template-columns:repeat(var(--famnav-n,12),minmax(0,1fr));max-width:960px;gap:6px;padding:8px 16px}
    .famnav a{min-height:52px;font-size:11.5px} }
  /* Bottom bar on phones (2026-12-09). --fambar-h is its height (0 elsewhere): anything an app pins to the bottom adds it. */
  :root{--fambar-h:0px}
  .fambar,.fambar-space{display:none}
  .fambar-more-grid{display:grid;gap:8px}
  .fambar-more-grid button,.fambar-more-grid a{display:flex;align-items:center;gap:12px;min-height:52px;padding:0 14px;box-sizing:border-box;width:100%;cursor:pointer;
    text-decoration:none;text-align:left;color:var(--ink,#eaf1fb);background:var(--surface,#131c2e);border:1px solid var(--line,#25324d);border-radius:12px;
    font:600 15px Inter,system-ui,sans-serif}
  .fambar-more-grid .fbi{width:22px;height:22px;flex:none;display:grid;place-items:center;font:700 14px Inter,system-ui,sans-serif}
  .fambar-more-grid .fbi svg{width:22px;height:22px}
  .fambar-more-grid .val{margin-left:auto;color:var(--muted,#9fb0cc);font-weight:500;font-size:13px}
  @media (max-width:759px){
    html[data-fambar]{--fambar-h:calc(60px + env(safe-area-inset-bottom))}
    html[data-fambar].bj-open{--fambar-h:0px}
    html[data-fambar] .famnav-wrap{display:none}
    html[data-fambar] .fambar-space{display:block;height:var(--fambar-h)}
    html[data-fambar] .fambar{display:grid;grid-auto-flow:column;grid-auto-columns:minmax(0,1fr);position:fixed;left:0;right:0;bottom:0;z-index:58;
      height:var(--fambar-h);box-sizing:border-box;padding:0 4px env(safe-area-inset-bottom);
      background:var(--bg,#0b1220);border-top:1px solid var(--line,#25324d);box-shadow:0 -6px 18px rgba(0,0,0,.12)}
    html[data-fambar].bj-open .fambar,html[data-fambar].bj-open .fambar-space{display:none}
    .fambar a,.fambar button{position:relative;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:3px;min-width:0;height:60px;
      padding:0 2px;margin:0;border:0;background:none;cursor:pointer;text-decoration:none;color:var(--muted,#9fb0cc);
      font:600 11px Inter,system-ui,sans-serif;line-height:1.1;-webkit-tap-highlight-color:transparent}
    .fambar .lbl{max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
    .fambar .ic{position:relative;display:grid;place-items:center;width:44px;height:28px;border-radius:14px;font-size:19px;line-height:1;
      font-family:"Apple Color Emoji","Segoe UI Emoji","Noto Color Emoji",sans-serif}
    .fambar .ic svg{width:22px;height:22px}
    .fambar .ic .famlogo{width:22px;height:22px}
    .fambar [aria-current="page"],.fambar [aria-expanded="true"]{color:var(--ink,#eaf1fb)}
    .fambar [aria-current="page"] .ic,.fambar [aria-expanded="true"] .ic{background:var(--surface-2,#1a2640)}
    .fambar .badge{position:absolute;top:-4px;right:0;min-width:18px;height:18px;padding:0 5px;border-radius:9px;box-sizing:border-box;
      font:700 11px/18px Inter,system-ui,sans-serif;text-align:center;color:#fff;background:var(--bad,#ef6b7b);box-shadow:0 0 0 2px var(--bg,#0b1220)}
    .fambar .badge.alert-warn{background:var(--warn,#f0a04b);color:#1a1205}
    /* things apps pin to the bottom of the screen sit above the bar */
    html[data-fambar] .toast{bottom:calc(var(--fambar-h) + 16px)!important}
    html[data-fambar] .famsheet{bottom:var(--fambar-h)}
    html[data-fambar] .famsheet-box{padding-bottom:14px}
  }`;

  function current(path, key) {
    if (!onHub) return document.body.dataset.app === key;
    return path === "/" ? here === "/" : here.startsWith(path);
  }

  // The light/dark switch goes top-right of the first page header; re-added if an app re-renders its header.
  function placeThemeButton() {
    if (!window.familyTheme) return;
    // .page-head (family.css apps) or a plain <header> (Recomp, Picks, the sport pages)
    const head = document.querySelector(".page-head") || document.querySelector("main > header, .wrap > header, body > header");
    if (head && !head.querySelector(":scope > .theme-btn")) head.appendChild(window.familyTheme.button());
    if (head && window.familyText && !head.querySelector(":scope > .text-btn")) head.appendChild(window.familyText.button());   // HB2-6
  }

  // flag 5: false = everyone, true = Alex only, "adults" = Alex + Sam. v = what /_hub/me says about this viewer.
  function build(v) {
    if (document.querySelector(".famnav")) return;
    const st = document.createElement("style");
    st.textContent = css;
    document.head.appendChild(st);
    const wrap = document.createElement("div");
    wrap.className = "famnav-wrap";
    const nav = document.createElement("nav");
    nav.className = "famnav";
    nav.setAttribute("aria-label", "Family apps");
    // Extended family: only the Hub pill and the apps the hub listed for them (/_hub/me extended_apps, from apps.js extended: true).
    const visible = Array.isArray(v.extended_apps) ? APPS.filter((a) => a[6] === "hub" || v.extended_apps.includes(a[6]))
      : APPS.filter((a) => !a[5] || (a[5] === "adults" ? v.adults : v.private));
    const here = (visible.find(([path, , , , , , key]) => current(path, key)) || [])[6];
    const list = famArrange(visible, v.tiles, here);
    nav.style.setProperty("--famnav-n", Math.ceil(list.length / 2));   // desktop: two rows, so the names stay readable
    const keep = famPhoneSet(list, here, 6);       // phones: only these stay in the row; everything else is behind More
    const SHORT = { familytree: "Family", smarthome: "Smart" };   // the bar's tiles are one word wide; the More sheet keeps the full name
    const link = ([path, label, icon, token, literal, , key], extra, short) => {
      if (short && SHORT[key]) label = SHORT[key];
      const cur = current(path, key);
      return `<a href="${base}${path}"${extra ? ` class="${extra}"` : ""}${cur ? ` aria-current="page" style="color:var(--${token},${literal})"` : ""}>` +
        `<span class="ic" aria-hidden="true">${key === "hub" ? `<img class="famlogo" src="${LOGO}" alt="">` : famIcon(key, icon, `var(--${token},${literal})`)}</span><span>${label}</span></a>`;
    };
    nav.innerHTML = list.map((a) => link(a, keep.has(a[6]) ? "" : "famnav-x", true)).join("") +
      (keep.size < list.length ? `<button type="button" class="famnav-more" aria-haspopup="dialog" aria-expanded="false" aria-controls="famsheet"><span class="ic" aria-hidden="true">\u22EF</span><span>More</span></button>` : "");
    wrap.appendChild(nav);
    document.body.insertBefore(wrap, document.body.firstChild);
    const appsHtml = list.map((a) => link(a, "")).join("");
    const bar = useBar() ? buildBar(list, here) : null;
    if (keep.size < list.length || bar) {
      const sheet = buildSheet("famsheet", "All apps", `<div class="famsheet-grid">${appsHtml}</div>`, (s) => s.querySelector('a[aria-current="page"]') || s.querySelector("a"));
      const more = nav.querySelector(".famnav-more");
      if (more) sheet.attach(more);
      if (bar) sheet.attach(bar.querySelector('[data-tab="apps"]'));
    }
    if (bar) buildMoreSheet(bar.querySelector('[data-tab="more"]'));
    document.documentElement.style.setProperty("--famnav-h", "0px");
    markTech(v.tech);
    markDeals(v.deals);
    markBar(v.me);
  }

  // Bottom bar (phones). Not where a page opts out with <html data-nofambar> (none today: the wall Dashboard, the Grammy tablet page and the
  // TV party screens do not load this file at all). Games hides it while a game is being played (html.bj-open, in the CSS).
  function useBar() { return !document.documentElement.hasAttribute("data-nofambar"); }
  const SVG = (d) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${d}</svg>`;
  const IC = {   // Lucide (ISC) shapes: layout-grid, bell, ellipsis; type, layers, sparkles for the More sheet
    apps: SVG('<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/>'),
    alerts: SVG('<path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9"/><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0"/>'),
    more: SVG('<circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/><circle cx="5" cy="12" r="1"/>'),
    arrange: SVG('<path d="M12.83 2.18a2 2 0 0 0-1.66 0L2.6 6.08a1 1 0 0 0 0 1.83l8.58 3.91a2 2 0 0 0 1.66 0l8.58-3.9a1 1 0 0 0 0-1.83z"/><path d="m22 17.65-9.17 4.16a2 2 0 0 1-1.66 0L2 17.65"/><path d="m22 12.65-9.17 4.16a2 2 0 0 1-1.66 0L2 12.65"/>'),
    eye: SVG('<path d="M2.06 12.35a1 1 0 0 1 0-.7 10.75 10.75 0 0 1 19.88 0 1 1 0 0 1 0 .7 10.75 10.75 0 0 1-19.88 0"/><circle cx="12" cy="12" r="3"/>'),
    news: SVG('<path d="M9.94 14.06 8 20l-1.94-5.94L0 12l6.06-1.94L8 4l1.94 6.06L16 12z" transform="translate(4 0) scale(.85)"/><path d="M20 3v4M22 5h-4"/>'),
  };
  function buildBar(list, here) {
    const bar = document.createElement("nav");
    bar.className = "fambar"; bar.setAttribute("aria-label", "Family HQ");
    const SHORT = { familytree: "Family", smarthome: "Smart" };
    bar.innerHTML = famBarTabs(here, location.pathname, onHub).map((t) => {
      const cur = t.current ? ' aria-current="page"' : "";
      if (t.id === "home") return `<a href="${base}/" data-tab="home"${cur}><span class="ic"><img class="famlogo" src="${LOGO}" alt=""></span><span class="lbl">Home</span></a>`;
      if (t.id === "app") {
        const a = list.find((x) => x[6] === t.key);
        if (!a) return "";
        const [path, label, emoji, token, literal, , key] = a;
        return `<a href="${base}${path}" data-tab="app"${cur} style="color:var(--${token},${literal})"><span class="ic">${famIcon(key, emoji, `var(--${token},${literal})`)}</span><span class="lbl">${SHORT[key] || label}</span></a>`;
      }
      if (t.id === "alerts") return `<a href="${base}/notifications/" data-tab="alerts"${cur}><span class="ic">${IC.alerts}</span><span class="lbl">Alerts</span></a>`;
      const name = t.id === "apps" ? "Apps" : "More";
      return `<button type="button" data-tab="${t.id}" aria-haspopup="dialog" aria-expanded="false"><span class="ic">${IC[t.id]}</span><span class="lbl">${name}</span></button>`;
    }).join("");
    const space = document.createElement("div");
    space.className = "fambar-space"; space.setAttribute("aria-hidden", "true");
    document.body.appendChild(space);
    document.body.appendChild(bar);
    document.documentElement.setAttribute("data-fambar", "");
    return bar;
  }

  // A bottom sheet (phones). Esc, the backdrop or Close shuts it; focus goes in, stays in (Tab), and comes back to the button that opened it.
  function buildSheet(id, title, innerHtml, firstFocus) {
    const sheet = document.createElement("div");
    sheet.className = "famsheet"; sheet.id = id; sheet.hidden = true;
    sheet.innerHTML = `<div class="famsheet-box" role="dialog" aria-modal="true" aria-label="${title}"><div class="famsheet-head"><span>${title}</span>` +
      `<button type="button" class="famsheet-close" aria-label="Close">Close</button></div>${innerHtml}</div>`;
    document.body.appendChild(sheet);
    const openers = [];
    let from = null;
    const close = () => {
      if (sheet.hidden) return;
      sheet.hidden = true;
      for (const b of openers) b.setAttribute("aria-expanded", "false");
      if (from && from.offsetParent !== null) from.focus();
    };
    const open = (btn) => {
      document.querySelectorAll(".famsheet").forEach((s) => { if (s !== sheet && !s.hidden && s._famClose) s._famClose(); });   // one sheet at a time
      from = btn; sheet.hidden = false; btn.setAttribute("aria-expanded", "true");
      const f = firstFocus(sheet); if (f) f.focus();
    };
    sheet._famClose = close;
    sheet.addEventListener("click", (e) => { if (e.target === sheet || e.target.closest(".famsheet-close")) close(); });
    document.addEventListener("keydown", (e) => {
      if (sheet.hidden) return;
      if (e.key === "Escape") { close(); return; }
      if (e.key !== "Tab") return;                       // keep Tab inside the sheet
      const f = [...sheet.querySelectorAll("a,button")], first = f[0], last = f[f.length - 1];
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    });
    window.matchMedia("(min-width:760px)").addEventListener("change", (m) => { if (m.matches) close(); });
    return {
      el: sheet, close,
      attach(btn) {
        if (!btn) return;
        openers.push(btn); btn.setAttribute("aria-controls", id);
        btn.addEventListener("click", () => (sheet.hidden ? open(btn) : close()));
      },
    };
  }

  // More (bottom bar): text size, light / dark, Arrange apps (Family HQ's sheet, opened by /#arrange) and What's new.
  function buildMoreSheet(btn) {
    if (!btn) return;
    const T = window.familyTheme, X = window.familyText;
    const themeName = () => (T && T.get() === "light" ? "Light" : "Dark");
    const sizeName = () => ({ normal: "Normal", large: "Large", larger: "Larger" })[X ? X.get() : "normal"] || "Normal";
    const html = `<div class="fambar-more-grid">` +
      (X ? `<button type="button" data-more="text"><span class="fbi" aria-hidden="true">A+</span><span>Text size</span><span class="val" data-val="text"></span></button>` : "") +
      (T ? `<button type="button" data-more="theme"><span class="fbi" data-val="themeic"></span><span>Light / dark</span><span class="val" data-val="theme"></span></button>` : "") +
      `<a href="${base}/#arrange" data-more="arrange"><span class="fbi">${IC.arrange}</span><span>Arrange apps</span></a>` +
      `<a href="${base}/whatsnew/" data-more="news"><span class="fbi">${IC.news}</span><span>What's new</span></a>` +
      (onHub ? `<a href="/about-me/" data-more="aboutme"><span class="fbi">${IC.eye}</span><span>What Family HQ knows about me</span></a>` : "") + `</div>`;
    const sheet = buildSheet("fammore", "More", html, (s) => s.querySelector(".fambar-more-grid button, .fambar-more-grid a"));
    const paint = () => {
      const t = sheet.el.querySelector('[data-val="text"]'); if (t) t.textContent = sizeName();
      const m = sheet.el.querySelector('[data-val="theme"]'); if (m) m.textContent = themeName();
      const i = sheet.el.querySelector('[data-val="themeic"]'); if (i && T) i.innerHTML = T.button().innerHTML;
    };
    paint();
    sheet.el.addEventListener("click", (e) => {
      const b = e.target.closest("[data-more]"); if (!b) return;
      if (b.tagName === "A") { sheet.close(); return; }      // Arrange apps on the hub itself only changes the hash
      if (b.dataset.more === "text" && X) X.next();
      if (b.dataset.more === "theme" && T) T.toggle();
      paint();
    });
    window.addEventListener("themechange", paint);
    sheet.attach(btn);
  }

  // Badges on the bar: unread on Alerts, Tech / Deals on Apps (the old More button's job).
  function markBar(me) {
    const bar = document.querySelector(".fambar"); if (!bar) return;
    const b = famBarBadges(me);
    for (const id of ["alerts", "apps"]) {
      const el = bar.querySelector(`[data-tab="${id}"]`); if (!el) continue;
      const old = el.querySelector(".badge"); if (old) old.remove();
      el.removeAttribute("title");
      const x = b[id]; if (!x) continue;
      el.title = x.title;
      el.querySelector(".ic").insertAdjacentHTML("beforeend", `<span class="badge ${x.cls}" aria-label="${x.title}">${x.text}</span>`);
    }
  }

  // Alex only (/_hub/me sends `tech` to nobody else): the Tech button turns red with the number of problems, amber with the number
  // of warnings, red "!" when the health snapshot itself is stale (the HealthCheck task stopped). 2026-10-25.
  function markTech(t) {
    // the Tech button in the bar AND in the phone sheet; when Tech is hidden behind More, the More button carries the same colour and number
    const links = [...document.querySelectorAll('.famnav a[href$="/tech/"], .famsheet a[href$="/tech/"]')];
    const more = document.querySelector(".famnav-more");
    if (!links.length) return;
    for (const a of links.concat(more ? [more] : [])) { a.classList.remove("alert-bad", "alert-warn"); const old = a.querySelector(".badge, .more-badge"); if (old) old.remove(); }
    if (!t) return;
    const n = t.stale ? "!" : t.bad || t.warn;
    const title = !n ? "Tech: all OK" : t.stale ? "Tech: the health check has stopped updating" : t.bad ? `Tech: ${t.bad} problem${t.bad === 1 ? "" : "s"}` : `Tech: ${t.warn} warning${t.warn === 1 ? "" : "s"}`;
    for (const a of links) a.title = title;
    if (!n) return;
    const cls = t.stale || t.bad ? "alert-bad" : "alert-warn";
    for (const a of links) { a.classList.add(cls); a.insertAdjacentHTML("beforeend", `<span class="badge" aria-label="${title}">${n}</span>`); }
    // More carries the alert only when the Tech button is hidden on phones (not one of the six kept)
    const techOnPhone = links.some((a) => a.closest(".famnav") && !a.classList.contains("famnav-x"));
    if (more && !techOnPhone) { more.classList.add(cls); more.title = title; more.insertAdjacentHTML("beforeend", `<span class="more-badge" aria-label="${title}">${n}</span>`); }
  }

  // Alex only (/_hub/me sends `deals` to nobody else): the Deals button carries a red count of Black Friday deals rated Great that no one has looked at yet
  // (Deals clears one when its card has been on screen; Black Friday plan phase 3, 2026-11-14). The More button carries it when Deals is hidden on phones.
  function markDeals(d) {
    const links = [...document.querySelectorAll('.famnav a[href$="/deals/"], .famsheet a[href$="/deals/"]')];
    const more = document.querySelector(".famnav-more");
    if (!links.length) return;
    for (const a of links.concat(more ? [more] : [])) { const old = a.querySelector(".deals-badge"); if (old) old.remove(); }
    const n = d && d.great > 0 ? d.great : 0;
    for (const a of links) a.removeAttribute("title");
    if (!n) return;
    const title = `Deals: ${n} Great Black Friday deal${n === 1 ? "" : "s"} you have not seen`;
    const label = n > 9 ? "9+" : String(n);
    for (const a of links) { a.title = title; a.insertAdjacentHTML("beforeend", `<span class="badge deals-badge" aria-label="${title}">${label}</span>`); }
    const onPhone = links.some((a) => a.closest(".famnav") && !a.classList.contains("famnav-x"));
    if (more && !onPhone && !more.querySelector(".more-badge")) more.insertAdjacentHTML("beforeend", `<span class="more-badge deals-badge" aria-label="${title}">${label}</span>`);
  }

  // HB2-8: a count on the Hub pill (and the phone sheet's copy) for things that happened since this person last looked at "Around the house".
  function markUnread(n) {
    for (const a of document.querySelectorAll('.famnav a[href="/"], .famsheet a[href="/"]')) {
      const old = a.querySelector(".unread"); if (old) old.remove();
      if (!(n > 0)) { a.removeAttribute("title"); continue; }
      a.title = `${n} new in Around the house`;
      a.insertAdjacentHTML("beforeend", `<span class="badge unread" aria-label="${n} new in Around the house">${n > 99 ? "99+" : n}</span>`);
    }
  }

  async function start() {
    loadIcons();                     // in parallel with /_hub/me; the bar shows the emoji until it lands
    placeThemeButton();
    let raf = 0;
    new MutationObserver(() => { cancelAnimationFrame(raf); raf = requestAnimationFrame(placeThemeButton); })
      .observe(document.body, { childList: true, subtree: true });
    let v = onHub ? { private: false, adults: false } : { private: true, adults: true }; // off the hub there is no viewer check; Access still gates the link
    if (onHub) {
      try { const me = await (await fetch("/_hub/me", { credentials: "same-origin" })).json(); v = { private: me.private === true, adults: me.adults === true, tiles: me.tiles || null, tech: me.tech || null, deals: me.deals || null, me, extended_apps: me.extended === true ? (Array.isArray(me.extended_apps) ? me.extended_apps : []) : null }; } catch { /* hide */ }
    }
    build(v);
    // An installed app can sit open for hours: re-check the Tech counts when it comes back to the front.
    if (onHub) {
      let last = v.me || {};
      const refresh = async () => {
        try { const me = await (await fetch("/_hub/me", { credentials: "same-origin" })).json(); last = me; markTech(me.tech || null); markDeals(me.deals || null); markBar(me); } catch { /* keep what is shown */ }
      };
      document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") refresh(); });
      // The Deals page tells the bar at once when a Great deal has been seen (it does not wait for the next poll).
      window.addEventListener("famnav:deals", (e) => { const d = { great: Number(e.detail && e.detail.great) || 0 }; markDeals(d); last = { ...last, deals: d }; markBar(last); });
      setInterval(() => { if (document.visibilityState === "visible") refresh(); }, 60000);
    }
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start); else start();
})();
