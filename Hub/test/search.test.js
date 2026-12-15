const test = require("node:test");
const assert = require("node:assert");
const http = require("http");

const seen = [];
let mode = "ok";
const fake = http.createServer((req, res) => {
  const u = new URL(req.url, "http://x");
  seen.push({ url: req.url, email: req.headers["cf-access-authenticated-user-email"] });
  if (u.pathname !== "/api/search") { res.writeHead(404); return res.end("{}"); }
  if (mode === "down") { res.writeHead(500); return res.end("{}"); }
  res.writeHead(200, { "Content-Type": "application/json" });
  const q = u.searchParams.get("q");
  res.end(JSON.stringify({ results: [
    { kind: "Thing", title: `Oven for ${q}`, detail: "Kitchen · GE", link: "#things" },
    { kind: "Trip", title: "Beach <b>week</b>", link: "#trip/4" },
    { title: "Hostile 1", link: "javascript:alert(1)" },
    { title: "Hostile 2", link: "//evil.example/x" },
    { title: "Hostile 3", link: "https://evil.example/x" },                  // https only when the app says external
    { kind: "Deal", title: "A deal", link: "https://slickdeals.net/f/1-x", external: true },
    { title: "", link: "#x" }, null, "junk",
    ...Array.from({ length: 12 }, (_, i) => ({ title: `Extra ${i}`, link: "" })),
  ] }));
});
let hub, base;
test.before(async () => {
  await new Promise((r) => fake.listen(0, "127.0.0.1", r));
  const target = `http://127.0.0.1:${fake.address().port}`;
  const apps = require("../src/apps");
  apps.length = 0;
  apps.push({ key: "house", name: "House", blurb: "Upkeep and appliances.", target, private: false, search: true });
  apps.push({ key: "vault", name: "Vault", blurb: "Oven money.", target, private: true, search: true });
  apps.push({ key: "quiet", name: "Quiet", blurb: "no search here", target, private: false });
  apps.push({ key: "broken", name: "Broken", blurb: "x", target: "http://127.0.0.1:1", private: false, search: true });
  const { app } = require("../src/server");
  hub = app.listen(0); await new Promise((r) => hub.once("listening", r));
  base = `http://127.0.0.1:${hub.address().port}`;
});
test.after(() => { hub.close(); fake.close(); });
const get = async (q, email) => (await fetch(`${base}/_hub/search?q=${encodeURIComponent(q)}`, { headers: email ? { "Cf-Access-Authenticated-User-Email": email } : {} })).json();

test("asks every app that opted in, as the viewer, and rewrites links into the hub", async () => {
  seen.length = 0;
  const j = await get("oven", "kid@example.com");
  const house = j.groups.find((g) => g.key === "house");
  assert.deepStrictEqual(house.results.slice(0, 2).map((r) => [r.kind, r.title, r.detail, r.link]), [
    ["Thing", "Oven for oven", "Kitchen · GE", "/house/#things"],
    ["Trip", "Beach b week /b", "", "/house/#trip/4"]]);
  assert.ok(seen.every((s) => s.email === "kid@example.com"), "the viewer's email goes along");
  assert.ok(seen.every((s) => /^\/api\/search\?q=oven$/.test(s.url)));
});

test("who may see an app decides whether it is even asked; the hub also finds apps by name and blurb", async () => {
  const kid = await get("oven", "kid@example.com");
  assert.ok(!kid.groups.some((g) => g.key === "vault"), "a private app's results never reach a kid");
  assert.deepStrictEqual(kid.groups.find((g) => g.key === "hub"), undefined, "'oven' is in the private Vault's blurb, which a kid cannot see either");
  const alex = await get("oven", "alex@example.com");
  assert.ok(alex.groups.some((g) => g.key === "vault"));
  const apps = await get("upkeep", "kid@example.com");
  assert.deepStrictEqual(apps.groups.find((g) => g.key === "hub").results.map((r) => [r.title, r.link]), [["House", "/house/"]]);
});

test("hostile links are dropped, an external https link only when the app says so, at most 8 hits per app", async () => {
  const j = await get("oven", "alex@example.com");
  const titles = j.groups.find((g) => g.key === "house").results.map((r) => r.title);
  assert.ok(!titles.some((t) => /Hostile/.test(t)), titles.join("|"));
  const deal = j.groups.find((g) => g.key === "house").results.find((r) => r.title === "A deal");
  assert.deepStrictEqual([deal.link, deal.external], ["https://slickdeals.net/f/1-x", true]);
  assert.ok(j.groups.every((g) => g.key === "hub" || g.results.length <= 8));
});

test("an app that is down is listed, never fatal; short or empty queries ask nobody", async () => {
  const j = await get("oven", "kid@example.com");
  assert.deepStrictEqual(j.errors.map((e) => e.app), ["broken"]);
  assert.ok(j.groups.length >= 1);
  seen.length = 0;
  assert.deepStrictEqual(await get("a", "kid@example.com"), { q: "", groups: [], errors: [] });
  assert.deepStrictEqual(await get("   ", "kid@example.com"), { q: "", groups: [], errors: [] });
  assert.strictEqual(seen.length, 0);
  mode = "down";
  const down = await get("oven", "kid@example.com");
  assert.ok(down.errors.some((e) => e.app === "house" && /500/.test(e.error)));
  mode = "ok";
});

test("HB2-5 ranking: exact and prefix title matches first inside a group, the group with the best match first", () => {
  const S = require("../src/search");
  assert.deepStrictEqual([S.score("Oven", "oven"), S.score("Oven rack", "oven"), S.score("Gas oven", "oven"), S.score("Stovetop", "oven")], [3, 2, 1, 0]);
  const g = S.rank([
    { key: "a", name: "A", results: [{ title: "Gas oven" }, { title: "Oven" }, { title: "Oven rack" }] },
    { key: "b", name: "B", results: [{ title: "Nothing" }] },
    { key: "c", name: "C", results: [{ title: "Oven" }] },
  ], "oven");
  assert.deepStrictEqual(g.map((x) => x.key), ["a", "c", "b"]);
  assert.deepStrictEqual(g[0].results.map((r) => r.title), ["Oven", "Oven rack", "Gas oven"]);
  assert.ok(!("best" in g[0]));
});

test("HB-2: search() applies the ranking, and recents break a tie between groups", async () => {
  const S = require("../src/search");
  const mk = (title) => ({ ok: true, json: async () => ({ results: [{ title, link: "" }] }) });
  const apps = [
    { key: "a", name: "Aaa", blurb: "", target: "http://a", search: true },
    { key: "b", name: "Bbb", blurb: "", target: "http://b", search: true },
  ];
  const fetchImpl = async () => mk("Oven");
  const deps = { apps, canSee: () => true, hubPath: (k, p) => `/${k}/${p}`, fetchImpl };
  const plain = await S.search("oven", "kid", null, deps);
  assert.deepStrictEqual(plain.groups.map((g) => g.key), ["a", "b"]);
  const recent = await S.search("oven", "kid", null, { ...deps, recents: ["b", "a"] });
  assert.deepStrictEqual(recent.groups.map((g) => g.key), ["b", "a"]);
  const mixed = await S.search("oven", "kid", null, { ...deps, fetchImpl: async (u) => mk(String(u).includes("//a") ? "Gas oven" : "Oven") });
  assert.deepStrictEqual(mixed.groups.map((g) => g.key), ["b", "a"]);
});
