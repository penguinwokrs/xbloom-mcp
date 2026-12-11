// Recipe model: normalise what the agent sends, check it against the machine's
// limits, and convert between that shape and the xBloom cloud's shape.
//
// Limits come from two sources that do not always agree:
//   - Alshekhi/xbloom-py spec.py (read from the xBloom app's code)
//   - denull0/xbloom-agent custom-instructions.md
// Where they disagree, a value outside both is an error and a value inside
// only one is a warning, so the user can check it against the app.

export const PATTERNS = { centered: 1, spiral: 2, circular: 3 };
const PATTERN_NAMES = Object.fromEntries(Object.entries(PATTERNS).map(([k, v]) => [v, k]));

export const CUP_TYPES = { xpod: 1, omni: 2, other: 3, tea: 4 };
const CUP_NAMES = Object.fromEntries(Object.entries(CUP_TYPES).map(([k, v]) => [v, k]));
const CUP_ALIASES = {
  xpod: "xpod", "x-pod": "xpod", pod: "xpod",
  omni: "omni", "omni dripper": "omni", dripper: "omni",
  other: "other",
  tea: "tea", "omni tea": "tea", "tea brewer": "tea",
};
const CUP_DOSE = { xpod: [15, 15], omni: [5, 18], other: [5, 25], tea: [1, 5] };

export const DEFAULTS = {
  cup_type: "omni",
  grind_rpm: 90,
  pattern: "spiral",
  flow_rate: 3.0,
  pause_seconds: 0,
  coffee_color: "#C9D5B8",
  tea_color: "#A8C686",
};

const ROOM_TEMP = 20; // shown as "RT" in the app
const BOILING = 98; // shown as "BP" in the app

/** Fields that have to be given, given the active defaults. */
export function requiredFor(defaults = {}) {
  const d = { ...DEFAULTS, ...defaults };
  const req = ["dose_g", "water: total_water_ml, ratio, or pours[].volume_ml / pours[].until_ml"];
  if (d.grind_size === undefined) req.push("grind_size (coffee only: the number on the xBloom grinder scale, never another grinder's clicks)");
  if (d.temperature_c === undefined) req.push("pours[].temperature_c, or a top-level temperature_c for every pour");
  if (!d.split) req.push("pours (no default split is configured)");
  return req;
}

export const SPEC = {
  defaults_help:
    "Defaults for cup_type, grind_size, grind_rpm, temperature_c, pattern, flow_rate, pause_seconds and " +
    "split ({ pours, pause_seconds }: how total_water_ml is divided when no pours are given) come from " +
    "~/.config/xbloom-mcp/defaults.json; active_defaults shows the values in use.",
  other_defaults: {
    name: "'<dose>g <water>ml' when not given",
    use_grinder: "true (false: pour without grinding, e.g. a rinse; grind_size is then not needed)",
    "pours[].agitate_before / agitate_after": false,
    ratio: "derived from the water and dose_g",
  },
  limits: {
    cup_type: "omni (Omni dripper), other, xpod, tea",
    dose_g: "whole grams only (the cloud rejects 17.5); error outside 1-31; the app's range per cup: omni 5-18, other 5-25, xpod 15, tea 1-5",
    grind_size: "error outside 1-120; sources disagree on the scale (1-80 vs 40-120), so values below 40 or above 80 are warned",
    grind_rpm: "60-120; the app uses steps of 10",
    ratio: "1:N, the app uses N from 5 to 25 in steps of 0.5",
    pours: "1-9 pours; tea: at most 3 steeps of 90 ml",
    "pours[].volume_ml": "1-240 per pour, whole ml; the last pour is adjusted so the pours add up to dose x ratio (cut to whole ml), as xBloom does; more than 5% off is an error",
    "pours[].temperature_c": "40-95, or 'RT' (room temperature, stored as 20) or 'BP' (boiling point, stored as 98)",
    "pours[].pattern": "centered, spiral, circular",
    "pours[].flow_rate": "3.0-3.5 ml/s",
    "pours[].pause_seconds": "wait after the pour; error above 255 (tea 360); the app may cap it at 59",
    "bypass.volume_ml": "5-100",
    color: "#RRGGBB",
  },
  timing:
    "Recipes written as start times (0:00 bloom, 0:45 second pour, ...) can pass pours[].start_s for every pour instead of pause_seconds. " +
    "The pause after each pour is then next start - this start - volume_ml / flow_rate, rounded.",
};

const MAX_NAME = 60;

