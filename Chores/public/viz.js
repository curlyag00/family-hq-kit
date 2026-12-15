// Chores pictures (CH-5): the piggy-bank jar, the rotation ring and the payday count-up. Pure functions + inline SVG strings, no DOM, so
// test/viz.test.js can load this file in Node. Colours are design tokens only. NEVER pass another kid's money in here: the jar takes the
// viewer's OWN cents, the ring takes names only.
(function (root) {
  const JAR_FULL_CENTS = 2000;                       // a full jar is $20; more than that just stays full
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const money = (c) => `$${((Number(c) || 0) / 100).toFixed((Number(c) || 0) % 100 === 0 ? 0 : 2)}`;

  // 0..1 of the jar that is filled. A little is always visible so a $1 jar does not look empty.
  function jarLevel(cents) {
    const c = Number(cents) || 0;
    if (c <= 0) return 0;
    return Math.max(0.08, Math.min(1, c / JAR_FULL_CENTS));
  }

  // "Payday is today" / "Payday is tomorrow" / "Payday in 3 days"
  function paydayText(days) {
    const d = Number(days);
    if (!Number.isFinite(d) || d < 0) return "";
    return d === 0 ? "Payday is today" : d === 1 ? "Payday is tomorrow" : `Payday in ${d} days`;
  }

  function jarSvg(cents) {
    const lvl = jarLevel(cents), bottom = 92, h = 58, fillH = Math.round(h * lvl);
    const label = `Your jar holds ${money(cents)}, coming on Sunday.`;
    const body = "M18 34 h44 l4 8 v40 a8 8 0 0 1 -8 8 h-36 a8 8 0 0 1 -8 -8 v-40 z";
    return `<svg class="jar" viewBox="0 0 80 100" width="84" height="105" role="img" aria-label="${esc(label)}">
      <title>${esc(label)}</title>
      <clipPath id="jarclip"><path d="${body}"/></clipPath>
      <rect x="14" y="${bottom - fillH}" width="56" height="${fillH}" fill="var(--good)" opacity=".85" clip-path="url(#jarclip)"/>
      <path d="${body}" fill="none" stroke="var(--muted)" stroke-width="2.5" stroke-linejoin="round"/>
      <rect x="16" y="24" width="48" height="9" rx="3" fill="none" stroke="var(--muted)" stroke-width="2.5"/>
    </svg>`;
  }

  // kids: [{ kid, state: "turn" | "waits" }]. One dot per kid around a ring; the kids who can say yes now are filled.
  function ringSvg(kids) {
    const n = kids.length;
    if (!n) return "";
    const cx = 36, cy = 36, r = 24;
    const pts = kids.map((k, i) => {
      const a = (-Math.PI / 2) + (2 * Math.PI * i) / n;
      return { k, x: +(cx + r * Math.cos(a)).toFixed(1), y: +(cy + r * Math.sin(a)).toFixed(1) };
    });
    const turn = kids.filter((k) => k.state === "turn").map((k) => k.kid), waits = kids.filter((k) => k.state !== "turn").map((k) => k.kid);
    const label = (turn.length ? `${turn.join(" and ")} can take it now.` : "Nobody can take it right now.") + (waits.length ? ` ${waits.join(" and ")} wait${waits.length === 1 ? "s" : ""}.` : "");
    return `<svg class="ring" viewBox="0 0 72 72" width="64" height="64" role="img" aria-label="${esc(label)}"><title>${esc(label)}</title>
      <circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="var(--line)" stroke-width="2"/>
      ${pts.map((p) => {
        const on = p.k.state === "turn";
        return `<circle cx="${p.x}" cy="${p.y}" r="8" fill="${on ? "var(--good)" : "var(--surface)"}" stroke="${on ? "var(--good)" : "var(--muted)"}" stroke-width="2"/>` +
          `<text x="${p.x}" y="${p.y + 3.5}" text-anchor="middle" font-size="10" font-weight="700" fill="${on ? "var(--surface)" : "var(--muted)"}">${esc(String(p.k.kid).slice(0, 1).toUpperCase())}</text>`;
      }).join("")}
    </svg>`;
  }

  // ---- Visual polish v3 (2026-12-05): the kid page's tiles and headline card.
  // An emoji for a chore tile, from words in its name.
  const ICONS = [[/mow/i, "🌱"], [/edg|weed|trim/i, "✂️"], [/blow|leaf|leaves|rake/i, "🍂"], [/car|truck/i, "🚗"], [/aquarium|fish|tank/i, "🐠"],
    [/hot ?tub|pool|spa/i, "♨️"], [/patio|porch|deck|sweep/i, "🧹"], [/dish|kitchen/i, "🍽️"], [/vacuum/i, "🌀"], [/laundry|fold/i, "🧺"],
    [/window|glass/i, "🪟"], [/dog|cat|pet/i, "🐾"], [/garden|plant|water/i, "🪴"], [/trash|bin|garbage/i, "🗑️"], [/bath|toilet/i, "🛁"]];
  function choreIcon(name) { const hit = ICONS.find(([re]) => re.test(String(name || ""))); return hit ? hit[1] : "⭐"; }
  // A colour per chore (design tokens only), the same every time for the same name.
  const COLORS = ["var(--grass)", "var(--sky)", "var(--orange)", "var(--fuchsia)", "var(--mint)", "var(--rose)", "var(--purple)", "var(--gold)"];
  function choreColor(name) { let h = 0; for (const c of String(name || "")) h = (h * 31 + c.codePointAt(0)) >>> 0; return COLORS[h % COLORS.length]; }

  // A kid's jobs (GET api/board `jobs`, each with `you`) as tiles: what needs them first. A job a brother or sister holds ("taken") is not a tile.
  const KID_ORDER = { holding: 0, can_take: 1, waiting_approval: 2, passed: 3 };
  function kidTiles(jobs) {
    return (jobs || []).filter((j) => j.you !== "taken").map((j) => {
      const k = j.you in KID_ORDER ? j.you : "waits";
      const pill = k === "holding" ? { cls: "todo", text: "To do" } : k === "can_take" ? { cls: "warn", text: "Your turn" }
        : k === "waiting_approval" ? { cls: "good", text: "Done · checking" } : k === "passed" ? { cls: "quiet", text: "You passed" } : { cls: "quiet", text: "Not your turn" };
      return { job: j, kind: k, pill, icon: choreIcon(j.name), rank: k in KID_ORDER ? KID_ORDER[k] : 4 };
    }).sort((a, b) => a.rank - b.rank);
  }
  // The headline card's job: the first one they hold, else the first that is their turn to take (null: nothing for them right now).
  function kidNext(jobs) { const t = kidTiles(jobs).find((x) => x.kind === "holding" || x.kind === "can_take"); return t || null; }

  const api = { JAR_FULL_CENTS, jarLevel, paydayText, jarSvg, ringSvg, choreIcon, choreColor, kidTiles, kidNext };
  if (typeof module !== "undefined" && module.exports) module.exports = api; else root.choresViz = api;
})(typeof window !== "undefined" ? window : globalThis);
