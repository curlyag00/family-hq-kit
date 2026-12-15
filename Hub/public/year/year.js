// year.js - "Your 2026" (2026-12-10): draws /_hub/year as a stack of cards. Rules (who sees what, no money) are the hub's (src/year.js);
// this file only lays out what came back. YearView.stack(data, "mine" | "family") is plain so the test can run it.
(function () {
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const card = (big, small, cls = "", app = "") => `<section class="yr-card ${cls}"${app ? ` data-app="${esc(app)}"` : ""}>${big ? `<div class="yr-big">${esc(big)}</div>` : ""}<div class="yr-small">${esc(small)}</div></section>`;
  const sections = (list) => list.map((s) => card(s.name, "", "yr-app", s.key).replace('<div class="yr-small"></div>', "") + s.cards.map((c) => card(c.big, c.small, "", s.key)).join("")).join("");

  // -> HTML for one stack. mine: the person's own year (a kid's ends with the family totals); family: "Parker family <year>" (Alex and Sam).
  function stack(d, which) {
    const y = d.year, next = y + 1;
    if (which === "family") {
      if (!d.family.length) return card(String(y), "The Parker family's year", "yr-title") + card("", `Nothing to add up yet. See you in ${next}!`, "yr-end");
      return card(String(y), "The Parker family's year, all of us together", "yr-title") + sections(d.family) + card(`Here's to ${next}`, "Thanks for a great year, everyone.", "yr-title yr-end");
    }
    if (!d.mine.length) return card(String(y), `${d.name || "Your"}'s year in the family apps`, "yr-title") + card(`See you in ${next}`, "Nothing to look back on in the apps this year. Play a puzzle, finish a chore or log a ride and next year's stack starts there.", "yr-end");
    let html = card(String(y), `${d.name}'s year in the family apps`, "yr-title") + sections(d.mine);
    if (!d.family_stack && d.family.length) html += card("And all of us", `The whole Parker family in ${y}`, "yr-title") + sections(d.family);
    return html + card(`See you in ${next}`, "That's your year. Thanks for being part of it.", "yr-title yr-end");
  }
  const api = { stack };
  if (typeof module === "object" && module.exports) module.exports = api;
  if (typeof window === "undefined") return;
  window.YearView = api;

  const body = document.getElementById("body"), tabs = document.getElementById("tabs");
  const y = new URLSearchParams(location.search).get("y");
  let data = null;
  function show(which) {
    for (const b of tabs.querySelectorAll("button")) b.setAttribute("aria-pressed", String(b.dataset.tab === which));
    body.innerHTML = stack(data, which);
    window.scrollTo(0, 0);
  }
  tabs.addEventListener("click", (e) => { const b = e.target.closest("button[data-tab]"); if (b && data) show(b.dataset.tab); });
  (async () => {
    try {
      const r = await fetch("/_hub/year" + (y && /^\d{4}$/.test(y) ? "?y=" + y : ""), { credentials: "same-origin", cache: "no-store" });
      if (!r.ok) throw new Error(r.status === 401 ? "Sign in first." : "HTTP " + r.status);
      data = await r.json();
      document.getElementById("head").textContent = `Your ${data.year}`;
      document.title = `Your ${data.year} · Family HQ`;
      document.getElementById("famTab").textContent = `Parker family ${data.year}`;
      tabs.hidden = !data.family_stack;
      show(new URLSearchParams(location.search).get("stack") === "family" && data.family_stack ? "family" : "mine");
    } catch (e) { body.innerHTML = card("", `Couldn't load it: ${e.message}`); }
  })();
})();
