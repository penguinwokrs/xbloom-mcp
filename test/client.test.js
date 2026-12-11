import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, statSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { XBloomClient, TokenStore, rsaEncrypt, shareIdFrom } from "../src/xbloom.js";
import { callTool } from "../src/tools.js";

// Keep the user's real defaults file out of these tests.
process.env.XBLOOM_DEFAULTS_FILE = "/nonexistent/xbloom-mcp-defaults.json";

function tmpStore() {
  return new TokenStore(join(mkdtempSync(join(tmpdir(), "xbloom-mcp-")), "sub", "token.json"));
}

// A fake server. Encrypted bodies can't be read without the private key, so
// tests swap postEncrypted for a spy that sees the plain payload.
function fakeClient({ env = { XBLOOM_EMAIL: "a@example.com", XBLOOM_PASSWORD: "pw" }, onEncrypted } = {}) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url: String(url), init });
    const body = JSON.parse(init.body);
    if (String(url).endsWith("/tMemberLogin.thtml")) {
      return new Response(JSON.stringify({ result: "success", member: { tableId: 42 }, token: `tok${calls.length}` }));
    }
    if (String(url).endsWith("/RecipeDetail.html")) {
      return new Response(JSON.stringify({ result: "success", recipeVo: { theName: body.tableIdOfRSA, cupType: 2, dose: 15, grandWater: 15, grinderSize: 50, rpm: 90, pourList: [] } }));
    }
    return new Response("not found", { status: 404 });
  };
  const client = new XBloomClient({ env, fetchImpl, store: tmpStore() });
  const encrypted = [];
  client.postEncrypted = async (endpoint, payload) => {
    encrypted.push({ endpoint, payload });
    return onEncrypted(endpoint, payload, encrypted.length);
  };
  return { client, calls, encrypted };
}

const stored = {
  tableId: 9, theName: "Mine", cupType: 2, dose: 15, grandWater: 15, grinderSize: 50, rpm: 90,
  theSubsetId: 3, subSetType: 1, isShortcuts: 1, createTimeStamp: 111, shareRecipeLink: "https://share-h5.xbloom.com/?id=x",
  pourList: [
    { theName: "Bloom", volume: 45, temperature: 93, flowRate: 3, pattern: 2, pausing: 30, isEnableVibrationBefore: 2, isEnableVibrationAfter: 2 },
    { theName: "Pour 2", volume: 180, temperature: 93, flowRate: 3, pattern: 2, pausing: 0, isEnableVibrationBefore: 2, isEnableVibrationAfter: 2 },
  ],
};

test("RSA output is one 128-byte block per 117 bytes of JSON", () => {
  const payload = { a: "x".repeat(300) };
  const n = Buffer.byteLength(JSON.stringify(payload));
  assert.equal(Buffer.from(rsaEncrypt(payload), "base64").length, Math.ceil(n / 117) * 128);
});

test("share ids keep '+' and reject other hosts", () => {
  assert.equal(shareIdFrom("https://share-h5.xbloom.com/?id=7G6K+zWb%2Bf9U7Vnw%3D%3D"), "7G6K+zWb+f9U7Vnw==");
  assert.equal(shareIdFrom("7G6K+zWb=="), "7G6K+zWb==");
  assert.equal(shareIdFrom("https://evil.example/?id=1"), null);
});

test("login saves the token with private permissions", async () => {
  const { client, calls } = fakeClient({ onEncrypted: () => ({ result: "success", list: [] }) });
  await client.login();
  assert.equal(statSync(client.store.path).mode & 0o777, 0o600);
  assert.equal(statSync(join(client.store.path, "..")).mode & 0o777, 0o700);
  assert.equal(JSON.parse(readFileSync(client.store.path, "utf8")).member_id, 42);
  assert.equal(new URL(calls[0].url).host, "client-api.xbloom.com");
  assert.equal(calls[0].init.redirect, "error");
  assert.ok(!JSON.stringify(client.status()).includes("tok"), "status never shows the token");
});

