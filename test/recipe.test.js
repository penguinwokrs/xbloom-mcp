import { test } from "node:test";
import assert from "node:assert/strict";
import { prepareRecipe, toCloudBody, fromCloud, mergeEdit } from "../src/recipe.js";

const pasted = {
  name: "Competition 4:6",
  dose_g: 20,
  grind_size: 55,
  temperature_c: 92,
  pours: [
    { until_ml: 50, start_s: 0 },
    { until_ml: 120, start_s: 45 },
    { until_ml: 180, start_s: 90 },
    { until_ml: 240, start_s: 135 },
    { until_ml: 300, start_s: 180 },
  ],
};

test("cumulative weights and start times become volumes and pauses", () => {
  const { recipe, errors, missing, warnings, assumed } = prepareRecipe(pasted);
  assert.deepEqual(errors, []);
  assert.deepEqual(missing, []);
  assert.deepEqual(recipe.pours.map((p) => p.volume_ml), [50, 70, 60, 60, 60]);
  // 50 ml at 3 ml/s takes ~16.7 s, so 45 - 16.7 = 28 s pause
  assert.deepEqual(recipe.pours.map((p) => p.pause_seconds), [28, 22, 25, 25, 0]);
  assert.equal(recipe.ratio, 15);
  assert.equal(recipe.total_water_ml, 300);
  assert.ok(warnings.some((w) => w.includes("start_s")));
  assert.ok(assumed.some((a) => a.startsWith("grind_rpm")));
  assert.ok(assumed.some((a) => a.startsWith("pattern")));
  assert.equal(recipe.dose_g, 20);
  assert.ok(warnings.some((w) => w.startsWith("dose_g")), "20 g is above the Omni dripper's 18 g");
});

test("missing values are reported, not invented", () => {
  const { missing } = prepareRecipe({ name: "x", dose_g: 15, pours: [{ volume_ml: 50 }, { volume_ml: 175 }] });
  assert.deepEqual(missing, ["grind_size", "pours[0].temperature_c", "pours[1].temperature_c"]);
  assert.deepEqual(prepareRecipe({}).missing, ["dose_g", "grind_size", "total_water_ml (or ratio, or pours)"]);
  assert.deepEqual(prepareRecipe({ dose_g: 15, total_water_ml: 225, grind_size: 50, temperature_c: 92 }).missing, ["pours"]);
});

test("temperatures: 40-95, RT and BP only", () => {
  const base = { name: "t", dose_g: 15, grind_size: 50, pours: [{ volume_ml: 225 }] };
  assert.equal(prepareRecipe({ ...base, temperature_c: "BP" }).recipe.pours[0].temperature_c, 98);
  assert.equal(prepareRecipe({ ...base, temperature_c: "rt" }).recipe.pours[0].temperature_c, 20);
  assert.equal(prepareRecipe({ ...base, temperature_c: 96 }).errors.length, 1);
  assert.equal(prepareRecipe({ ...base, temperature_c: 39 }).errors.length, 1);
  assert.deepEqual(prepareRecipe({ ...base, temperature_c: 93 }).errors, []);
});

test("a given ratio must match the pours", () => {
  const r = { name: "r", dose_g: 15, grind_size: 50, temperature_c: 93, pours: [{ volume_ml: 240 }] };
  assert.deepEqual(prepareRecipe({ ...r, ratio: 16 }).errors, []);
  assert.deepEqual(prepareRecipe({ ...r, ratio: "1:16" }).errors, []);
  assert.equal(prepareRecipe({ ...r, ratio: 15 }).errors.length, 1);
  assert.equal(prepareRecipe({ ...r, ratio: 15 }, { ratioMismatch: "warn" }).errors.length, 0);
});

test("off-grid ratio is a warning", () => {
  const { recipe, warnings, errors } = prepareRecipe({
    name: "g", dose_g: 15, grind_size: 50, temperature_c: 93, pours: [{ volume_ml: 50 }, { volume_ml: 200 }],
  });
  assert.deepEqual(errors, []);
  assert.equal(recipe.ratio, 16.7);
  assert.ok(warnings.some((w) => w.includes("0.5 grid")));
});

test("disputed ranges warn, impossible ones fail", () => {
  const r = { name: "d", dose_g: 15, temperature_c: 93, pours: [{ volume_ml: 225, pause_seconds: 90 }] };
  const a = prepareRecipe({ ...r, grind_size: 100 });
  assert.deepEqual(a.errors, []);
  assert.ok(a.warnings.some((w) => w.startsWith("grind_size")));
  assert.ok(a.warnings.some((w) => w.includes("pause_seconds")));
  assert.equal(prepareRecipe({ ...r, grind_size: 130 }).errors.length, 1);
  assert.equal(prepareRecipe({ ...r, grind_size: 50, grind_rpm: 130 }).errors.length, 1);
  assert.equal(prepareRecipe({ ...r, grind_size: 50, pours: [{ volume_ml: 225, flow_rate: 4 }] }).errors.length, 1);
  assert.ok(prepareRecipe({ ...r, grind_size: 50, pours: [{ volume_ml: 100, start_s: 0 }, { volume_ml: 125, start_s: 10 }] })
    .errors.some((e) => e.includes("before pour 1 can finish")));
});

