#!/usr/bin/env node
// scale-card.js - the house in 3D (2026-12-14): makes public/scale-card.stl, the 20 cm scale card for the P1S. A 220 x 40 x 1.6 mm card with
// two raised bars whose CENTRES are exactly 200 mm apart: in a scan, tap the middle of each bar (House > 3D > Set scale).
// Print flat, 0.2 mm layers, any filament; a dark filament on a light floor (or the other way) shows best in a scan.
//   node tools/scale-card.js            writes public/scale-card.stl
"use strict";
const fs = require("fs");
const path = require("path");

const CARD = { w: 220, d: 40, h: 1.6 };
const BAR = { w: 6, h: 1.2 };             // raised end bars, full depth of the card
const CENTRES = [10, 210];                // mm from the left edge: 200 mm apart

// An axis-aligned box -> 12 facets [{ n, v: [a, b, c] }], outward normals, counter-clockwise from outside.
function box(x0, y0, z0, x1, y1, z1) {
  const p = (x, y, z) => [x, y, z];
  const q = (n, a, b, c, d) => [{ n, v: [a, b, c] }, { n, v: [a, c, d] }];
  return [
    ...q([0, 0, -1], p(x0, y0, z0), p(x0, y1, z0), p(x1, y1, z0), p(x1, y0, z0)),
    ...q([0, 0, 1], p(x0, y0, z1), p(x1, y0, z1), p(x1, y1, z1), p(x0, y1, z1)),
    ...q([0, -1, 0], p(x0, y0, z0), p(x1, y0, z0), p(x1, y0, z1), p(x0, y0, z1)),
    ...q([0, 1, 0], p(x0, y1, z0), p(x0, y1, z1), p(x1, y1, z1), p(x1, y1, z0)),
    ...q([-1, 0, 0], p(x0, y0, z0), p(x0, y0, z1), p(x0, y1, z1), p(x0, y1, z0)),
    ...q([1, 0, 0], p(x1, y0, z0), p(x1, y1, z0), p(x1, y1, z1), p(x1, y0, z1)),
  ];
}

function facets() {
  const out = box(0, 0, 0, CARD.w, CARD.d, CARD.h);
  for (const c of CENTRES) out.push(...box(c - BAR.w / 2, 0, CARD.h, c + BAR.w / 2, CARD.d, CARD.h + BAR.h));
  return out;
}

function stl(list = facets()) {
  const f = (n) => (Math.round(n * 1e4) / 1e4).toString();
  const lines = ["solid house_scale_card_20cm"];
  for (const t of list) {
    lines.push(`  facet normal ${t.n.map(f).join(" ")}`, "    outer loop");
    for (const v of t.v) lines.push(`      vertex ${v.map(f).join(" ")}`);
    lines.push("    endloop", "  endfacet");
  }
  lines.push("endsolid house_scale_card_20cm", "");
  return lines.join("\n");
}

module.exports = { CARD, BAR, CENTRES, facets, stl };
if (require.main === module) {
  const out = path.join(__dirname, "..", "public", "scale-card.stl");
  fs.writeFileSync(out, stl());
  console.log(`wrote ${out}`);
}