test("an expired token logs in again once and retries", async () => {
  const { client, calls, encrypted } = fakeClient({
    onEncrypted: (_e, _p, n) => (n === 1 ? { result: "fail", resultCode: 20003, info: "login again" } : { result: "success", list: [stored] }),
  });
  client.store.save({ member_id: 42, token: "old", email: "a@example.com" });
  const r = await callTool(client, "xbloom_list_recipes");
  assert.equal(r.count, 1);
  assert.equal(calls.filter((c) => c.url.endsWith("tMemberLogin.thtml")).length, 1);
  assert.equal(encrypted[0].payload.token, "old");
  assert.notEqual(encrypted[1].payload.token, "old");
});

test("expired token without env credentials asks for `login`", async () => {
  const { client } = fakeClient({ env: {}, onEncrypted: () => ({ result: "fail", code: 10001 }) });
  client.store.save({ member_id: 42, token: "old" });
  await assert.rejects(callTool(client, "xbloom_list_recipes"), /xbloom-mcp login/);
});

test("listing pages through results", async () => {
  const page = (n, from) => Array.from({ length: n }, (_, i) => ({ ...stored, tableId: from + i }));
  const { client, encrypted } = fakeClient({ onEncrypted: (_e, p) => ({ result: "success", list: p.pageNumber === 1 ? page(100, 0) : page(5, 100) }) });
  const r = await callTool(client, "xbloom_list_recipes");
  assert.equal(r.count, 105);
  assert.deepEqual(encrypted.map((e) => e.payload.pageNumber), [1, 2]);
});

test("create is refused while values are missing, without calling the server", async () => {
  const { client, encrypted, calls } = fakeClient({ onEncrypted: () => assert.fail("should not be called") });
  const r = await callTool(client, "xbloom_create_recipe", { name: "x", dose_g: 15, pours: [{ volume_ml: 225 }] });
  assert.equal(r.created, false);
  assert.ok(r.missing.includes("grind_size"));
  assert.equal(encrypted.length + calls.length, 0);
});

test("create sends the cloud body", async () => {
  const { client, encrypted } = fakeClient({
    onEncrypted: (e) => (e === "tuRecipeAdd.tuhtml" ? { result: "success", tableId: 9 } : { result: "success", list: [stored] }),
  });
  const r = await callTool(client, "xbloom_create_recipe", {
    name: "Mine", dose_g: 15, grind_size: 50, temperature_c: 93,
    pours: [{ volume_ml: 45, pause_seconds: 30 }, { volume_ml: 180 }],
  });
  assert.equal(r.created, true);
  assert.equal(r.recipe_id, 9);
  assert.equal(r.share_url, stored.shareRecipeLink);
  const add = encrypted.find((e) => e.endpoint === "tuRecipeAdd.tuhtml").payload;
  assert.equal(add.memberId, 42);
  assert.equal(add.grandWater, 15);
  assert.equal(add.languageType, 0);
});

test("edit keeps fields it does not model", async () => {
  const { client, encrypted } = fakeClient({ onEncrypted: () => ({ result: "success", list: [stored] }) });
  const r = await callTool(client, "xbloom_edit_recipe", { recipe_id: "9", name: "Renamed" });
  assert.equal(r.updated, true);
  const up = encrypted.find((e) => e.endpoint === "tuRecipeUpdate.tuhtml").payload;
  assert.equal(up.tableId, 9);
  assert.equal(up.theName, "Renamed");
  assert.equal(up.theSubsetId, 3);
  assert.equal(up.subSetType, 1);
  assert.equal(up.isShortcuts, 1);
  assert.equal(up.createTimeStamp, 111);
  assert.equal(JSON.parse(up.pourDataJSONStr)[0].pausing, 30);
});

