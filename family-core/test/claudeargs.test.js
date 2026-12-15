const test = require("node:test");
const assert = require("node:assert");
const { claudeArgs, flagMap } = require("../claudeargs");

const TAIL = ["--no-session-persistence", "--disable-slash-commands", "--setting-sources", "project"];

test("no tools, no MCP: the bare lock-down", () => {
  assert.deepStrictEqual(claudeArgs({ budget: "0.50", mcp: "none" }), ["--max-budget-usd", "0.50", "--tools", "", "--strict-mcp-config", ...TAIL]);
});

test("an MCP file only", () => {
  const f = flagMap(claudeArgs({ budget: 1, mcp: { config: "C:/w/m.json" }, allowed: "mcp__x__*", systemPrompt: "S" }));
  assert.strictEqual(f["--mcp-config"], "C:/w/m.json");
  assert.strictEqual(f["--strict-mcp-config"], true);
  assert.strictEqual(f["--append-system-prompt"], "S");
  assert.strictEqual(f["--tools"], "");
});

test("connectors: no --strict-mcp-config, and an allow list is required", () => {
  const f = flagMap(claudeArgs({ budget: 1, mcp: "connectors", allowed: ["a", "b"], denied: ["c"] }));
  assert.ok(!("--strict-mcp-config" in f));
  assert.strictEqual(f["--allowedTools"], "a,b");
  assert.strictEqual(f["--disallowedTools"], "c");
  assert.strictEqual(f["--setting-sources"], "project");
  assert.throws(() => claudeArgs({ budget: 1, mcp: "connectors" }));
  assert.throws(() => claudeArgs({ budget: 1, mcp: "connectors", allowed: [] }));
});

test("the MCP choice and a budget are required", () => {
  assert.throws(() => claudeArgs({ budget: 1 }));
  assert.throws(() => claudeArgs({ budget: 1, mcp: "all" }));
  assert.throws(() => claudeArgs({ mcp: "none" }));
  assert.throws(() => claudeArgs({ budget: "0", mcp: "none" }));
});

test("built-in tools only when named", () => {
  assert.strictEqual(flagMap(claudeArgs({ budget: 1, mcp: "none", tools: ["WebSearch", "WebFetch"] }))["--tools"], "WebSearch,WebFetch");
});
