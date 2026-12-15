// netguard: every way of writing a house address must be refused (CR-1, 2026-12-07). The mapped / NAT64 / 6to4 / site-local forms
// below all passed the old Recipes and Deals checks; [::ffff:127.0.0.1] and [::ffff:7f00:1] reached a loopback server.
const test = require("node:test");
const assert = require("node:assert");
const http = require("http");
const ng = require("../netguard");

test("private and odd addresses are refused, in every spelling", () => {
  const priv = [
    "127.0.0.1", "10.1.2.3", "10.20.4.59", "172.16.0.1", "169.254.1.1", "100.64.0.1", "0.0.0.0", "224.0.0.1", "255.255.255.255",
    "::", "::1", "fe80::1", "fd00::1", "fc00::1", "ff02::1",
    "::ffff:127.0.0.1", "::ffff:7f00:1", "[::ffff:7f00:1]", "::ffff:c0a8:425", "::ffff:10.20.1.1", "0:0:0:0:0:ffff:7f00:1",
    "::127.0.0.1", "::7f00:1",
    "64:ff9b::7f00:1", "64:ff9b::10.20.4.59", "64:ff9b:1::1",
    "fec0::1", "feff::1",
    "2002:7f00:1::", "2002:c0a8:425::1",
    "2001::1", "2001:db8::1", "100::1",
    "fe80::1%eth0", "garbage", "", "1.2.3", "300.1.1.1",
  ];
  for (const a of priv) assert.strictEqual(ng.isPrivateAddress(a), true, a);
});

test("ordinary public addresses pass, including the public forms of the embedding ranges", () => {
  for (const a of ["8.8.8.8", "93.184.216.34", "2606:4700::1111", "::ffff:8.8.8.8", "::ffff:808:808", "64:ff9b::808:808", "2002:808:808::1", "2a00:1450:4001::200e"]) {
    assert.strictEqual(ng.isPrivateAddress(a), false, a);
  }
});

test("house hostnames are refused, with or without a trailing dot", () => {
  for (const h of ["localhost", "localhost.", "LOCALHOST", "foo.localhost", "nas.local", "x.internal", "printer.lan", "hub.home.arpa", ""]) assert.strictEqual(ng.isBlockedHostname(h), true, h);
  for (const h of ["example.com", "localhost.example.com", "lan.example.com"]) assert.strictEqual(ng.isBlockedHostname(h), false, h);
  for (const h of ["[::ffff:7f00:1]", "127.0.0.1", "localhost.", "[fec0::1]"]) assert.throws(() => ng.checkHost(h), /public internet/, h);
  assert.doesNotThrow(() => ng.checkHost("example.com"));
});

test("URL parsing cannot sneak past: every bracketed form from the review", () => {
  for (const raw of ["http://[::ffff:127.0.0.1]/", "http://[::ffff:7f00:1]/", "http://[::127.0.0.1]/", "http://[64:ff9b::7f00:1]/", "http://[fec0::1]/",
    "http://[2002:7f00:1::]/", "http://[::ffff:c0a8:425]/", "http://localhost./", "http://foo.localhost/", "http://2130706433/", "http://0x7f.1/", "http://127.1/"]) {
    assert.throws(() => ng.checkHost(new URL(raw).hostname), /public internet/, raw);
  }
});

test("safeLookup refuses a name whose answers include a house address", async () => {
  const look = (name) => new Promise((res) => ng.safeLookup(name, {}, (err, addr) => res(err ? err.code || err.message : addr)));
  assert.strictEqual(await look("localhost"), "EPRIVATE");
});

test("guardedGet never reaches a loopback server, by literal or by name", async (t) => {
  let hits = 0;
  const srv = http.createServer((req, res) => { hits++; res.end("secret"); });
  await new Promise((r) => srv.listen(0, "::", r));
  t.after(() => srv.close());
  const port = srv.address().port;
  for (const u of [`http://127.0.0.1:${port}/`, `http://[::ffff:127.0.0.1]:${port}/`, `http://[::ffff:7f00:1]:${port}/`, `http://[::1]:${port}/`, `http://localhost:${port}/`, `http://localhost.:${port}/`]) {
    await assert.rejects(ng.guardedGet(u, { timeoutMs: 2000 }), /public internet/, u);
  }
  // a name that resolves into the house (a resolver that lies) is refused at connect time
  const lying = (h, o, cb) => { if (typeof o === "function") cb = o; require("dns").lookup("127.0.0.1", { all: true }, (e, a) => (a.some((x) => ng.isPrivateAddress(x.address)) ? cb(Object.assign(new Error(ng.REFUSED), { code: "EPRIVATE" })) : cb(null, a))); };
  await assert.rejects(ng.guardedGet(`http://shop.example.com:${port}/`, { lookup: lying, timeoutMs: 2000 }), /public internet/);
  assert.strictEqual(hits, 0);
});
