#!/usr/bin/env node
/*
 * register.js - adds a new app to the shared registries (roadmap B.1 phase 4). Idempotent: running it twice changes
 * nothing the second time. Each edit inserts ONE block at a known anchor; if an anchor is missing it says so and changes nothing
 * in that file (so a reorganised file never gets a blind edit).
 *
 *   node register.js --root C:\Apps --name "Garden Log" --key gardenlog --service GardenLog --port 8813 --accent grass \
 *                    --icon 🌿 --blurb "Plant care."
 *
 * Files touched (all under --root): Hub\src\apps.js, shared\nav.js, shared\tokens.css, scripts\health-collect.ps1,
 * scripts\secrets-probe.ps1, scripts\app-audit.ps1, Hub\deploy\deploy.ps1, Hub\CLAUDE.md, docs\infra\app-port-map.md, and the monorepo's
 * root .gitignore (its top level is an allowlist, so a new app folder is invisible to git until it is named there).
 * The household assistant needs nothing: it reads Hub\src\apps.js and each app's /api/agent.
 */
const fs = require("fs");
const path = require("path");
const { palette } = require("./generate");

function edit(root, rel, fn) {
  const file = path.join(root, rel);
  if (!fs.existsSync(file)) return { file: rel, status: "missing file" };
  const raw = fs.readFileSync(file, "utf8");
  const nl = raw.includes("\r\n") ? "\r\n" : "\n";
  const text = raw.replace(/\r\n/g, "\n");
  const r = fn(text);                       // -> { text } | { skip: reason } | { error: reason }
  if (r.skip) return { file: rel, status: "already there" };
  if (r.error) return { file: rel, status: "ANCHOR NOT FOUND: " + r.error };
  fs.writeFileSync(file, r.text.replace(/\n/g, nl));
  return { file: rel, status: "added" };
}

// Insert `block` before the first line matching `re` (or after, with after=true).
function insert(text, re, block, after = false) {
  const m = re.exec(text);
  if (!m) return null;
  const lineStart = text.lastIndexOf("\n", m.index) + 1;
  const lineEnd = text.indexOf("\n", m.index);
  const at = after ? (lineEnd === -1 ? text.length : lineEnd + 1) : lineStart;
  return text.slice(0, at) + block + text.slice(at);
}

