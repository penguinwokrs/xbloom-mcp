// The user's defaults for values a recipe leaves out, from
// ${XDG_CONFIG_HOME:-~/.config}/xbloom-mcp/defaults.json (or XBLOOM_DEFAULTS_FILE).
// Read on every call, so edits apply without restarting the server.

import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export const DEFAULT_KEYS = ["cup_type", "grind_size", "grind_rpm", "temperature_c", "pattern", "flow_rate", "pause_seconds", "split"];

export function defaultsPath(env = process.env) {
  return env.XBLOOM_DEFAULTS_FILE || join(env.XDG_CONFIG_HOME || join(homedir(), ".config"), "xbloom-mcp", "defaults.json");
}

/** Returns { defaults, path, loaded, ignored }; throws if the file exists but is not valid JSON. */
export function loadDefaults(env = process.env) {
  const path = defaultsPath(env);
  let text;
  try {
    text = readFileSync(path, "utf8");
  } catch (e) {
    if (e?.code === "ENOENT") return { defaults: {}, path, loaded: false, ignored: [] };
    throw new Error(`Cannot read the defaults file ${path}: ${e?.code ?? e?.message ?? e}`);
  }
  let data;
  try {
    data = JSON.parse(text);
  } catch (e) {
    throw new Error(`${path} is not valid JSON (${e.message}); fix it or remove it`);
  }
  const defaults = {};
  const ignored = [];
  for (const [k, v] of Object.entries(data && typeof data === "object" ? data : {})) {
    if (DEFAULT_KEYS.includes(k)) defaults[k] = v;
    else ignored.push(k);
  }
  return { defaults, path, loaded: true, ignored };
}
