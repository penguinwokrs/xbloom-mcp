// Client for the xBloom cloud API (client-api.xbloom.com).
// Protocol details follow denull0/xbloom-agent and Alshekhi/xbloom-py.

import { publicEncrypt, constants, randomBytes } from "node:crypto";
import { mkdirSync, chmodSync, readFileSync, writeFileSync, renameSync, rmSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join, dirname, resolve } from "node:path";

export const API_HOST = "client-api.xbloom.com";
const API_BASE = `https://${API_HOST}`;

const RSA_PUBLIC_KEY_B64 =
  "MIGfMA0GCSqGSIb3DQEBAQUAA4GNADCBiQKBgQC4LF40GZ72SdhMyl765K/i4nY5" +
  "CPcHz2Q1IKWKZ9S79xmK7G8pUhbVf4EZLvnNF1+9IvOFQUKV5Z7ZNNviqSpnql9" +
  "tAT+8+J/He0R7pcirvVSxgdr2i9V/C/gmqAEZ5qVTzRnd3uWdFoKzPdEBxP0Ipor" +
  "J1VBbCv90yBSOhVxO+QIDAQAB";
const RSA_PUBLIC_KEY_PEM =
  "-----BEGIN PUBLIC KEY-----\n" + RSA_PUBLIC_KEY_B64.match(/.{1,64}/g).join("\n") + "\n-----END PUBLIC KEY-----\n";
const RSA_CHUNK = 117; // 1024-bit key, PKCS#1 v1.5

const HEADERS = {
  "Content-Type": "application/json",
  Referer: "https://share-h5.xbloom.com/",
  "User-Agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)",
};

// languageType only sets the language of server messages.
const LANGUAGE_TYPES = { en: 0, fr: 1, de: 2, "zh-cn": 3, "zh-tw": 4, ko: 5, ja: 6, ar: 7 };

// The two ways the server says the session token has expired.
const EXPIRED_CODES = new Set([10001, 20003]);

const ERROR_KEYS = ["msg", "message", "errorMsg", "errorMessage", "error", "reason", "tips", "info"];

export class XBloomError extends Error {}
export class AuthError extends XBloomError {}

export function rsaEncrypt(payload) {
  const plain = Buffer.from(JSON.stringify(payload), "utf8");
  const blocks = [];
  for (let i = 0; i < plain.length; i += RSA_CHUNK) {
    blocks.push(
      publicEncrypt({ key: RSA_PUBLIC_KEY_PEM, padding: constants.RSA_PKCS1_PADDING }, plain.subarray(i, i + RSA_CHUNK)),
    );
  }
  return Buffer.concat(blocks).toString("base64");
}

function errorMessage(resp) {
  for (const k of ERROR_KEYS) {
    if (typeof resp?.[k] === "string" && resp[k].trim()) return resp[k].trim();
  }
  return "request failed";
}

function isExpired(resp) {
  for (const k of ["code", "errorCode", "resultCode", "status"]) {
    const n = Number(resp?.[k]);
    if (EXPIRED_CODES.has(n)) return true;
  }
  return false;
}

export function defaultTokenPath(env = process.env) {
  const base = env.XDG_DATA_HOME || join(homedir(), ".local", "share");
  return join(base, "xbloom-mcp", "token.json");
}

export class TokenStore {
  constructor(path) {
    this.path = resolve(path);
  }

  load() {
    try {
      const data = JSON.parse(readFileSync(this.path, "utf8"));
      if (data && data.member_id && data.token) return data;
    } catch {
      // no token yet
    }
    return null;
  }

  save(data) {
    const dir = dirname(this.path);
    const created = mkdirSync(dir, { recursive: true, mode: 0o700 });
    // Tighten the directory only if it is ours, not e.g. $HOME via XBLOOM_TOKEN_FILE.
    if (created || dir.endsWith("/xbloom-mcp")) chmodSync(dir, 0o700);
    // Never write the token where another user could read or swap the file.
    const st = statSync(dir);
    if (typeof process.getuid === "function" && st.uid !== process.getuid()) {
      throw new Error(`Refusing to save the token: ${dir} is not owned by you`);
    }
    if (st.mode & 0o022) throw new Error(`Refusing to save the token: ${dir} is writable by other users`);
    const tmp = `${this.path}.${randomBytes(8).toString("hex")}.tmp`;
    try {
      // "wx" fails if anything (a file or a symlink) is already there.
      writeFileSync(tmp, JSON.stringify(data, null, 2) + "\n", { mode: 0o600, flag: "wx" });
      renameSync(tmp, this.path);
    } catch (e) {
      rmSync(tmp, { force: true });
      throw e;
    }
  }

  clear() {
    rmSync(this.path, { force: true });
  }
}

/** Pull the share id out of a share-h5.xbloom.com URL, keeping '+' intact. */
export function shareIdFrom(input) {
  const s = String(input ?? "").trim();
  if (!s) return null;
  if (/^https?:\/\//i.test(s)) {
    let url;
    try {
      url = new URL(s);
    } catch {
      return null;
    }
    if (url.hostname !== "share-h5.xbloom.com") return null;
    const m = url.search.match(/[?&]id=([^&]+)/);
    if (!m) return null;
    try {
      return decodeURIComponent(m[1]);
    } catch {
      return m[1];
    }
  }
  return s;
}

export class XBloomClient {
  constructor({ env = process.env, fetchImpl = globalThis.fetch, store, timeoutMs = 20000 } = {}) {
    this.env = env;
    this.fetch = fetchImpl;
    this.store = store ?? new TokenStore(env.XBLOOM_TOKEN_FILE || defaultTokenPath(env));
    this.timeoutMs = timeoutMs;
    const lang = String(env.XBLOOM_LANGUAGE || "en").toLowerCase();
    this.languageType = LANGUAGE_TYPES[lang] ?? LANGUAGE_TYPES[lang.split("-")[0]] ?? 0;
  }

