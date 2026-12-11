import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

test("speaks MCP over stdio without credentials", async () => {
  const env = {
    PATH: process.env.PATH,
    XDG_DATA_HOME: mkdtempSync(join(tmpdir(), "xbloom-mcp-")),
    XBLOOM_DEFAULTS_FILE: "/nonexistent/xbloom-mcp-defaults.json",
  };
  const child = spawn(process.execPath, [new URL("../src/server.js", import.meta.url).pathname], { env });
  let out = "";
  child.stdout.on("data", (d) => (out += d));
  const msgs = [
    { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "0" } } },
    { jsonrpc: "2.0", method: "notifications/initialized" },
    { jsonrpc: "2.0", id: 2, method: "tools/list" },
    { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "xbloom_list_recipes", arguments: {} } },
    { jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "xbloom_validate_recipe", arguments: { name: "v" } } },
    { jsonrpc: "2.0", id: 5, method: "prompts/get", params: { name: "new_recipe", arguments: { source: "SCAJ winner" } } },
    { jsonrpc: "2.0", id: 6, method: "nope" },
    null,
    { jsonrpc: "2.0", id: 7, method: "tools/list", params: null },
  ];
  // Send one message split across writes to check line buffering.
  const text = msgs.map((m) => JSON.stringify(m)).join("\n") + "\n";
  child.stdin.write(text.slice(0, 50));
  child.stdin.end(text.slice(50));
  await new Promise((resolve) => child.on("close", resolve));

  const res = Object.fromEntries(out.trim().split("\n").map((l) => JSON.parse(l)).map((m) => [m.id, m]));
  assert.equal(Object.keys(res).length, 8, "no reply to the notification");
  assert.equal(res[null].error.code, -32600, "a null message gets an error, not a crash");
  assert.ok(res[7].result.tools.length > 0, "params: null is tolerated");
  assert.equal(res[1].result.protocolVersion, "2025-06-18");
  assert.match(res[1].result.instructions, /xbloom_validate_recipe/);
  assert.ok(res[2].result.tools.some((t) => t.name === "xbloom_create_recipe"));
  assert.equal(res[3].result.isError, true);
  assert.match(res[3].result.content[0].text, /xbloom-mcp login/);
  assert.equal(res[4].result.isError, false);
  assert.ok(JSON.parse(res[4].result.content[0].text).missing.includes("dose_g"));
  assert.match(res[5].result.messages[0].content.text, /SCAJ winner/);
  assert.equal(res[6].error.code, -32601);
});