function register(root, v) {
  const pal = palette(root);
  const out = [];
  const q = (s) => JSON.stringify(s);

  out.push(edit(root, "Hub/src/apps.js", (t) => {
    if (t.includes(`key: "${v.key}"`)) return { skip: true };
    const block = `  {
    key: ${q(v.key)}, name: ${q(v.name)}, target: "http://127.0.0.1:${v.port}", private: false,
    today: "/api/today",
    nosearch: "new app: add search: true once it has something to find",
    blurb: ${q(v.blurb)},
    summary: {
      path: "/api/summary",
      read: (d) => ({ stats: [[d.count, "items", ""]], note: d.latest ? \`Latest: \${d.latest}\` : "Nothing here yet." }),
    },
  },
`;
    const r = insert(t, /^\];/m, block);   // the kit: a new app goes at the end of the list
    return r ? { text: r } : { error: "the closing ]; of the app list" };
  }));

  out.push(edit(root, "shared/nav.js", (t) => {
    if (t.includes(`"/${v.key}/"`)) return { skip: true };
    const line = `    ["/${v.key}/", ${q(v.name)}, ${q(v.icon)}, ${q(v.accent)}, ${q(pal[v.accent])}, false, ${q(v.key)}],\n`;
    const r = insert(t, /^\s*\["\/chores\/", "Chores"/m, line, true);
    return r ? { text: r } : { error: 'the "/chores/" line' };
  }));

  // The hub's front-page tile emoji (Hub\test\home-core.test.js wants one for every app): one line after `var ICON = {`.
  out.push(edit(root, "Hub/public/home-core.js", (t) => {
    if (t.split("\n").some((l) => l.trimStart().startsWith(`${v.key}: `))) return { skip: true };
    const r = insert(t, /^\s*var ICON = \{/m, `    ${v.key}: ${q(v.icon)},\n`, true);
    return r ? { text: r } : { error: "the `var ICON = {` line" };
  }));

  out.push(edit(root, "shared/tokens.css", (t) => {
    if (t.includes(`[data-app="${v.key}"]`)) return { skip: true };
    const line = `[data-app=${q(v.key)}]${" ".repeat(Math.max(1, 10 - v.key.length))}{ --accent: var(--${v.accent}); }\n`;
    const r = insert(t, /^\[data-app="trips"\]/m, line, true);
    return r ? { text: r } : { error: 'the [data-app="trips"] line' };
  }));

  out.push(edit(root, "scripts/health-collect.ps1", (t) => {
    if (t.includes(`http://127.0.0.1:${v.port}/healthz`)) return { skip: true };
    const line = `    @('Family apps', '${v.name}', '${v.service}', 'http://127.0.0.1:${v.port}/healthz', $false),\n`;
    const r = insert(t, /^\s*# <<< new apps/m, line);
    return r ? { text: r } : { error: "the '# <<< new apps' line" };
  }));

  out.push(edit(root, "scripts/secrets-probe.ps1", (t) => {
    if (t.includes(`'http://127.0.0.1:${v.port}'`)) return { skip: true };
    let r = insert(t, /^\s*'Family Apps hub'\s*=/m, `    '${v.name}'${" ".repeat(Math.max(1, 17 - v.name.length - 2))}= 'http://127.0.0.1:${v.port}'\n`, true);
    if (!r) return { error: "the hub's target line" };
    // the hub prefix list: add the key before 'tech'
    r = r.replace(/(foreach \(\$k in [^\n]*?)'tech'/, `$1'${v.key}', 'tech'`);
    return { text: r };
  }));

  out.push(edit(root, "scripts/app-audit.ps1", (t) => {
    if (t.includes(`p = ${v.port};`)) return { skip: true };
    const row = `    @{ n = '${v.name}'; s = '${v.service}'; f = 'C:\\Apps\\${v.service}'; p = ${v.port}; k = '${v.key}'; t = '/api/today' },\n`;
    const r = insert(t, /^\s*\$null\s+# <<< new apps/m, row);
    return r ? { text: r } : { error: "the '# <<< new apps' line" };
  }));

  out.push(edit(root, "Hub/deploy/deploy.ps1", (t) => {
    if (new RegExp(`"${v.key}"`).test(t)) return { skip: true };
    const r = t.replace(/(foreach \(\$k in [^\n]*?)"tech"/, `$1"${v.key}", "tech"`);
    return r === t ? { error: 'the foreach list containing "tech"' } : { text: r };
  }));

  out.push(edit(root, ".gitignore", (t) => {
    if (t.split("\n").includes(`!/${v.service}/`)) return { skip: true };
    const r = insert(t, /^# <<< app folders/m, `!/${v.service}/\n`);
    return r ? { text: r } : { error: "the '# <<< app folders' line" };
  }));

  return out;
}

// Remove exactly the lines register() added (matched by key / port), restoring the files.
// Plain string matching (no regular expressions): the names are validated to letters and digits, but this keeps it obvious.
function unregister(root, v) {
  const dropLine = (t, test) => {
    const lines = t.split("\n");
    const i = lines.findIndex(test);
    if (i < 0) return null;
    lines.splice(i, 1);
    return lines.join("\n");
  };
  const lineEdit = (rel, test, after) => edit(root, rel, (t) => {
    let r = dropLine(t, test);
    if (r === null) return { skip: true };
    if (after) r = after(r);
    return { text: r };
  });
  const out = [];

  out.push(edit(root, "Hub/src/apps.js", (t) => {
    const start = t.indexOf(`  {\n    key: ${JSON.stringify(v.key)},`);
    if (start < 0) return { skip: true };
    const end = t.indexOf("\n  },\n", start);
    if (end < 0) return { error: "the end of the new app's entry" };
    return { text: t.slice(0, start) + t.slice(end + "\n  },\n".length) };
  }));
  out.push(lineEdit("shared/nav.js", (l) => l.trimStart().startsWith(`["/${v.key}/",`)));
  out.push(lineEdit("Hub/public/home-core.js", (l) => l.trimStart().startsWith(`${v.key}: `)));
  out.push(lineEdit("shared/tokens.css", (l) => l.startsWith(`[data-app="${v.key}"]`)));
  out.push(lineEdit("scripts/health-collect.ps1", (l) => l.includes(`'http://127.0.0.1:${v.port}/healthz'`)));
  out.push(lineEdit("scripts/secrets-probe.ps1", (l) => l.includes(`= 'http://127.0.0.1:${v.port}'`), (t) => t.replace(`'${v.key}', `, "")));
  out.push(lineEdit("scripts/app-audit.ps1", (l) => l.includes(`p = ${v.port}; k = '${v.key}'`)));
  out.push(edit(root, "Hub/deploy/deploy.ps1", (t) => (t.includes(`"${v.key}", `) ? { text: t.replace(`"${v.key}", `, "") } : { skip: true })));
  out.push(lineEdit(".gitignore", (l) => l === `!/${v.service}/`));
  return out;
}

function parseArgs(argv) {
  const o = {};
  for (let i = 0; i < argv.length; i++) if (argv[i].startsWith("--")) o[argv[i].slice(2)] = argv[++i];
  return o;
}

module.exports = { register, unregister, insert };

if (require.main === module) {
  const o = parseArgs(process.argv.slice(2));
  const root = path.resolve(o.root || path.join(__dirname, "..", ".."));
  const v = { name: o.name, key: o.key, service: o.service, port: Number(o.port), accent: o.accent, icon: o.icon || "🧩", blurb: o.blurb };
  const res = (o.remove ? unregister : register)(root, v);
  for (const r of res) console.log(`${r.status.padEnd(18)} ${r.file}`);
  if (res.some((r) => /ANCHOR|missing/.test(r.status))) process.exit(2);
}
