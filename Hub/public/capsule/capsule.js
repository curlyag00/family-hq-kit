// capsule.js - the time capsule page (2026-12-11). Who may write, seal, set a birth date or open is decided by the hub
// (src/capsule.js); this file only draws /_hub/capsule. A letter being written lives only in its text box: no draft is saved
// in the browser either, because no plain copy is kept anywhere. CapsuleView.kidHtml / lettersHtml are plain so a test can run them.
(function () {
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const long = (iso) => (iso ? new Date(iso + "T12:00:00Z").toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric", timeZone: "UTC" }) : "");
  const plural = (n, w) => `${n} ${w}${n === 1 ? "" : "s"}`;

  // One kid's card. s = the whole /_hub/capsule answer, k = one of s.kids.
  function kidHtml(s, k) {
    const parent = s.role === "parent";
    let h = `<section class="card cap-kid" data-kid="${esc(k.id)}"><h2>${esc(s.role === "kid" ? "Your capsule" : k.name)}</h2>`;
    h += `<div class="cap-count">${esc(plural(k.letters, "letter"))}${k.opens ? `, ${k.opened ? "opened" : "opens"} ${esc(long(k.opens))}` : ""}</div>`;
    if (k.writers && k.writers.length) h += `<div class="cap-who">${k.writers.map((w) => `<span class="tag${w.sealed ? " done" : ""}">${esc(w.name)}${w.sealed ? ": sealed" : ""}</span>`).join("")}</div>`;
    if (parent) {
      if (k.birth_locked) h += `<p class="muted">Born ${esc(long(k.birth))}. The date is locked now that letters are sealed.</p>`;
      else h += `<div class="cap-birth"><label for="b-${esc(k.id)}">Birth date (only Alex and Sam see this)</label>`
        + `<input type="date" id="b-${esc(k.id)}" value="${esc(k.birth || "")}"><button type="button" class="btn small" data-birth="${esc(k.id)}">Save</button></div>`;
    } else if (!k.opens) h += `<p class="muted">Ask Mom or Dad to add your birth date so your capsule knows when to open.</p>`;
    if (k.opened && s.role === "kid") h += `<div class="form-actions"><button type="button" class="btn primary" data-open="1">Open my letters</button></div><div id="opened"></div>`;
    else if (s.window.open && k.mine.can_write && !k.mine.wrote && k.opens && !k.opened) {
      const to = s.role === "kid" ? "your grown-up self" : k.name;
      h += `<div class="cap-write"><label for="t-${esc(k.id)}">Your ${esc(s.window.year)} letter to ${esc(to)}</label>`
        + `<textarea id="t-${esc(k.id)}" maxlength="20000" placeholder="${esc(s.role === "kid" ? "Dear future me," : `Dear ${k.name},`)}"></textarea>`
        + `<p class="muted">Once you seal it, nobody can read or change it until ${esc(long(k.opens))}. Print it first if you want a copy for the safe.</p>`
        + `<div class="form-actions"><button type="button" class="btn" data-print="${esc(k.id)}">Print for the safe</button>`
        + `<button type="button" class="btn primary" data-seal="${esc(k.id)}">Seal until ${esc(long(k.opens))}</button></div></div>`;
    } else if (s.window.open && k.mine.wrote) h += `<p class="muted">Your ${esc(s.window.year)} letter is sealed.</p>`;
    return h + `</section>`;
  }

  // The opened capsule: letters oldest first, then each year's snapshot.
  function lettersHtml(o) {
    let h = o.letters.map((l) => `<article class="cap-letter"><div class="from">From ${esc(l.from)}, ${esc(long(l.written))}</div><div class="text">${esc(l.text)}</div></article>`).join("");
    h += o.snapshots.map((sn) => `<section class="card cap-snap"><h2>${esc(o.name)} in ${esc(sn.year)}</h2>`
      + sn.apps.map((a) => `<div class="kv"><b>${esc(a.name)}</b>${(a.cards || []).map((c) => `<div>${esc(c.big)} ${esc(c.small)}</div>`).join("")}</div>`).join("") + `</section>`).join("");
    return h || `<p class="muted">The capsule is empty.</p>`;
  }

  function printHtml(s, k, text) {
    return `<h1>To ${esc(k.name)}, to open on ${esc(long(k.opens))}</h1><div class="meta">From ${esc(s.me)}, ${esc(long(s.today))}. Sealed in the Family HQ time capsule.</div><div class="text">${esc(text)}</div>`;
  }

  const api = { kidHtml, lettersHtml, printHtml };
  if (typeof module !== "undefined") module.exports = api;
  if (typeof document === "undefined") return;

  const box = document.getElementById("cap");
  let state = null;
  const say = (m) => (window.familyUI && familyUI.toast ? familyUI.toast(m) : null);
  async function call(method, url, body) {
    const r = await fetch(url, { method, credentials: "same-origin", cache: "no-store", headers: body ? { "Content-Type": "application/json" } : {}, body: body ? JSON.stringify(body) : undefined });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
    return j;
  }
  async function load() {
    try { state = await call("GET", "/_hub/capsule"); }
    catch (e) { box.innerHTML = `<div class="card state-error"><p>${esc(e.message)}</p></div>`; return; }
    const w = state.window;
    document.getElementById("lede").textContent = w.open ? `Writing is open until the end of ${long(w.to)}. Each letter is sealed until its kid turns 18.`
      : `Writing opens on ${long(w.next)}. Each letter is sealed until its kid turns 18.`;
    box.innerHTML = state.kids.length ? state.kids.map((k) => kidHtml(state, k)).join("") : `<div class="card empty"><p>No kids in the household list yet.</p></div>`;
  }
  box.addEventListener("click", async (e) => {
    const b = e.target.closest("button");
    if (!b) return;
    const k = state && state.kids.find((x) => x.id === (b.dataset.birth || b.dataset.seal || b.dataset.print));
    if (b.dataset.print && k) {
      const t = document.getElementById(`t-${k.id}`).value.trim();
      if (!t) return say("Write the letter first.");
      document.getElementById("print").innerHTML = printHtml(state, k, t);
      window.print();
      document.getElementById("print").innerHTML = "";   // nothing left in the page once printed
      return;
    }
    if (b.dataset.birth && k) {
      try { await call("PUT", `/_hub/capsule/birth/${k.id}`, { date: document.getElementById(`b-${k.id}`).value }); say("Saved."); load(); } catch (err) { say(err.message); }
      return;
    }
    if (b.dataset.seal && k) {
      const ta = document.getElementById(`t-${k.id}`);
      if (!ta.value.trim()) return say("Write the letter first.");
      const ok = window.familyUI ? await familyUI.confirm(`Seal this letter until ${long(k.opens)}?`, { confirmLabel: "Seal it", title: `Seal until ${long(k.opens)}?` }) : true;
      if (!ok) return;
      b.disabled = true;
      try { await call("POST", `/_hub/capsule/seal/${k.id}`, { text: ta.value }); ta.value = ""; say("Sealed."); load(); }
      catch (err) { b.disabled = false; say(err.message); }
      return;
    }
    if (b.dataset.open) {
      b.disabled = true;
      const out = document.getElementById("opened");
      out.innerHTML = `<p class="muted">Opening…</p>`;
      try { out.innerHTML = lettersHtml(await call("GET", "/_hub/capsule/open")); b.hidden = true; }
      catch (err) { out.innerHTML = `<p class="state-error">${esc(err.message)}</p>`; b.disabled = false; }
    }
  });
  load();
})();