test("start times and pauses cannot be mixed", () => {
  const { errors } = prepareRecipe({
    name: "m", dose_g: 15, grind_size: 50, temperature_c: 93,
    pours: [{ volume_ml: 50, start_s: 0 }, { volume_ml: 175, pause_seconds: 0 }],
  });
  assert.ok(errors.some((e) => e.includes("start_s or pause_seconds")));
});

test("tea needs no grinder and gets tea placeholders in the cloud body", () => {
  const { recipe, missing, errors } = prepareRecipe({
    name: "Sencha", cup_type: "tea", dose_g: 3, temperature_c: 75,
    pours: [{ volume_ml: 80, pause_seconds: 60 }, { volume_ml: 80, pause_seconds: 30 }],
  });
  assert.deepEqual(missing, []);
  assert.deepEqual(errors, []);
  const body = toCloudBody(recipe);
  assert.equal(body.cupType, 4);
  assert.equal(body.isSetGrinderSize, 2);
  assert.equal(JSON.parse(body.pourDataJSONStr)[0].pattern, 3);
});

test("cloud body and back", () => {
  const { recipe } = prepareRecipe({
    ...pasted,
    pours: pasted.pours.map((p, i) => ({ ...p, pattern: i ? "circular" : "centered", agitate_after: i === 0 })),
    bypass: { volume_ml: 40, temperature_c: "RT" },
  });
  const body = toCloudBody(recipe);
  assert.equal(body.theName, "Competition 4:6");
  assert.equal(body.dose, 20);
  assert.equal(body.grandWater, 15);
  assert.equal(body.grinderSize, 55);
  assert.equal(body.rpm, 90);
  assert.equal(body.cupType, 2);
  assert.equal(body.isEnableBypassWater, 1);
  assert.equal(body.bypassTemp, 20);
  const pours = JSON.parse(body.pourDataJSONStr);
  assert.deepEqual(pours[0], {
    theName: "Bloom", volume: 50, temperature: 92, flowRate: 3, pattern: 1, pausing: 28,
    isEnableVibrationBefore: 2, isEnableVibrationAfter: 1,
  });
  assert.equal(pours[1].pattern, 3);

  const back = fromCloud({ ...body, tableId: 7, pourList: pours, shareRecipeLink: "https://share-h5.xbloom.com/?id=a+b" });
  assert.equal(back.recipe_id, 7);
  assert.equal(back.ratio, 15);
  assert.equal(back.pours[1].pattern, "circular");
  assert.equal(back.pours[0].agitate_after, true);
  assert.deepEqual(back.bypass, { volume_ml: 40, temperature_c: 20 });
  // What comes back can be sent again unchanged.
  const again = prepareRecipe(back);
  assert.deepEqual(again.errors, []);
  assert.deepEqual(again.missing, []);
});

test("edits merge onto the stored recipe", () => {
  const current = fromCloud({
    tableId: 1, theName: "Old", cupType: 2, dose: 15, grandWater: 15, grinderSize: 50, rpm: 90,
    pourList: [
      { theName: "Bloom", volume: 45, temperature: 93, flowRate: 3, pattern: 2, pausing: 30, isEnableVibrationBefore: 2, isEnableVibrationAfter: 2 },
      { theName: "Pour 2", volume: 180, temperature: 93, flowRate: 3, pattern: 2, pausing: 0, isEnableVibrationBefore: 2, isEnableVibrationAfter: 2 },
    ],
  });
  const renamed = prepareRecipe(mergeEdit(current, { name: "New" }), { ratioMismatch: "warn" });
  assert.deepEqual(renamed.errors, []);
  assert.equal(renamed.recipe.name, "New");
  assert.equal(renamed.recipe.ratio, 15);

  const hotter = prepareRecipe(mergeEdit(current, { temperature_c: 95 }));
  assert.deepEqual(hotter.recipe.pours.map((p) => p.temperature_c), [95, 95]);

  const bigger = prepareRecipe(mergeEdit(current, { dose_g: 16, pours: [{ volume_ml: 48, temperature_c: 93 }, { volume_ml: 192, temperature_c: 93 }] }));
  assert.deepEqual(bigger.errors, []);
  assert.equal(bigger.recipe.ratio, 15);
});

test("zero and negative volumes are errors", () => {
  const r = { name: "z", dose_g: 15, grind_size: 50, temperature_c: 93 };
  assert.ok(prepareRecipe({ ...r, pours: [{ volume_ml: 0 }, { volume_ml: 225 }] }).errors.some((e) => e.startsWith("pours[0].volume_ml")));
  assert.ok(prepareRecipe({ ...r, pours: [{ volume_ml: -5 }, { volume_ml: 230 }] }).errors.some((e) => e.startsWith("pours[0].volume_ml")));
});