/** Text without control characters, with runs of whitespace collapsed. */
export function cleanText(s) {
  return String(s ?? "").replace(/[\u0000-\u001f\u007f-\u009f]/g, " ").replace(/\s+/g, " ").trim();
}

function num(v) {
  if (typeof v === "number") return Number.isFinite(v) ? v : undefined;
  if (typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v))) return Number(v);
  return undefined;
}

/**
 * Splits a whole number of ml into whole-ml parts proportional to weights.
 * Every part is rounded down and the last pour takes all of the remainder, as the xBloom app does.
 */
function splitWhole(total, weights) {
  const sum = weights.reduce((a, b) => a + b, 0);
  const out = weights.map((w) => Math.floor((w * total) / sum + 1e-9));
  out[out.length - 1] += total - out.reduce((a, b) => a + b, 0);
  return out;
}

function round1(n) {
  return Math.round(n * 10) / 10;
}

function parseTemp(v) {
  if (typeof v === "string") {
    const s = v.trim().toUpperCase();
    if (s === "RT") return ROOM_TEMP;
    if (s === "BP") return BOILING;
  }
  return num(v);
}

function tempValid(t) {
  return t === ROOM_TEMP || t === BOILING || (t >= 40 && t <= 95);
}

function parseRatio(v) {
  if (typeof v === "string" && v.includes(":")) {
    const [a, b] = v.split(":").map((s) => num(s));
    if (a && b) return b / a;
    return undefined;
  }
  return num(v);
}

function parseCup(v) {
  if (v === undefined || v === null || v === "") return undefined;
  if (typeof v === "number") return Object.hasOwn(CUP_NAMES, v) ? CUP_NAMES[v] : undefined;
  const key = String(v).trim().toLowerCase();
  return Object.hasOwn(CUP_ALIASES, key) ? CUP_ALIASES[key] : undefined;
}

function parseBool(v) {
  return v === true || v === 1 || v === "true";
}

/**
 * Check the user's defaults with the same rules as recipe input.
 * Returns { clean, errors }: invalid entries are dropped from clean and reported once.
 */
export function checkDefaults(defaults = {}) {
  const clean = {};
  const errors = [];
  const bad = (k, v, rule) => errors.push(`defaults ${k}: '${JSON.stringify(v)}' ${rule} (fix the defaults file)`);
  for (const [k, v] of Object.entries(defaults ?? {})) {
    switch (k) {
      case "cup_type": {
        const c = parseCup(v);
        c ? (clean[k] = c) : bad(k, v, "is not one of omni, other, xpod, tea");
        break;
      }
      case "grind_size": {
        const n = num(v);
        n !== undefined && n >= 1 && n <= 120 ? (clean[k] = n) : bad(k, v, "must be 1-120");
        break;
      }
      case "grind_rpm": {
        const n = num(v);
        n !== undefined && n >= 60 && n <= 120 ? (clean[k] = n) : bad(k, v, "must be 60-120");
        break;
      }
      case "temperature_c": {
        const t = parseTemp(v);
        t !== undefined && tempValid(t) ? (clean[k] = v) : bad(k, v, "must be 40-95, RT or BP");
        break;
      }
      case "pattern": {
        const p = String(v).trim().toLowerCase();
        Object.hasOwn(PATTERNS, p) ? (clean[k] = p) : bad(k, v, "is not centered, spiral or circular");
        break;
      }
      case "flow_rate": {
        const n = num(v);
        n !== undefined && n >= 3.0 && n <= 3.5 ? (clean[k] = n) : bad(k, v, "must be 3.0-3.5");
        break;
      }
      case "pause_seconds": {
        const n = num(v);
        Number.isInteger(n) && n >= 0 && n <= 255 ? (clean[k] = n) : bad(k, v, "must be a whole number 0-255");
        break;
      }
      case "split": {
        const n = num(v?.pours);
        const sp = num(v?.pause_seconds ?? 0);
        Number.isInteger(n) && n >= 1 && n <= 9 && Number.isInteger(sp) && sp >= 0 && sp <= 255
          ? (clean[k] = { pours: n, pause_seconds: sp })
          : bad(k, v, "needs pours 1-9 and pause_seconds 0-255, both whole numbers");
        break;
      }
      default:
        break;
    }
  }
  return { clean, errors };
}

/**
 * Normalise and check a recipe in the agent-facing shape.
 * Returns { recipe, errors, warnings, missing, assumed }.
 * ratioMismatch: "warn" keeps a stored ratio that does not match the pours
 * (used when an edit leaves the dose, ratio and pours alone).
 * `recipe` is complete only when errors and missing are both empty.
 */
