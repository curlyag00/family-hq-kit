#!/usr/bin/env node
/*
 * generate.js - writes a new family app from templates\ (roadmap B.1 phase 4). Pure file generation: no install, no
 * registration (register.js), no service (new-app.ps1 does those). Safe to run on its own into any folder.
 *
 *   node generate.js --name "Garden Log" --port 8813 --accent grass --blurb "Plant care and watering." --out C:\Apps\GardenLog
 *
 * Every input is validated BEFORE it reaches a template, because the same words land in HTML, JSON, JavaScript comments,
 * PowerShell strings and package.json: no quotes, backticks, dollar signs or braces get through.
 */
const fs = require("fs");
const net = require("net");
const path = require("path");
const zlib = require("zlib");

const TEMPLATES = path.join(__dirname, "templates");
const RESERVED = new Set(["api", "tech", "health", "grammy", "assets", "hub", "shared", "static", "admin", "login", "healthz", "sw", "manifest"]);

function pascal(name) {
  return name.split(/\s+/).map((w) => w[0].toUpperCase() + w.slice(1)).join("");
}

// The accent palette, read from the design system (first occurrence of each "--name: #rrggbb" is the dark theme's).
function palette(root) {
  const css = fs.readFileSync(path.join(root, "shared", "tokens.css"), "utf8");
  const out = {};
  for (const m of css.matchAll(/--([a-z]+):\s*(#[0-9a-fA-F]{6})/g)) if (!(m[1] in out)) out[m[1]] = m[2].toLowerCase();
  const ok = ["ice", "ball", "orange", "red", "purple", "pink", "mint", "fuchsia", "sky", "grass", "gold", "copper", "rose", "oak"];
  return Object.fromEntries(ok.filter((k) => out[k]).map((k) => [k, out[k]]));
}

function appsRegistry(root) {
  const file = path.join(root, "Hub", "src", "apps.js");
  delete require.cache[require.resolve(file)];
  return require(file);
}

// Validate and normalise. Throws Error with a plain message. `root` is C:\Apps (or a test copy of it).
function normalise(o, root) {
  const name = String(o.name || "").trim().replace(/\s+/g, " ");
  if (!/^[A-Za-z][A-Za-z0-9 ]{1,23}$/.test(name)) throw new Error("Name: 2-24 letters, numbers and spaces, starting with a letter.");
  const key = name.toLowerCase().replace(/[^a-z0-9]/g, "");
  if (key.length < 2 || RESERVED.has(key)) throw new Error(`Name: "${key}" is reserved or too short.`);
  const service = pascal(name);
  const port = Number(o.port);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error("Port: a whole number from 1024 to 65535.");
  const blurb = String(o.blurb || "").trim();
  if (!/^[A-Za-z0-9][A-Za-z0-9 .,'&()\/+-]{4,119}$/.test(blurb)) throw new Error("Blurb: 5-120 characters, letters, numbers, spaces and . , ' & ( ) / + - only.");
  const pal = palette(root);
  const accent = String(o.accent || "sky");
  if (!pal[accent]) throw new Error(`Accent: one of ${Object.keys(pal).join(", ")}.`);
  const icon = String(o.icon || "🧩");
  if ([...icon].length > 2 || /[\u0000-\u001f"'`$\\{}<>]/.test(icon)) throw new Error("Icon: one emoji.");
  const out = path.resolve(String(o.out || path.join(root, service)));
  const taken = appsRegistry(root);
  if (taken.some((a) => a.key === key)) throw new Error(`There is already a hub app with the key "${key}".`);
  if (taken.some((a) => String(a.target).endsWith(":" + port))) throw new Error(`Port ${port} is already used by another family app.`);
  if (fs.existsSync(out) && fs.readdirSync(out).length) throw new Error(`${out} already exists and is not empty.`);
  return { name, key, service, port, blurb, accent, accentHex: pal[accent], icon, out, envPrefix: key.toUpperCase() };
}

function portFree(port) {
  return new Promise((resolve) => {
    const s = net.createServer();
    s.once("error", () => resolve(false));
    s.once("listening", () => s.close(() => resolve(true)));
    s.listen(port, "127.0.0.1");
  });
}

// ---- PNG icons (no dependencies): the app's accent circle on the family background
function crc32(buf) {
  let c, crc = 0xffffffff;
  for (let n = 0; n < buf.length; n++) {
    c = (crc ^ buf[n]) & 0xff;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crc = (crc >>> 8) ^ c;
  }
  return (crc ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}
function png(size, bgHex, fgHex) {
  const hex = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
  const bg = hex(bgHex), fg = hex(fgHex);
  const rows = [];
  const R = size * 0.26, c = size / 2;
  for (let y = 0; y < size; y++) {
    const row = Buffer.alloc(1 + size * 3);
    for (let x = 0; x < size; x++) {
      const d = Math.hypot(x + 0.5 - c, y + 0.5 - c);
      const a = Math.max(0, Math.min(1, R - d + 0.5));          // 1px soft edge
      for (let k = 0; k < 3; k++) row[1 + x * 3 + k] = Math.round(bg[k] * (1 - a) + fg[k] * a);
    }
    rows.push(row);
  }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4); ihdr[8] = 8; ihdr[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", zlib.deflateSync(Buffer.concat(rows))), chunk("IEND", Buffer.alloc(0))]);
}

function walk(dir, base = dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name), base) : [path.relative(base, path.join(dir, e.name))]));
}

function generate(v) {
  const tokens = {
    NAME: v.name, KEY: v.key, SERVICE: v.service, PORT: String(v.port), BLURB: v.blurb, ACCENT: v.accent, ACCENTHEX: v.accentHex,
    ENVPREFIX: v.envPrefix, DATE: new Date().toLocaleDateString("en-CA", { timeZone: "America/Chicago" }),
  };
  const written = [];
  for (const rel of walk(TEMPLATES)) {
    const text = fs.readFileSync(path.join(TEMPLATES, rel), "utf8").replace(/\{\{([A-Z]+)\}\}/g, (m, k) => {
      if (!(k in tokens)) throw new Error(`template ${rel} uses unknown token ${m}`);
      return tokens[k];
    });
    const dest = path.join(v.out, rel.replace(/(^|[\\/])_gitignore$/, "$1.gitignore"));
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, text);
    written.push(path.relative(v.out, dest).split(path.sep).join("/"));
  }
  fs.writeFileSync(path.join(v.out, "public", "icon-192.png"), png(192, "#0b1220", v.accentHex));
  fs.writeFileSync(path.join(v.out, "public", "icon-512.png"), png(512, "#0b1220", v.accentHex));
  written.push("public/icon-192.png", "public/icon-512.png");
  // The marker lets remove-app.ps1 know this folder was scaffolded (and by what), and refuse to touch any other app.
  fs.writeFileSync(path.join(v.out, ".scaffold.json"), JSON.stringify({ scaffolded: tokens.DATE, name: v.name, key: v.key, service: v.service, port: v.port, accent: v.accent, icon: v.icon, blurb: v.blurb }, null, 2) + "\n");
  written.push(".scaffold.json");
  return written;
}

function parseArgs(argv) {
  const o = {};
  for (let i = 0; i < argv.length; i++) if (argv[i].startsWith("--")) o[argv[i].slice(2)] = argv[++i];
  return o;
}

module.exports = { normalise, generate, portFree, palette, png, pascal };

if (require.main === module) {
  (async () => {
    const o = parseArgs(process.argv.slice(2));
    const root = path.resolve(o.root || path.join(__dirname, "..", ".."));
    const v = normalise(o, root);
    if (!(await portFree(v.port))) throw new Error(`Port ${v.port} is in use on this machine.`);
    if (o.dry) { console.log(JSON.stringify({ ...v, dry: true }, null, 2)); return; }   // validate only: nothing is written
    const files = generate(v);
    console.log(JSON.stringify({ ...v, files }, null, 2));
  })().catch((e) => { console.error("ERROR: " + e.message); process.exit(1); });
}