  envelope() {
    return {
      interfaceVersion: 20240918,
      skey: "testskey",
      clientType: 2,
      phoneType: "Android",
      languageType: this.languageType,
    };
  }

  async post(endpoint, body) {
    const url = new URL(`${API_BASE}/${endpoint}`);
    if (url.protocol !== "https:" || url.host !== API_HOST) throw new XBloomError(`refusing to call ${url.host}`);
    let resp;
    try {
      resp = await this.fetch(url, {
        method: "POST",
        headers: HEADERS,
        body,
        redirect: "error",
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (e) {
      throw new XBloomError(`${endpoint}: network error: ${e?.message ?? e}`);
    }
    const text = await resp.text();
    if (!resp.ok) throw new XBloomError(`${endpoint}: HTTP ${resp.status}`);
    try {
      return JSON.parse(text);
    } catch {
      throw new XBloomError(`${endpoint}: response is not JSON (HTTP ${resp.status})`);
    }
  }

  postPlain(endpoint, payload) {
    return this.post(endpoint, JSON.stringify(payload));
  }

  postEncrypted(endpoint, payload) {
    // The whole body is one JSON string holding the base64 ciphertext.
    return this.post(endpoint, JSON.stringify(rsaEncrypt(payload)));
  }

  /** Log in and save the token. Returns { member_id, email }. */
  async login(email = this.env.XBLOOM_EMAIL, password = this.env.XBLOOM_PASSWORD) {
    if (!email || !password) {
      throw new AuthError(
        "Not logged in. Run `xbloom-mcp login` in a terminal, or set XBLOOM_EMAIL and XBLOOM_PASSWORD for the server.",
      );
    }
    const resp = await this.postPlain("tMemberLogin.thtml", { ...this.envelope(), email, password });
    if (resp?.result !== "success") throw new AuthError(`Login failed: ${errorMessage(resp)}`);
    const memberId = resp.member?.tableId;
    if (memberId === undefined || memberId === null || !resp.token) {
      throw new AuthError("Login response had no member id or token");
    }
    const session = { member_id: memberId, token: String(resp.token), email, saved_at: new Date().toISOString() };
    this.store.save(session);
    return { member_id: memberId, email };
  }

  session() {
    const s = this.store.load();
    // A token saved for another account does not count.
    if (s && this.env.XBLOOM_EMAIL && s.email && s.email !== this.env.XBLOOM_EMAIL) return null;
    return s;
  }

  status() {
    const s = this.session();
    return s
      ? { logged_in: true, email: s.email ?? null, member_id: s.member_id, saved_at: s.saved_at ?? null }
      : { logged_in: false, can_login_from_env: Boolean(this.env.XBLOOM_EMAIL && this.env.XBLOOM_PASSWORD) };
  }

  /** Call an authenticated tu* endpoint; log in again once if the token has expired. */
  async authed(endpoint, extra, action) {
    let s = this.session();
    if (!s) {
      await this.login();
      s = this.session();
    }
    const call = (sess) =>
      this.postEncrypted(endpoint, { ...this.envelope(), memberId: sess.member_id, token: sess.token, ...extra });
    let resp = await call(s);
    if (resp?.result !== "success" && isExpired(resp)) {
      if (!(this.env.XBLOOM_EMAIL && this.env.XBLOOM_PASSWORD)) {
        throw new AuthError("The saved xBloom session has expired. Run `xbloom-mcp login` again.");
      }
      await this.login();
      resp = await call(this.session());
    }
    if (resp?.result !== "success") throw new XBloomError(`Failed to ${action}: ${errorMessage(resp)}`);
    return resp;
  }

  /** Every recipe the account created (coffee and tea), as raw cloud objects. */
  async listRecipes() {
    const perPage = 100;
    const all = [];
    for (let page = 1; page <= 20; page++) {
      const resp = await this.authed(
        "tuMyTeaRecipeCreated.tuhtml",
        { pageNumber: page, countPerPage: perPage, adaptedModel: 1 },
        "list recipes",
      );
      const list = Array.isArray(resp.list) ? resp.list : [];
      // A server that ignores pageNumber would repeat page 1 forever.
      if (page > 1 && list.length && all.some((r) => r.tableId === list[0].tableId)) break;
      all.push(...list);
      if (list.length < perPage) break;
    }
    return all;
  }

  async getRecipe(id) {
    const all = await this.listRecipes();
    return all.find((r) => String(r.tableId) === String(id)) ?? null;
  }

  async createRecipe(body) {
    const resp = await this.authed("tuRecipeAdd.tuhtml", body, "create the recipe");
    return resp.tableId ?? null;
  }

  async updateRecipe(id, body) {
    await this.authed("tuRecipeUpdate.tuhtml", { ...body, tableId: id }, `update recipe ${id}`);
  }

  async deleteRecipe(id) {
    await this.authed("tuRecipeDelete.tuhtml", { tableId: id }, `delete recipe ${id}`);
  }

  /** Read a shared recipe. Needs no login. */
  async fetchShared(shareId) {
    const resp = await this.postPlain("RecipeDetail.html", {
      tableIdOfRSA: shareId,
      interfaceVersion: 19700101,
      skey: "testskey",
    });
    if (resp?.result !== "success" || !resp.recipeVo) {
      throw new XBloomError(`Could not read the shared recipe: ${errorMessage(resp)}`);
    }
    return resp.recipeVo;
  }
}
