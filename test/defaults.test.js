import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { prepareRecipe, fromCloud, mergeEdit, toCloudBody } from "../src/recipe.js";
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
  assert.deepEqual(recipe.pours.map((p) => p.volume_ml), [48, 48, 48, 48, 49], "whole ml, the last takes the rest");
  const odd = prepareRecipe({ dose_g: 15, total_water_ml: 233 }, { defaults: mine }).recipe;
  assert.deepEqual(odd.pours.map((p) => p.volume_ml), [46, 46, 46, 46, 49], "the last pour takes the whole remainder");
  assert.ok(odd.pours.every((p) => Number.isInteger(p.volume_ml)));
  const frac = prepareRecipe({ dose_g: 15, total_water_ml: 232.5 }, { defaults: mine });
  assert.ok(frac.errors.some((e) => e.includes("whole ml (232 or 233)")));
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

test("bad defaults are reported once, by key, and never sent", () => {
  const bad = { ...mine, pattern: "Spiral", flow_rate: 9, grind_rpm: 500, pause_seconds: 2.5, temperature_c: 100, split: { pours: 0 } };
  const { errors, recipe } = prepareRecipe({ dose_g: 15, pours: [{ volume_ml: 100 }, { volume_ml: 125 }] }, { defaults: bad });
  for (const k of ["flow_rate", "grind_rpm", "pause_seconds", "temperature_c", "split"]) {
    assert.equal(errors.filter((e) => e.startsWith(`defaults ${k}:`)).length, 1, k);
  }
  assert.ok(!errors.some((e) => e.startsWith("pours[")), "not blamed on the pours");
  assert.ok(!errors.some((e) => e.startsWith("defaults pattern")), "'Spiral' is accepted case-insensitively");
  assert.ok(recipe.pours.every((p) => p.pattern === "spiral"));
});

test("water without pours and no split: only 'pours' is missing", () => {
  const { missing, errors, warnings, assumed } = prepareRecipe({ dose_g: 15, total_water_ml: 225, grind_size: 50, temperature_c: 92 });
  assert.deepEqual(missing, ["pours"]);
  assert.deepEqual(errors, []);
  assert.ok(!warnings.some((w) => w.startsWith("ratio")));
  assert.ok(!assumed.some((a) => a.startsWith("name")));
});

test("editing the water scales the stored pours and keeps their settings", () => {
  const current = fromCloud({
    tableId: 1, theName: "R", cupType: 2, dose: 15, grandWater: 15, grinderSize: 50, rpm: 60, isSetGrinderSize: 1,
    pourList: [
      { theName: "Bloom", volume: 45, temperature: 92, flowRate: 3, pattern: 1, pausing: 30, isEnableVibrationBefore: 2, isEnableVibrationAfter: 1 },
      { theName: "Pour 2", volume: 180, temperature: 88, flowRate: 3, pattern: 3, pausing: 0, isEnableVibrationBefore: 2, isEnableVibrationAfter: 2 },
    ],
  });
  const more = prepareRecipe(mergeEdit(current, { total_water_ml: 300 }));
  assert.deepEqual(more.errors, []);
  assert.deepEqual(more.recipe.pours.map((p) => [p.volume_ml, p.temperature_c, p.pattern]), [[60, 92, "centered"], [240, 88, "circular"]]);
  assert.equal(more.recipe.ratio, 20);
  const byRatio = prepareRecipe(mergeEdit(current, { ratio: 16 }));
  assert.deepEqual(byRatio.errors, []);
  assert.equal(byRatio.recipe.total_water_ml, 240);
  assert.equal(toCloudBody(byRatio.recipe).grandWater, 16);
  // 45:180 scaled to 250 ml is 50:200; to 251 ml it is 50.2:200.8, so 50 and the rest (201) to the last pour.
  assert.deepEqual(prepareRecipe(mergeEdit(current, { total_water_ml: 251 })).recipe.pours.map((p) => p.volume_ml), [50, 201]);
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
  assert.throws(() => loadDefaults({ XBLOOM_DEFAULTS_FILE: dir }), /Cannot read the defaults file/);
});

test("the spec tool shows the active defaults and what is still required", async () => {
  const dir = mkdtempSync(join(tmpdir(), "xbloom-defaults-"));
  const file = join(dir, "defaults.json");
  writeFileSync(file, JSON.stringify(mine));
  const spec = await callTool(null, "xbloom_recipe_spec", {}, { env: { XBLOOM_DEFAULTS_FILE: file } });
  assert.equal(spec.active_defaults.grind_size, 50);
  assert.equal(spec.defaults_file.path, file);
  assert.equal(spec.defaults_file.loaded, true);
  assert.deepEqual(spec.defaults_errors, []);
  assert.equal(spec.required.length, 2);
  const bare = await callTool(null, "xbloom_recipe_spec", {}, { env: { XBLOOM_DEFAULTS_FILE: join(dir, "none.json") } });
  assert.equal(bare.required.length, 5);
});
