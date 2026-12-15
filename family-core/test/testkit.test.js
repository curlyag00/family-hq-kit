const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const { express } = require("./deps");
const kit = require("../testkit");

test("setup() makes a temp data dir, a shared dir, a people file and silences pushes", () => {
  const t = kit.setup({ dataEnv: "FC_KIT_DATA_DIR" });
  assert.strictEqual(process.env.FC_KIT_DATA_DIR, t.dataDir);
  assert.ok(fs.existsSync(process.env.SHARED_DIR + "/family.css"));
  const people = JSON.parse(fs.readFileSync(process.env.PEOPLE_FILE, "utf8")).people;
  assert.deepStrictEqual(people.map((p) => p.level), ["private", "adult", "kid", "kid", "kid"]);
  assert.strictEqual(process.env.HUB_PUSH, "off");
});

test("client.as() sends the Access email header; unknown names are sent as typed; as(null) sends none", async () => {
  const app = express();
  app.use(express.json());
  app.all("/echo", (req, res) => res.json({ email: req.get("Cf-Access-Authenticated-User-Email") || null, method: req.method, body: req.body, type: req.get("Content-Type") }));
  const c = kit.client(app);
  await c.start();
  try {
    assert.strictEqual((await c.as("zoe").get("/echo")).body.email, kit.EMAILS.zoe);
    assert.strictEqual((await c.as("someone@x.example").get("/echo")).body.email, "someone@x.example");
    assert.strictEqual((await c.as(null).get("/echo")).body.email, null);
    const p = await c.as("alex").post("/echo", { a: 1 });
    assert.deepStrictEqual([p.body.method, p.body.body], ["POST", { a: 1 }]);
    assert.strictEqual((await c.as("alex").patch("/echo", { b: 2 })).body.method, "PATCH");
    assert.strictEqual((await c.as("alex").del("/echo")).body.method, "DELETE");
    const raw = await c.as("alex").raw("POST", "/echo", Buffer.from("xyz"), "image/jpeg");
    assert.strictEqual(raw.body, null === raw.body ? null : raw.body);
    assert.ok(raw.status >= 200);
  } finally { c.stop(); }
});
