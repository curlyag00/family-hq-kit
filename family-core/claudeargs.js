/*
 * claudeargs.js - the ONE place the runners' `claude -p` lock-down flags are built (CR-5, 2026-12-07).
 *
 * Every runner that starts Claude (Assistant\runner, Trips\runner, FamilyTree\runner) passes its flags through claudeArgs(), so
 * no run can quietly come up with the built-in tools, Alex's user settings or every MCP server loaded. Always added:
 *   --tools <list>              built-in tools: "" = none (the default); a list like "WebSearch,WebFetch" or "Read" when the job needs it
 *   --no-session-persistence    nothing saved to resume
 *   --disable-slash-commands
 *   --setting-sources project   Alex's user settings / hooks / permissions are NOT loaded (the runners work in an empty folder, so "project" is nothing)
 * and an explicit choice of MCP servers (`mcp`, required, so the choice is visible at every call):
 *   "none"            --strict-mcp-config with no config: no MCP servers at all
 *   { config: file }  --strict-mcp-config --mcp-config <file>: only the servers in that file
 *   "connectors"      no --strict-mcp-config: the claude.ai account connectors (Gmail, Booking.com ...) load by themselves. They are
 *                     not in any MCP file, and --strict-mcp-config hides them, so jobs that need them must say so and list exactly
 *                     which of their tools are allowed (`allowed`, required then) and should deny the rest (`denied`).
 * The caller still adds "-p", the output format and the model in front.
 */
"use strict";

const ALWAYS = ["--no-session-persistence", "--disable-slash-commands", "--setting-sources", "project"];

function list(v) {
  if (v == null) return null;
  const s = Array.isArray(v) ? v.join(",") : String(v);
  return s;
}

function claudeArgs(o = {}) {
  if (o.budget == null || !(Number(o.budget) > 0)) throw new Error("claudeArgs: a budget (--max-budget-usd) is required");
  const mcp = o.mcp;
  const a = ["--max-budget-usd", String(o.budget), "--tools", list(o.tools) || ""];
  if (mcp === "none") a.push("--strict-mcp-config");
  else if (mcp && typeof mcp === "object" && mcp.config) a.push("--strict-mcp-config", "--mcp-config", String(mcp.config));
  else if (mcp === "connectors") {
    if (!list(o.allowed)) throw new Error('claudeArgs: mcp "connectors" needs the exact tools allowed');
  } else throw new Error('claudeArgs: mcp must be "none", "connectors" or { config: file }');
  const allowed = list(o.allowed), denied = list(o.denied);
  if (allowed) a.push("--allowedTools", allowed);
  if (denied) a.push("--disallowedTools", denied);
  a.push(...ALWAYS);
  if (o.systemPrompt) a.push("--append-system-prompt", String(o.systemPrompt));
  return a;
}

// Flag -> value (or true) map, for tests that compare two arg lists regardless of order.
function flagMap(args) {
  const m = {};
  for (let i = 0; i < args.length; i++) {
    const k = args[i];
    if (!String(k).startsWith("--")) continue;
    const v = args[i + 1];
    if (v !== undefined && !String(v).startsWith("--")) { m[k] = v; i++; } else m[k] = true;
  }
  return m;
}

module.exports = { claudeArgs, flagMap, ALWAYS };