test("delete needs a preview, confirm: true and its code", async () => {
  const { client, encrypted } = fakeClient({ onEncrypted: () => ({ result: "success", list: [stored] }) });
  const isDelete = (e) => e.endpoint === "tuRecipeDelete.tuhtml";
  await assert.rejects(callTool(client, "xbloom_delete_recipe", { recipe_id: 9, confirm: true }), /confirm_code/);
  const preview = await callTool(client, "xbloom_delete_recipe", { recipe_id: 9 });
  assert.equal(preview.deleted, false);
  assert.equal(preview.name, "Mine");
  assert.match(preview.confirm_code, /^[0-9a-f]{6}$/);
  await assert.rejects(callTool(client, "xbloom_delete_recipe", { recipe_id: 9, confirm: true, confirm_code: "000000" }), /confirm_code/);
  assert.ok(!encrypted.some(isDelete));
  const done = await callTool(client, "xbloom_delete_recipe", { recipe_id: 9, confirm: true, confirm_code: preview.confirm_code });
  assert.equal(done.deleted, true);
  assert.equal(encrypted.find(isDelete).payload.tableId, 9);
  await assert.rejects(
    callTool(client, "xbloom_delete_recipe", { recipe_id: 9, confirm: true, confirm_code: preview.confirm_code }),
    /confirm_code/,
    "a code works once",
  );
});

test("the token file is written safely", async () => {
  const { mkdtempSync, symlinkSync, writeFileSync, chmodSync, readFileSync, readdirSync } = await import("node:fs");
  const dir = mkdtempSync(join(tmpdir(), "xbloom-tok-"));
  // A relative path resolves against the working directory, not a stray "tok.jso" folder.
  assert.equal(new TokenStore("tok.json").path, join(process.cwd(), "tok.json"));
  // Refuses a directory other users can write to.
  chmodSync(dir, 0o777);
  assert.throws(() => new TokenStore(join(dir, "t.json")).save({ member_id: 1, token: "t" }), /writable by other users/);
  chmodSync(dir, 0o700);
  // A planted symlink at the final path is replaced, not followed.
  const victim = join(dir, "victim");
  writeFileSync(victim, "keep");
  symlinkSync(victim, join(dir, "t.json"));
  new TokenStore(join(dir, "t.json")).save({ member_id: 1, token: "t" });
  assert.equal(readFileSync(victim, "utf8"), "keep");
  assert.ok(!readdirSync(dir).some((f) => f.endsWith(".tmp")));
});

test("shared recipes are read without login", async () => {
  const { client, calls } = fakeClient({ env: {}, onEncrypted: () => assert.fail("no auth needed") });
  const r = await callTool(client, "xbloom_fetch_shared_recipe", { share_url: "https://share-h5.xbloom.com/?id=a+b%3D" });
  assert.equal(r.recipe.name, "a+b=");
  assert.equal(calls.length, 1);
});

test("edit keeps stored bypass values and the grinder flag", async () => {
  const raw = { ...stored, isEnableBypassWater: 2, bypassVolume: 30, bypassTemp: 70, isSetGrinderSize: 2, cupType: 3 };
  const { client, encrypted } = fakeClient({ onEncrypted: () => ({ result: "success", list: [raw] }) });
  await callTool(client, "xbloom_edit_recipe", { recipe_id: 9, name: "Renamed" });
  const up = encrypted.find((e) => e.endpoint === "tuRecipeUpdate.tuhtml").payload;
  assert.equal(up.isEnableBypassWater, 2);
  assert.equal(up.bypassVolume, 30);
  assert.equal(up.bypassTemp, 70);
  assert.equal(up.isSetGrinderSize, 2);
  assert.equal(up.cupType, 3);
});

test("listing stops if the server repeats a page", async () => {
  const page = Array.from({ length: 100 }, (_, i) => ({ ...stored, tableId: i }));
  const { client, encrypted } = fakeClient({ onEncrypted: () => ({ result: "success", list: page }) });
  const r = await callTool(client, "xbloom_list_recipes");
  assert.equal(r.count, 100);
  assert.equal(encrypted.length, 2);
});