export function prepareRecipe(input, { ratioMismatch = "error", defaults = {} } = {}) {
  const errors = [];
  const warnings = [];
  const missing = [];
  const assumed = [];
  const src = input && typeof input === "object" ? input : {};
  const recipe = {};
  const checked = checkDefaults(defaults);
  errors.push(...checked.errors);
  const d = { ...DEFAULTS, ...checked.clean };

  // name (filled in at the end when not given)
  const name = typeof src.name === "string" ? cleanText(src.name) : "";
  if (name.length > MAX_NAME) errors.push(`name: ${name.length} characters; keep it to ${MAX_NAME}`);
  recipe.name = name;

  // cup type
  let cup = parseCup(src.cup_type);
  if (src.cup_type !== undefined && src.cup_type !== null && src.cup_type !== "" && !cup) {
    errors.push(`cup_type: '${src.cup_type}' is not one of omni, other, xpod, tea`);
  }
  if (!cup) {
    cup = parseCup(d.cup_type) ?? "omni";
    if (src.cup_type === undefined || src.cup_type === null || src.cup_type === "") assumed.push(`cup_type: ${cup}`);
  }
  recipe.cup_type = cup;
  const isTea = cup === "tea";

  // dose
  const dose = num(src.dose_g);
  if (dose === undefined) missing.push("dose_g");
  else if (dose < 1 || dose > 31) errors.push(`dose_g: ${dose} g is outside 1-31`);
  else if (!Number.isInteger(dose)) {
    // The cloud rejects these with "The pouring data under this recipe is abnormal" (seen on a live account).
    errors.push(`dose_g: ${dose} g; xBloom only accepts whole grams (${Math.floor(dose)} or ${Math.ceil(dose)})`);
  } else {
    const [lo, hi] = CUP_DOSE[cup];
    if (dose < lo || dose > hi) warnings.push(`dose_g: ${dose} g is outside the app's ${lo}-${hi} g for cup_type ${cup}`);
  }
  recipe.dose_g = dose;

  // grinder (coffee only). use_grinder: false is a recipe that pours without grinding, e.g. a rinse.
  const useGrinder = !isTea && src.use_grinder !== false && src.use_grinder !== "false";
  recipe.use_grinder = useGrinder;
  if (isTea) {
    recipe.grind_size = null;
    recipe.grind_rpm = null;
  } else {
    let grind = num(src.grind_size);
    if (grind === undefined && useGrinder) {
      grind = d.grind_size;
      if (grind === undefined) missing.push("grind_size");
      else assumed.push(`grind_size: ${grind}`);
    }
    if (grind === undefined) {
      // no grinding, no grind size
    }
    else if (grind < 1 || grind > 120) errors.push(`grind_size: ${grind} is outside 1-120`);
    else {
      if (!Number.isInteger(grind)) warnings.push(`grind_size: ${grind} is not a whole number`);
      if (useGrinder && (grind < 40 || grind > 80)) {
        warnings.push(`grind_size: ${grind} is outside 40-80, where the two sources' scales overlap; confirm it against the xBloom app`);
      }
    }
    recipe.grind_size = grind;

    let rpm = num(src.grind_rpm);
    if (rpm === undefined) {
      rpm = d.grind_rpm;
      if (useGrinder) assumed.push(`grind_rpm: ${rpm}`);
    } else if (rpm < 60 || rpm > 120) errors.push(`grind_rpm: ${rpm} is outside 60-120`);
    else if (rpm % 10 !== 0) warnings.push(`grind_rpm: ${rpm} is not a multiple of 10, which the app uses`);
    recipe.grind_rpm = rpm;
  }

  // pours
  const topTemp = src.temperature_c !== undefined ? parseTemp(src.temperature_c) : undefined;
  if (src.temperature_c !== undefined && (topTemp === undefined || !tempValid(topTemp))) {
    errors.push(`temperature_c: '${src.temperature_c}' must be 40-95, RT or BP`);
  }
  let inPours = Array.isArray(src.pours) ? src.pours.filter((p) => p && typeof p === "object") : [];
  const givenWater = src.total_water_ml !== undefined ? num(src.total_water_ml) : undefined;
  if (src.total_water_ml !== undefined && (givenWater === undefined || givenWater <= 0)) {
    errors.push(`total_water_ml: '${src.total_water_ml}' must be a number above 0`);
  }
  if (!inPours.length) {
    // No pours: split the water by the default split, if there is one.
    const r = src.ratio !== undefined ? parseRatio(src.ratio) : undefined;
    const water = givenWater ?? (dose !== undefined && r ? round1(dose * r) : undefined);
    const split = d.split;
    const n = split?.pours;
    const sp = split?.pause_seconds;
    if (water === undefined) missing.push("total_water_ml (or ratio, or pours)");
    else if (!split) missing.push("pours");
    else if (!Number.isInteger(water)) {
      errors.push(`total_water_ml: ${water} ml; xBloom only takes whole ml (${Math.floor(water)} or ${Math.ceil(water)})`);
    } else {
      const vols = splitWhole(water, Array(n).fill(1));
      inPours = vols.map((v, i) => ({ volume_ml: v, pause_seconds: i === n - 1 ? 0 : sp }));
      assumed.push(`pours: ${water} ml split into ${n} pours (${vols.join(" / ")} ml), ${sp} s pause after each but the last`);
    }
  }

  const hasVol = inPours.some((p) => p.volume_ml !== undefined);
  const hasUntil = inPours.some((p) => p.until_ml !== undefined);
  if (hasVol && hasUntil) errors.push("pours: give either volume_ml or until_ml for every pour, not a mix");
  const hasStart = inPours.some((p) => p.start_s !== undefined);
  const hasPause = inPours.some((p) => p.pause_seconds !== undefined);
  if (hasStart && hasPause) errors.push("pours: give either start_s or pause_seconds, not both");
  if (hasStart && inPours.some((p) => num(p.start_s) === undefined)) {
    errors.push("pours: when start_s is used, every pour needs a numeric start_s");
  }

  const defaulted = { pattern: [], flow_rate: [], pause_seconds: [], temperature_c: [] };
  let prevUntil = 0;
  const pours = inPours.map((p, i) => {
    const n = i + 1;
    const out = {};
    const pname = typeof p.name === "string" ? cleanText(p.name) : "";
    if (pname.length > MAX_NAME) errors.push(`pours[${i}].name: ${pname.length} characters; keep it to ${MAX_NAME}`);
    out.name = pname
      ? pname
      : isTea ? `Steep ${n}` : i === 0 ? "Bloom" : `Pour ${n}`;

    // volume
    let vol;
    if (hasUntil && !hasVol) {
      const until = num(p.until_ml);
      if (until === undefined) missing.push(`pours[${i}].until_ml`);
      else {
        vol = round1(until - prevUntil);
        if (vol <= 0) errors.push(`pours[${i}].until_ml: ${until} is not above the previous ${prevUntil}`);
        prevUntil = until;
      }
    } else {
      vol = num(p.volume_ml);
      if (vol === undefined) missing.push(`pours[${i}].volume_ml`);
      else if (vol <= 0) errors.push(`pours[${i}].volume_ml: ${vol} must be above 0`);
    }
    if (vol !== undefined && vol > 0) {
      if (vol > 240) errors.push(`pours[${i}].volume_ml: ${vol} ml is above 240`);
      if (isTea && vol > 90) warnings.push(`pours[${i}].volume_ml: ${vol} ml is above the 90 ml the tea brewer takes per steep`);
    }
    out.volume_ml = vol;

    // temperature
    let rawT = p.temperature_c !== undefined ? p.temperature_c : src.temperature_c;
    if (rawT === undefined && d.temperature_c !== undefined) {
      rawT = d.temperature_c;
      defaulted.temperature_c.push(n);
    }
    const t = parseTemp(rawT);
    if (rawT === undefined) missing.push(`pours[${i}].temperature_c`);
    else if (t === undefined || !tempValid(t)) {
      if (p.temperature_c !== undefined) errors.push(`pours[${i}].temperature_c: '${rawT}' must be 40-95, RT or BP`);
    }
    out.temperature_c = t;

    // pattern
    if (p.pattern === undefined) {
      out.pattern = isTea ? "circular" : d.pattern;
      if (!isTea) defaulted.pattern.push(n);
    } else {
      const pat = String(p.pattern).trim().toLowerCase();
      if (!Object.hasOwn(PATTERNS, pat)) errors.push(`pours[${i}].pattern: '${p.pattern}' is not centered, spiral or circular`);
      out.pattern = pat;
    }

    // flow
    let flow = num(p.flow_rate);
    if (p.flow_rate === undefined) {
      flow = d.flow_rate;
      defaulted.flow_rate.push(n);
    } else if (flow === undefined || flow < 3.0 || flow > 3.5) {
      errors.push(`pours[${i}].flow_rate: '${p.flow_rate}' is outside 3.0-3.5`);
    }
    out.flow_rate = flow;

    // pause (start_s handled after the loop)
    if (!hasStart) {
      const pause = num(p.pause_seconds);
      if (p.pause_seconds === undefined) {
        out.pause_seconds = d.pause_seconds;
        defaulted.pause_seconds.push(n);
      } else if (pause === undefined || !Number.isInteger(pause)) {
        errors.push(`pours[${i}].pause_seconds: '${p.pause_seconds}' must be a whole number of seconds`);
      } else out.pause_seconds = pause;
    }

    out.agitate_before = parseBool(p.agitate_before);
    out.agitate_after = parseBool(p.agitate_after);
    return out;
  });

  if (hasStart && !hasPause && inPours.every((p) => num(p.start_s) !== undefined)) {
    const starts = inPours.map((p) => num(p.start_s));
    pours.forEach((out, i) => {
      if (i === pours.length - 1) {
        out.pause_seconds = 0;
        return;
      }
      if (out.volume_ml === undefined || out.flow_rate === undefined) return;
      const pourTime = out.volume_ml / out.flow_rate;
      const pause = Math.round(starts[i + 1] - starts[i] - pourTime);
      if (pause < 0) {
        errors.push(
          `pours[${i + 1}].start_s: ${starts[i + 1]} s comes before pour ${i + 1} can finish ` +
            `(${out.volume_ml} ml at ${out.flow_rate} ml/s takes about ${Math.ceil(pourTime)} s from ${starts[i]} s)`,
        );
      } else out.pause_seconds = pause;
    });
    if (!errors.some((e) => e.includes("start_s"))) {
      warnings.push("pause_seconds were computed from start_s assuming each pour takes volume_ml / flow_rate seconds");
    }
  }

  const maxPause = isTea ? 360 : 255;
  pours.forEach((out, i) => {
    const pz = out.pause_seconds;
    if (pz === undefined) return;
    if (pz < 0 || pz > maxPause) errors.push(`pours[${i}].pause_seconds: ${pz} is outside 0-${maxPause}`);
    else if (!isTea && pz > 59) warnings.push(`pours[${i}].pause_seconds: ${pz} s is above 59, which the app may not allow`);
  });

  if (pours.length > 9) errors.push(`pours: ${pours.length} pours; the app allows up to 9`);
  if (isTea && pours.length > 3) warnings.push(`pours: ${pours.length} steeps; the tea brewer takes up to 3`);
  const which = (list) => (list.length === pours.length ? "every pour" : `pour ${list.join(", ")}`);
  if (defaulted.temperature_c.length) assumed.push(`temperature_c: ${d.temperature_c} for ${which(defaulted.temperature_c)}`);
  if (defaulted.pattern.length) assumed.push(`pattern: ${d.pattern} for ${which(defaulted.pattern)}`);
  if (defaulted.flow_rate.length) assumed.push(`flow_rate: ${d.flow_rate} for ${which(defaulted.flow_rate)}`);
  if (defaulted.pause_seconds.length) assumed.push(`pause_seconds: ${d.pause_seconds} for ${which(defaulted.pause_seconds)}`);
  recipe.pours = pours;

  let ratio = src.ratio !== undefined ? parseRatio(src.ratio) : undefined;
  if (src.ratio !== undefined && (ratio === undefined || ratio <= 0)) {
    errors.push(`ratio: '${src.ratio}' must be a number N or '1:N'`);
    ratio = undefined;
  }

  // Whole ml, with the last pour taking up any difference, however many pours there are. This is
  // xBloom's rule: the machine works in whole ml and needs the pours to add up to exactly
  // dose x ratio, cut to whole ml. Otherwise the app reports "セグメント累積水量と抽出比率が不一致".
  const vols = pours.map((p) => p.volume_ml);
  const allVols = vols.length > 0 && vols.every((v) => typeof v === "number" && v > 0);
  if (allVols) {
    const sum = vols.reduce((a, b) => a + b, 0);
    let target;
    let from = "";
    if (givenWater !== undefined && givenWater > 0) {
      from = "total_water_ml";
      if (Number.isInteger(givenWater)) target = givenWater;
      else errors.push(`total_water_ml: ${givenWater} ml; xBloom only takes whole ml (${Math.floor(givenWater)} or ${Math.ceil(givenWater)})`);
    } else if (ratio !== undefined && dose && ratioMismatch !== "warn") {
      target = Math.floor(dose * ratio + 1e-6);
      from = "ratio";
    } else {
      target = Math.round(sum);
    }
    if (target !== undefined && src.ratio === undefined && dose && !isTea) {
      const r = round1(target / dose);
      const counted = Math.floor(dose * r + 1e-6);
      if (counted !== target) {
        warnings.push(
          `total: ${target} ml / ${dose} g is stored as 1:${r}, which the machine counts as ${counted} ml; ` +
            `the last pour makes up ${counted} ml instead`,
        );
        target = counted;
      }
    }
    if (target !== undefined && from && Math.abs(sum - target) > target * 0.05) {
      // Too far off to be rounding: the recipe was probably misread.
      errors.push(
        from === "ratio"
          ? `ratio: 1:${ratio} with ${dose} g means ${target} ml, but the pours add up to ${round1(sum)} ml`
          : `total_water_ml: ${givenWater} ml, but the pours add up to ${round1(sum)} ml`,
      );
      target = undefined;
    }
    if (target !== undefined) {
      const whole = vols.map((v) => Math.floor(v + 1e-9));
      const last = target - whole.slice(0, -1).reduce((a, b) => a + b, 0);
      whole[whole.length - 1] = last;
      if (last <= 0 || last > 240) {
        errors.push(`pours: to make ${target} ml the last pour would be ${last} ml; give pours that add up to about ${target} ml`);
      } else if (whole.some((v, i) => v !== vols[i])) {
        const lastWas = vols[vols.length - 1];
        assumed.push(
          `pours: whole ml, the last pour ${lastWas} -> ${last} ml so they add up to ${target} ml (xBloom adjusts the last pour)`,
        );
        whole.forEach((v, i) => (pours[i].volume_ml = v));
      }
    }
  }

  // ratio and total water
  const total = allVols ? round1(pours.reduce((a, p) => a + p.volume_ml, 0)) : vols.length && vols.every((v) => typeof v === "number") ? round1(vols.reduce((a, b) => a + b, 0)) : undefined;
  recipe.total_water_ml = total;

  let mismatch = false;
  if (ratio !== undefined) {
    if (dose !== undefined && total !== undefined && Math.abs(dose * ratio - total) > 0.5 && !errors.some((e) => e.startsWith("ratio:"))) {
      mismatch = true;
      (ratioMismatch === "warn" ? warnings : errors).push(
        `ratio: 1:${ratio} with ${dose} g means ${round1(dose * ratio)} ml, but the pours add up to ${total} ml`,
      );
    }
  } else if (dose && total !== undefined) {
    ratio = round1(total / dose);
    if (Math.abs(ratio * 2 - Math.round(ratio * 2)) > 1e-9) {
      warnings.push(`ratio: ${total} ml / ${dose} g = 1:${ratio}, which is not on the app's 0.5 grid; the app may show it rounded`);
    }
  }
  if (ratio !== undefined) {
    ratio = round1(ratio);
    if (!isTea && (ratio < 5 || ratio > 25)) warnings.push(`ratio: 1:${ratio} is outside the app's 1:5-1:25`);
    // The machine accepts a recipe only when dose x ratio, cut to whole ml, equals the sum of the pours.
    if (!mismatch && !errors.some((e) => e.startsWith("ratio:")) && !isTea && dose && total !== undefined && Number.isInteger(total) && Math.floor(dose * ratio + 1e-6) !== total) {
      const ok = [-2, -1, 1, 2].map((k) => total + k).filter((t) => Math.floor(dose * round1(t / dose) + 1e-6) === t);
      errors.push(
        `ratio: ${dose} g x 1:${ratio} is ${round1(dose * ratio)} ml, which the machine counts as ${Math.floor(dose * ratio + 1e-6)} ml, ` +
          `but the pours add up to ${total} ml` + (ok.length ? `; totals that work with ${dose} g: ${ok.join(", ")} ml` : ""),
      );
    }
  }
  recipe.ratio = ratio;

  // bypass
  recipe.bypass = null;
  if (src.bypass && typeof src.bypass === "object") {
    const bv = num(src.bypass.volume_ml);
    const bt = parseTemp(src.bypass.temperature_c);
    if (bv === undefined) missing.push("bypass.volume_ml");
    else if (bv < 5 || bv > 100) errors.push(`bypass.volume_ml: ${bv} is outside 5-100`);
    if (src.bypass.temperature_c === undefined) missing.push("bypass.temperature_c");
    else if (bt === undefined || !tempValid(bt)) errors.push(`bypass.temperature_c: '${src.bypass.temperature_c}' must be 40-95, RT or BP`);
    recipe.bypass = { volume_ml: bv, temperature_c: bt };
  }

  // color
  if (src.color !== undefined) {
    if (typeof src.color !== "string" || !/^#[0-9a-fA-F]{6}$/.test(src.color)) errors.push(`color: '${src.color}' must be #RRGGBB`);
    recipe.color = src.color;
  } else recipe.color = isTea ? DEFAULTS.tea_color : DEFAULTS.coffee_color;

  if (!recipe.name) {
    if (dose !== undefined && total !== undefined) {
      recipe.name = `${dose}g ${total}ml`;
      assumed.push(`name: ${recipe.name}`);
    } else if (!missing.length) missing.push("name");
  }

  return { recipe, errors, warnings, missing, assumed };
}

export function summarize(r) {
  const lines = [];
  lines.push(`${r.name || "(no name)"} [${r.cup_type}]`);
  const head = [`${r.dose_g ?? "?"} g`];
  if (r.ratio !== undefined) head.push(`1:${r.ratio}`);
  if (r.total_water_ml !== undefined) head.push(`${r.total_water_ml} ml`);
  if (r.cup_type !== "tea") {
    if (r.use_grinder === false) head.push("no grinding");
    else head.push(`grind ${r.grind_size ?? "?"}`, `${r.grind_rpm ?? "?"} rpm`);
  }
  lines.push(head.join(", "));
  let t = 0;
  (r.pours || []).forEach((p, i) => {
    const temp = p.temperature_c === ROOM_TEMP ? "RT" : p.temperature_c === BOILING ? "BP" : `${p.temperature_c ?? "?"}°C`;
    const ag = [p.agitate_before && "agitate before", p.agitate_after && "agitate after"].filter(Boolean).join(", ");
    lines.push(
      `${i + 1}. ${p.name}: ${p.volume_ml ?? "?"} ml, ${temp}, ${p.pattern}, ${p.flow_rate} ml/s, ` +
        `pause ${p.pause_seconds ?? "?"} s${ag ? `, ${ag}` : ""} (starts ~${Math.round(t)} s)`,
    );
    if (typeof p.volume_ml === "number" && p.flow_rate) t += p.volume_ml / p.flow_rate + (p.pause_seconds || 0);
  });
  if (r.bypass) lines.push(`bypass: ${r.bypass.volume_ml} ml at ${r.bypass.temperature_c}°C`);
  return lines.join("\n");
}

/** Build the recipe fields of a tuRecipeAdd / tuRecipeUpdate body. */
export function toCloudBody(r) {
  const isTea = r.cup_type === "tea";
  const pourList = r.pours.map((p) => ({
    theName: p.name,
    volume: p.volume_ml,
    temperature: p.temperature_c,
    flowRate: p.flow_rate,
    pattern: PATTERNS[p.pattern],
    pausing: p.pause_seconds,
    isEnableVibrationBefore: p.agitate_before ? 1 : 2,
    isEnableVibrationAfter: p.agitate_after ? 1 : 2,
  }));
  const grinds = !isTea && r.use_grinder !== false;
  const body = {
    theName: r.name,
    dose: r.dose_g,
    grandWater: r.ratio,
    grinderSize: isTea ? 50 : r.grind_size,
    rpm: isTea ? 60 : r.grind_rpm ?? DEFAULTS.grind_rpm,
    cupType: CUP_TYPES[r.cup_type],
    adaptedModel: 1,
    isEnableBypassWater: r.bypass ? 1 : 2,
    isSetGrinderSize: grinds ? 1 : 2,
    theColor: r.color,
    theSubsetId: 0,
    bypassTemp: r.bypass ? r.bypass.temperature_c : 85.0,
    bypassVolume: r.bypass ? r.bypass.volume_ml : 5.0,
    subSetType: 2,
    appPlace: [4],
    createTimeStamp: Date.now(),
    isShortcuts: 2,
    pourDataJSONStr: JSON.stringify(pourList),
  };
  // A recipe without grinding has no grind size in the app's own data.
  if (body.grinderSize === undefined || body.grinderSize === null) delete body.grinderSize;
  return body;
}

function cloudPours(raw) {
  if (Array.isArray(raw.pourList)) return raw.pourList;
  if (typeof raw.pourDataJSONStr === "string") {
    try {
      const parsed = JSON.parse(raw.pourDataJSONStr);
      if (Array.isArray(parsed)) return parsed;
    } catch {
      // fall through
    }
  }
  return [];
}

function repairName(name) {
  // The server sometimes returns a no-break space as UTF-8 read as Latin-1.
  return String(name ?? "").replace(/Â |Â /g, " ").replace(/\s+/g, " ").trim().replace(/[\u0000-\u001f\u007f-\u009f]/g, "");
}

/** Convert a cloud recipe (list item or RecipeDetail recipeVo) to the agent-facing shape. */
export function fromCloud(raw) {
  const cup = parseCup(Number(raw.cupType)) ?? "omni";
  const isTea = cup === "tea";
  const pours = cloudPours(raw).map((p, i) => ({
    name: cleanText(p.theName) || (isTea ? `Steep ${i + 1}` : i === 0 ? "Bloom" : `Pour ${i + 1}`),
    volume_ml: Number(p.volume),
    temperature_c: Number(p.temperature),
    pattern: Object.hasOwn(PATTERN_NAMES, Number(p.pattern)) ? PATTERN_NAMES[Number(p.pattern)] : "spiral",
    flow_rate: Number(p.flowRate ?? DEFAULTS.flow_rate),
    pause_seconds: Number(p.pausing ?? 0),
    agitate_before: Number(p.isEnableVibrationBefore) === 1,
    agitate_after: Number(p.isEnableVibrationAfter) === 1,
  }));
  const out = {
    recipe_id: raw.tableId,
    name: repairName(raw.theName),
    cup_type: cup,
    dose_g: Number(raw.dose),
    ratio: Number(raw.grandWater),
    total_water_ml: round1(pours.reduce((a, p) => a + (p.volume_ml || 0), 0)),
  };
  if (!isTea) {
    out.use_grinder = Number(raw.isSetGrinderSize) !== 2;
    if (raw.grinderSize !== undefined && raw.grinderSize !== null) out.grind_size = Number(raw.grinderSize);
    if (raw.rpm !== undefined && raw.rpm !== null) out.grind_rpm = Number(raw.rpm);
  }
  out.pours = pours;
  if (Number(raw.isEnableBypassWater) === 1) {
    out.bypass = { volume_ml: Number(raw.bypassVolume), temperature_c: Number(raw.bypassTemp) };
  }
  if (raw.theColor) out.color = raw.theColor;
  if (raw.shareRecipeLink) out.share_url = raw.shareRecipeLink;
  return out;
}

/**
 * Merge an edit onto a recipe already in the agent-facing shape.
 * A new pours list replaces the old one whole.
 */
export function mergeEdit(current, changes) {
  const merged = { ...current };
  delete merged.recipe_id;
  delete merged.share_url;
  delete merged.total_water_ml;
  for (const [k, v] of Object.entries(changes)) {
    if (k === "recipe_id" || v === undefined) continue;
    merged[k] = v;
  }
  // A new water amount without new pours scales the stored pours, keeping their shape.
  const dose = num(changes.dose_g) ?? current.dose_g;
  const ratio = changes.ratio !== undefined ? parseRatio(changes.ratio) : undefined;
  const water = num(changes.total_water_ml) ?? (ratio && dose ? round1(dose * ratio) : undefined);
  const oldTotal = current.pours.reduce((a, p) => a + (p.volume_ml || 0), 0);
  if (water !== undefined && changes.pours === undefined && oldTotal > 0) {
    // Whole ml per pour; a fractional water amount is left for validation to reject.
    const vols = Number.isInteger(water)
      ? splitWhole(water, current.pours.map((p) => p.volume_ml || 0))
      : current.pours.map((p) => round1(((p.volume_ml || 0) * water) / oldTotal));
    merged.pours = current.pours.map((p, i) => ({ ...p, volume_ml: vols[i] }));
  }
  // The stored ratio no longer holds once the dose, the water or the pours change.
  if (changes.ratio === undefined && (changes.pours !== undefined || changes.dose_g !== undefined || water !== undefined)) {
    delete merged.ratio;
  }
  // A top-level temperature in an edit without pours applies to every pour.
  if (changes.temperature_c !== undefined && changes.pours === undefined) {
    merged.pours = merged.pours.map((p) => ({ ...p, temperature_c: changes.temperature_c }));
  }
  if (changes.bypass === null) delete merged.bypass;
  return merged;
}
