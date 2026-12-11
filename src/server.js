#!/usr/bin/env node
// stdio MCP server for xBloom Studio recipes, plus `login`, `logout` and `status` commands.
// stdout carries only JSON-RPC; everything else goes to stderr.

import { createInterface } from "node:readline";
import { readFileSync, realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { XBloomClient } from "./xbloom.js";
import { TOOLS, PROMPTS, INSTRUCTIONS, callTool, getPrompt } from "./tools.js";

const VERSION = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version;
const PROTOCOL_VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"];

export function createHandler(client) {
  return async function handle(msg) {
    if (!msg || typeof msg !== "object" || Array.isArray(msg)) {
      return { jsonrpc: "2.0", id: null, error: { code: -32600, message: "Invalid Request" } };
    }
    const { id, method } = msg;
    const params = msg.params && typeof msg.params === "object" ? msg.params : {};
    const isRequest = id !== undefined && id !== null;
    const ok = (result) => (isRequest ? { jsonrpc: "2.0", id, result } : null);
    const fail = (code, message) => (isRequest ? { jsonrpc: "2.0", id, error: { code, message } } : null);

    switch (method) {
      case "initialize": {
        const asked = params.protocolVersion;
        return ok({
          protocolVersion: PROTOCOL_VERSIONS.includes(asked) ? asked : PROTOCOL_VERSIONS[0],
          capabilities: { tools: {}, prompts: {} },
          serverInfo: { name: "xbloom-mcp", version: VERSION },
          instructions: INSTRUCTIONS,
        });
      }
      case "ping":
        return ok({});
      case "tools/list":
        return ok({ tools: TOOLS });
      case "tools/call": {
        try {
          const result = await callTool(client, params.name, params.arguments ?? {});
          const refused = result && (result.created === false || result.updated === false);
          return ok({ content: [{ type: "text", text: JSON.stringify(result, null, 2) }], isError: Boolean(refused) });
        } catch (e) {
          return ok({ content: [{ type: "text", text: String(e?.message ?? e) }], isError: true });
        }
      }
      case "prompts/list":
        return ok({ prompts: PROMPTS });
      case "prompts/get":
        try {
          return ok(getPrompt(params.name, params.arguments));
        } catch (e) {
          return fail(-32602, String(e?.message ?? e));
        }
      default:
        if (typeof method === "string" && method.startsWith("notifications/")) return null;
        return fail(-32601, `Method not found: ${method}`);
    }
  };
}

function serve() {
  const handle = createHandler(new XBloomClient());
  const send = (obj) => process.stdout.write(JSON.stringify(obj) + "\n");
  const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
  const pending = new Set();
  rl.on("line", (line) => {
    if (!line.trim()) return;
    const p = onLine(line).finally(() => pending.delete(p));
    pending.add(p);
  });
  rl.on("close", async () => {
    await Promise.allSettled([...pending]);
    process.exit(0);
  });
  async function onLine(line) {
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      send({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } });
      return;
    }
    for (const m of Array.isArray(msg) ? msg : [msg]) {
      const out = await handle(m);
      if (out) send(out);
    }
  }
}

async function ask(question, { hidden = false } = {}) {
  const rl = createInterface({ input: process.stdin, output: process.stderr, terminal: true });
  if (hidden) {
    rl._writeToOutput = (s) => {
      if (s.startsWith(question)) process.stderr.write(question);
    };
  }
  const answer = await new Promise((resolve) => rl.question(question, resolve));
  rl.close();
  if (hidden) process.stderr.write("\n");
  return hidden ? answer : answer.trim();
}

async function cli(cmd) {
  const client = new XBloomClient();
  if (cmd === "login") {
    if (!process.stdin.isTTY) throw new Error("Run `xbloom-mcp login` in a terminal");
    const email = process.env.XBLOOM_EMAIL || (await ask("xBloom email: "));
    const password = await ask("xBloom password (not shown): ", { hidden: true });
    const r = await client.login(email, password);
    console.error(`Logged in as ${r.email}. The token is saved in ${client.store.path} (mode 600).`);
  } else if (cmd === "logout") {
    client.store.clear();
    console.error(`Removed ${client.store.path}`);
  } else if (cmd === "status") {
    console.error(JSON.stringify({ ...client.status(), token_file: client.store.path }, null, 2));
  } else {
    console.error("Usage: xbloom-mcp [login|logout|status]   (no argument: run the MCP server on stdio)");
    process.exitCode = 2;
  }
}

function isMain() {
  try {
    return realpathSync(process.argv[1]) === fileURLToPath(import.meta.url);
  } catch {
    return false;
  }
}
if (isMain()) {
  const cmd = process.argv[2];
  if (!cmd) serve();
  else
    cli(cmd).catch((e) => {
      console.error(String(e?.message ?? e));
      process.exitCode = 1;
    });
}
