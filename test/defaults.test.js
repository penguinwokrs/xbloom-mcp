import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { prepareRecipe } from "../src/recipe.js";
import { loadDefaults } from "../src/defaults.js";
import { callTool } from "../src/tools.js";

const mine = { cup_type: "omni", grind_size: 50, grind_rpm: 60, temperature_c: 92, split: { pours: 5, pause_seconds: 15 } };

test("dose and total water are enough with defaults", () => {
  const { recipe, missing, errors, assumed } = prepareRecipe({ dose_g: 15, total_water_ml: 225 }, { defaults: mine });
  assert.deepEqual(missing, []);
  assert.deepEqual(errors, []);
  assert.equal(recipe.name, "15g 225ml");
  assert.equal(recipe.grind_size, 50);
  assert.equal(recipe.grind_rpm, 60);
  assert.equal(recipe.ratio, 15);
  assert.deepEqual(recipe.pours.map((p) => [p.volume_ml, p.temperature_c, p.pause_seconds]), [
    [45, 92, 15], [45, 92, 15], [45, 92, 15], [45, 92, 15], [45, 92, 0],
  ]);
  for (const k of ["name", "grind_size", "grind_rpm", "pours", "temperature_c"]) {
    assert.ok(assumed.some((a) => a.startsWith(k)), `${k} is listed as assumed`);
  }
});

test("an uneven split keeps the exact total", () => {
  const { recipe } = prepareRecipe({ dose_g: 16, total_water_ml: 241 }, { defaults: mine });
  assert.deepEqual(recipe.pours.map((p) => p.volume_ml), [48.2, 48.2, 48.2, 48.2, 48.2]);
  const odd = prepareRecipe({ dose_g: 15, total_water_ml: 233 }, { defaults: mine }).recipe;
  assert.equal(odd.pours.reduce((a, p) => a + p.volume_ml, 0).toFixed(1), "233.0");
});

test("ratio works as the water too", () => {
  const { recipe, missing } = prepareRecipe({ dose_g: 15, ratio: 16 }, { defaults: mine });
  assert.deepEqual(missing, []);
  assert.equal(recipe.total_water_ml, 240);
});

test("given values win over defaults", () => {
  const { recipe, assumed } = prepareRecipe(
    { name: "Mine", dose_g: 15, total_water_ml: 225, grind_size: 45, temperature_c: 90, cup_type: "xpod" },
    { defaults: mine },
  );
  assert.equal(recipe.name, "Mine");
  assert.equal(recipe.grind_size, 45);
  assert.equal(recipe.cup_type, "xpod");
  assert.ok(recipe.pours.every((p) => p.temperature_c === 90));
  assert.ok(!assumed.some((a) => a.startsWith("grind_size") || a.startsWith("temperature_c") || a.startsWith("name")));
});

test("total water that contradicts the pours is an error", () => {
  const { errors } = prepareRecipe({ dose_g: 15, total_water_ml: 300, pours: [{ volume_ml: 225 }] }, { defaults: mine });
  assert.ok(errors.some((e) => e.startsWith("total_water_ml")));
});

test("a bad split in the defaults is reported", () => {
  const { errors } = prepareRecipe({ dose_g: 15, total_water_ml: 225 }, { defaults: { ...mine, split: { pours: 0 } } });
  assert.ok(errors.some((e) => e.startsWith("defaults split")));
});

test("defaults file: missing, valid, unknown keys, broken", () => {
  const dir = mkdtempSync(join(tmpdir(), "xbloom-defaults-"));
  const file = join(dir, "defaults.json");
  assert.deepEqual(loadDefaults({ XBLOOM_DEFAULTS_FILE: file }).defaults, {});
  writeFileSync(file, JSON.stringify({ ...mine, token: "x" }));
  const l = loadDefaults({ XBLOOM_DEFAULTS_FILE: file });
  assert.deepEqual(l.defaults, mine);
  assert.deepEqual(l.ignored, ["token"]);
  writeFileSync(file, "{oops");
  assert.throws(() => loadDefaults({ XBLOOM_DEFAULTS_FILE: file }), /not valid JSON/);
});

test("the spec tool shows the active defaults and what is still required", async () => {
  const dir = mkdtempSync(join(tmpdir(), "xbloom-defaults-"));
  const file = join(dir, "defaults.json");
  writeFileSync(file, JSON.stringify(mine));
  const spec = await callTool(null, "xbloom_recipe_spec", {}, { env: { XBLOOM_DEFAULTS_FILE: file } });
  assert.equal(spec.active_defaults.grind_size, 50);
  assert.equal(spec.required.length, 2);
  const bare = await callTool(null, "xbloom_recipe_spec", {}, { env: { XBLOOM_DEFAULTS_FILE: join(dir, "none.json") } });
  assert.equal(bare.required.length, 5);
});