test("recipes without grinding (rinse) round-trip", () => {
  // Shape of a no-grind rinse recipe as the cloud returns it.
  const raw = {
    tableId: 1001, theName: "Rinse", cupType: 3, dose: 5, grandWater: 10.5, isSetGrinderSize: 2, rpm: 120,
    isEnableBypassWater: 2, theColor: "#ADBDDB",
    pourList: [{ flowRate: 3, isEnableVibrationAfter: 2, isEnableVibrationBefore: 2, pattern: 3, pausing: 5, temperature: 95, theName: "Bloom", volume: 52 }],
  };
  const r = fromCloud(raw);
  assert.equal(r.use_grinder, false);
  assert.equal("grind_size" in r, false);
  const prep = prepareRecipe(r, { ratioMismatch: "warn" });
  assert.deepEqual(prep.missing, []);
  assert.deepEqual(prep.errors, []);
  const body = toCloudBody(prep.recipe);
  assert.equal(body.isSetGrinderSize, 2);
  assert.equal("grinderSize" in body, false);
  assert.equal(body.rpm, 120);
  assert.match(prepareRecipe({ ...r, use_grinder: false }).recipe.name, /Rinse/);
});

test("prototype names are not valid patterns or cups, names are bounded", () => {
  const base = { name: "p", dose_g: 15, grind_size: 50, temperature_c: 93 };
  for (const bad of ["__proto__", "constructor", "toString"]) {
    assert.ok(prepareRecipe({ ...base, pours: [{ volume_ml: 225, pattern: bad }] }).errors.some((e) => e.includes("pattern")), bad);
    assert.ok(prepareRecipe({ ...base, cup_type: bad, pours: [{ volume_ml: 225 }] }).errors.some((e) => e.startsWith("cup_type")), bad);
  }
  assert.equal(prepareRecipe({ ...base, name: "a\u0000b\nc", pours: [{ volume_ml: 225 }] }).recipe.name, "a b c");
  assert.ok(prepareRecipe({ ...base, name: "x".repeat(61), pours: [{ volume_ml: 225 }] }).errors.some((e) => e.startsWith("name")));
  const ten = Array.from({ length: 10 }, () => ({ volume_ml: 22.5 }));
  assert.ok(prepareRecipe({ ...base, pours: ten }).errors.some((e) => e.startsWith("pours:")));
});

test("doses must be whole grams", () => {
  const r = { name: "w", grind_size: 50, temperature_c: 93, pours: [{ volume_ml: 210 }] };
  assert.ok(prepareRecipe({ ...r, dose_g: 17.5 }).errors.some((e) => e.includes("whole grams (17 or 18)")));
  assert.deepEqual(prepareRecipe({ ...r, dose_g: 18 }).errors, []);
});

test("the last pour takes up the difference, as xBloom does", () => {
  const r = { name: "w", dose_g: 18, grind_size: 60, temperature_c: 90 };
  // The JBrC 2026 recipe (7 x 30 ml at 17.5 g) moved to 18 g at 1:12: the last pour makes 216 ml.
  const jbrc = prepareRecipe({ ...r, ratio: 12, pours: Array(7).fill({ volume_ml: 30 }) });
  assert.deepEqual(jbrc.errors, []);
  assert.deepEqual(jbrc.recipe.pours.map((p) => p.volume_ml), [30, 30, 30, 30, 30, 30, 36]);
  assert.ok(jbrc.assumed.some((a) => a.includes("30 -> 36 ml")));
  assert.deepEqual(
    prepareRecipe({ ...r, total_water_ml: 216, pours: Array(7).fill({ volume_ml: 30 }) }).recipe.pours.map((p) => p.volume_ml).at(-1),
    36,
  );
  // Fractional pours are cut to whole ml; 30.9 ml pours showed a mismatch error in the app.
  const frac = prepareRecipe({ ...r, pours: [...Array(6).fill({ volume_ml: 30.9 }), { volume_ml: 30.6 }] });
  assert.deepEqual(frac.errors, []);
  assert.deepEqual(frac.recipe.pours.map((p) => p.volume_ml), [30, 30, 30, 30, 30, 30, 36]);
  assert.equal(frac.recipe.ratio, 12);
  // 251 ml / 15 g is stored as 1:16.7, and 15 x 16.7 = 250.5 counts as 250: the last pour makes 250.
  const off = prepareRecipe({ ...r, dose_g: 15, pours: [{ volume_ml: 11 }, { volume_ml: 240 }] });
  assert.deepEqual(off.recipe.pours.map((p) => p.volume_ml), [11, 239]);
  assert.ok(off.warnings.some((w) => w.startsWith("total:")));
  // Far off is a misread recipe, not rounding.
  assert.ok(prepareRecipe({ ...r, ratio: 15, pours: [{ volume_ml: 200 }] }).errors.some((e) => e.startsWith("ratio:")));
});
