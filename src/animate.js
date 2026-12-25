// The travelling-light animation, and the spinner that goes with it.

import { lerpColor, TRUECOLOR, C } from './colors.js';
import { col } from './text.js';

// Braille spinner frames for the "Working" indicator (orange).
export const SPINNER = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'];

// The REDUCED-MOTION spinner: a single dot that breathes on a slow cycle rather than rotating a glyph. A fully static
export const REDUCED_MOTION_DOT = '●';
export const REDUCED_MOTION_CYCLE_MS = 2000;

// Stand-in for the LIVE spinner glyph inside a CACHED row. A pending thinking block must not be re-wrapped by the
export const SPIN_PLACEHOLDER = '\u0000';

/** Is reduced motion on for this session? Read from the state, or the env override. */
export function reducedMotionOn(state) {
  if (!state) return false;
  if (state.reducedMotion !== undefined) return !!state.reducedMotion;
  const env = process.env.HNCODE_REDUCED_MOTION;
  if (env !== undefined) return /^(1|true|yes|on)$/i.test(env);
  return !!(state.cfg && state.cfg.reducedMotion);
}

/** The frames a SPINNER-style animation shows: { glyph, dim }. */
export function spinnerFrame(state, tick) {
  if (reducedMotionOn(state)) {
    const t = tick !== undefined ? tick : (state && state.spin) || 0;
    return { glyph: REDUCED_MOTION_DOT, dim: Math.floor(t / (REDUCED_MOTION_CYCLE_MS / 80)) % 2 === 1 };
  }
  const n = SPINNER.length;
  const i = ((tick !== undefined ? tick : (state && state.spin) || 0) % n + n) % n;
  return { glyph: SPINNER[i], dim: false };
}

/** A sweep that SETTLES: a character the band has passed stays at 1. */
export function sweepSettle(dist, half, edge = 'cosine') {
  const h = Math.max(1e-6, half);
  if (dist >= 0) return 1;              // passed: stays lit
  if (dist <= -h) return 0;             // not yet reached
  const x = (dist + h) / h;             // 0 at the far edge, 1 at the settle point
  return edge === 'linear' ? x : 0.5 * (1 - Math.cos(Math.PI * x));
}

/** A sweep that PASSES: a character lights up under the band and returns to 0 after it. */
export function sweepPulse(dist, half, edge = 'cosine', flat = 0) {
  const h = Math.max(1e-6, half);
  if (dist <= -h || dist >= h) return 0;   // outside the light
  const core = Math.max(0, Math.min(h, flat));
  const a = Math.abs(dist);
  if (a <= core) return 1;
  const x = (a - core) / (h - core);       // 0 where the core ends, 1 at the outer edge
  if (edge === 'linear') return 1 - x;
// A GAUSSIAN SHOULDER, not a raised cosine.
  return Math.exp(-4.5 * x * x) * (1 - x * x);
}

/** The light's CORE width as a fraction of the row. */
export const LIGHT_FRACTION = 1 / 3;

/** Milliseconds per unit of `state.spin`. The spinner advances every 80ms, so a caller holding a tick count needs
 *  this to convert — named here so the timer and the geometry cannot drift apart. */
export const SPIN_TICK_MS = 80;

/** The light's FULLY LIT CORE, in characters: a quarter of the row, rounded down. */
export function lightWidth(n) {
  return Math.max(2, Math.floor(n * LIGHT_FRACTION));
}

/** The fade either side of the core, in characters, at its NARROWEST. */
export const TAIL_CHARS = 2;

/** The fade either side of the core for a row of `n` characters. */
export function tailCharsFor(n) {
  return Math.max(TAIL_CHARS, Math.min(8, Math.round(n / 4)));
}

/** The light's half-width, INCLUDING the fade. This is the extent `lightAt` sweeps. */
function totalHalf(n) {
  const want = lightWidth(n) + 2 * tailCharsFor(n);
// The band may be WIDER than the row. Capping it at the row's own length left a four-character name with a band
  const capped = Math.min(want, Math.max(3, n + 2));
  return capped / 2;
}

/** The half-width of the fully lit core, for `sweepPulse`'s `flat` parameter. */
function coreHalf(n) {
  const total = totalHalf(n) * 2;
  const core = Math.min(lightWidth(n), total);
// A THIRD, not a half. The fade is what makes a character ARRIVE, and a character that arrives in three frames
  return Math.min(core, total / 3) / 2;
}

/** The animation's frame rate: 30fps, the whole program's rate for animated rows. */
export const ANIM_FPS = 30;
export const FRAME_MS = 1000 / ANIM_FPS;

/** How long one step of the light lasts, in milliseconds. */
export const STEP_MS = 65;

/** The step for a TOOL name, slower than the Working row's. */
export const TOOL_STEP_MS = 90;

/** How far outside the row the light starts and ends, in characters. */
export const ENTRY_EXIT_CHARS = 10;

/** The margin for a row of `n` characters: the target ten, or the light's half-width if that is larger — but CAPPED so */
export function lightMargin(n) {
  const half = totalHalf(Math.max(1, n));
  return Math.max(1, Math.min(ENTRY_EXIT_CHARS, Math.max(half, Math.ceil(Math.max(1, n) / 4))));
}

/** The crossing time for a row of `count` characters — ONE FULL ROUND, entry and exit included. */
export function crossMs(count, stepMs = STEP_MS) {
  const cells = Math.max(1, count) + 2 * lightMargin(count);
  return cells * stepMs * (SWEEP_TICKS / 10);
}

/** The rest between rounds, in milliseconds. */
export const REST_MS = 300;

/** The full cycle for a row: one crossing, then the rest. `count` enters into it, because a longer row has more
 *  characters to light. */
export function cycleMs(count, stepMs = STEP_MS) {
  return crossMs(count, stepMs) + REST_MS;
}

/** The wall-clock time the light's animation began, for a row anchored at this tick. */
const lightOrigins = new Map();

/** keep separate origins. */
export function lightOrigin(key, anchor, now) {
  let origin = lightOrigins.get(key);
  if (origin === undefined) {
    void anchor;
    void now;
    origin = Date.now();
    if (!Number.isFinite(origin)) origin = Date.now();
    // EVICT THE OLDEST, never clear the map. Clearing dropped the origin of the row currently on screen, which was
    // then recreated with a fresh timestamp — the light restarted from the left edge roughly once a second.
    if (lightOrigins.size > 64) {
      const oldest = lightOrigins.keys().next().value;
      lightOrigins.delete(oldest);
    }
    lightOrigins.set(key, origin);
  }
  return origin;
}

/** How lit one character is, given its index and the row length. */
export function lightAt(phaseMs, index, count, edge = 'cosine', stepMs = STEP_MS) {
  const n = Math.max(1, count);
  // `half` is the OUTER edge (core plus the fade either side) and `core` is the part that stays at full brightness.
  const half = totalHalf(n);
  const core = coreHalf(n);
  // The character's centre. Measuring against the left edge would make the light peak BETWEEN characters, so each
  // would flash at less than full strength.
  const centre = index + 0.5;
// The centre crosses from fully off the left of the row to fully off its right, so the light slides in and out
  const margin = lightMargin(n);
  const travel = n + 2 * margin;
// THE HEAD IS CONTINUOUS, NOT QUANTISED TO WHOLE STEPS. Rounding here made a ten-character row offer the light
  const progress = Math.max(0, Math.min(1, phaseMs / crossMs(n, stepMs)));
  const head = (-margin + progress * travel) * STEP_CHARS;
// `edge` shapes the shoulder: a raised cosine leaves its outer end gentle, a linear one is sharpest where it meets
  return sweepPulse(head - centre, half, edge, core);
}

/** Paint `text` with the travelling light already mixed into each glyph. */
/** The glint for a base colour: the same hue, lifted part-way to white. */
export const GLINT_LIFT = 0.35;
export function glintFor(base) {
  const b = Array.isArray(base) ? base : [255, 140, 0];
  return [
    Math.round(b[0] + (255 - b[0]) * GLINT_LIFT),
    Math.round(b[1] + (255 - b[1]) * GLINT_LIFT),
    Math.round(b[2] + (255 - b[2]) * GLINT_LIFT),
  ];
}

/** The number of brightness steps a 256-colour terminal can actually show for one hue. */
const BANDED_STEPS = 4;

/** The colour for one character at brightness `t`, on a terminal that cannot do truecolor. */
function bandedColor(base, t) {
  // THE CUBE'S INDEX for a triple. The xterm colour cube has six levels per channel, so one hue has at most six
  // representable brightnesses — and a saturated one often fewer.
  const lvl = (v) => (v < 48 ? 0 : v < 115 ? 1 : Math.min(5, Math.round((v - 35) / 40)));
  const cubeIndex = (r, g, b) => 16 + 36 * lvl(r) + 6 * lvl(g) + lvl(b);
  // THE BANDS, built by lifting the base toward white. Scaling the base would do nothing to a channel already at
  // 255, and the lift is what the eye reads as brightness.
  const steps = [];
  for (let i = 0; i <= BANDED_STEPS; i++) {
// NOT ALL THE WAY TO WHITE. The cube's top level is a near-white, and a band that reaches it stops being a
    const w = (i / BANDED_STEPS) * 0.75;
    const idx = cubeIndex(
      Math.round(base[0] + (255 - base[0]) * w),
      Math.round(base[1] + (255 - base[1]) * w),
      Math.round(base[2] + (255 - base[2]) * w),
    );
    // A band that lands on the same entry as the one before it is not a band: it is invisible, and the ramp has
    // fewer levels than it appears to.
    if (!steps.includes(idx)) steps.push(idx);
  }
  const pick = steps[Math.min(steps.length - 1, Math.round(t * (steps.length - 1)))];
  return `\x1b[38;5;${pick}m`;
}

export function shimmerText(text, phaseMs, base, glint, edge = 'cosine', stepMs = STEP_MS) {
  const s = String(text == null ? '' : text);
  const n = s.length;
  if (!n) return '';
  const out = [];
  // WITHOUT TRUECOLOR THE RAMP IS BANDED. See BANDED_STEPS: a continuous mix quantises into two palette entries on a
  // saturated hue, which is not a gradient.
  const banded = !TRUECOLOR;
  for (let i = 0; i < n; i++) {
    const t = Math.max(0, Math.min(1, lightAt(phaseMs, i, n, edge, stepMs)));
    if (banded) {
      out.push(bandedColor(base, t) + s[i] + C.reset);
      continue;
    }
    const r = Math.round(base[0] + (glint[0] - base[0]) * t);
    const g = Math.round(base[1] + (glint[1] - base[1]) * t);
    const b = Math.round(base[2] + (glint[2] - base[2]) * t);
    out.push(col(s[i], lerpColor(r, g, b, r, g, b, 0)));
  }
  return out.join('');
}

/** How far the light advances in one step, in characters. One is the most literal reading of "move by letters": the
 *  light lands on a glyph, lights it and its neighbours, then moves on. A larger step reads as a coarser crawl. */
export const STEP_CHARS = 1;

export const SWEEP_TICKS = 20;          // ticks per half-sweep

/** How far past the band the head travels, in band widths. The Working row computes its own head and needs this too, so
 *  it is exported rather than kept private — two copies of the constant would drift. */
export const SWEEP_TRAVEL_PAD = 1;       // head runs from -BAND to 1

/** Band width in characters, scaled to the row so every row is equally smooth. */
export function bandCharsFor(n) {
  return Math.max(3, n / 2);
}

/** Frames each character spends inside the band — the smoothness measure. */
export function framesPerChar(n, ticks = SWEEP_TICKS) {
  const BAND = bandCharsFor(n) / n;
  return (BAND * ticks) / (1 + BAND * SWEEP_TRAVEL_PAD);
}


/** A slow, even breath between two colours, for a surface that is WAITING on the user. */
export function breatheColour(rest, peak, phaseMs, cycleMs = 2400, reduced = false) {
  if (reduced || !peak) return rest;
  // Cosine ease-in-out, not a triangle ramp: the brightness lingers near both ends and
  // crosses the middle quickly, which reads as breathing rather than as a sawtooth.
  const at = ((phaseMs % cycleMs) + cycleMs) % cycleMs;
  const t = 0.5 - 0.5 * Math.cos((at / Math.max(1, cycleMs)) * Math.PI * 2);
  // The colours arrive as SGR runs, so the blend happens on the NUMBERS inside them rather than on the strings.
  const a = /38;2;(\d+);(\d+);(\d+)/.exec(rest);
  const b = /38;2;(\d+);(\d+);(\d+)/.exec(peak);
  if (!a || !b) return rest;   // a named colour, not truecolor: nothing to interpolate, so leave it alone
  const mix = (i) => Math.round(Number(a[i]) + (Number(b[i]) - Number(a[i])) * t);
  return `\x1b[38;2;${mix(1)};${mix(2)};${mix(3)}m`;
}

// ---- one-shot easing and surface helpers used by the chrome animations ----

/** A smooth 0..1 ease-in-out over a cycle, so end frames meet without a seam. */
export function breath01(phaseMs, cycleMs = 1800) {
  const c = Math.max(1, cycleMs);
  const at = ((phaseMs % c) + c) % c;
  return 0.5 - 0.5 * Math.cos((at / c) * Math.PI * 2);
}

/** A one-shot fade-in: 0 at start, 1 at `dur` ms, clamped. */
export function fadeIn01(elapsedMs, dur = 180) {
  const t = Math.max(0, Math.min(1, elapsedMs / Math.max(1, dur)));
  return 1 - (1 - t) * (1 - t);
}

/** A one-shot fade-out: 1 at 0, 0 at `dur` ms, clamped. */
export function fadeOut01(elapsedMs, dur = 500) {
  const t = Math.max(0, Math.min(1, elapsedMs / Math.max(1, dur)));
  return 1 - t * t;
}

/** The typewriter reveal: how many CHARACTERS of `text` are visible `elapsedMs` into a */
export const TYPEWRITER_MS = 250;
export function typewriterCount(elapsedMs, totalChars, dur = TYPEWRITER_MS, reduced = false) {
  const n = Math.max(0, Math.round(totalChars) || 0);
  if (!n) return 0;
  if (reduced) return n;
  const d = Math.max(1, dur);
  const t = Math.max(0, Math.min(1, elapsedMs / d));
// LINEAR, and deliberately so. The first attempt used out-cubic: on a 40-character
  return Math.min(n, Math.floor(t * n));
}

/** The same reveal for a single string: the leading `elapsedMs`/`dur` portion, ready to */
export function typewriterSlice(text, elapsedMs, dur = TYPEWRITER_MS, reduced = false) {
  const s = String(text == null ? '' : text);
  const n = s.length;
  if (!n || reduced) return s;
  return s.slice(0, typewriterCount(elapsedMs, n, dur, false));
}

/** Extract the [r,g,b] of a truecolor SGR foreground escape, or null when it is a named/256 colour. */
export function escRgb(esc, channelPrefix = '38;2;') {
  const s = String(esc == null ? '' : esc);
  const i = s.indexOf(channelPrefix);
  if (i < 0) return null;
  const m = /^(\d+);(\d+);(\d+)m/.exec(s.slice(i + channelPrefix.length));
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

/** A truecolor SGR foreground escape for an [r,g,b] triple. */
export function rgbEsc(rgb) {
  return `\x1b[38;2;${Math.round(rgb[0])};${Math.round(rgb[1])};${Math.round(rgb[2])}m`;
}

/** Blend two foreground SGR colours by `t` (0 = a, 1 = b), truecolor only. */
export function mixEsc(a, b, t) {
  const ra = escRgb(a);
  const rb = escRgb(b);
  if (!ra || !rb) return t >= 1 ? b : a;
  const k = Math.max(0, Math.min(1, t));
  return rgbEsc([
    ra[0] + (rb[0] - ra[0]) * k,
    ra[1] + (rb[1] - ra[1]) * k,
    ra[2] + (rb[2] - ra[2]) * k,
  ]);
}

/** Mix a foreground colour toward a background SGR's RGB by `t` (0 = page colour, 1 = full foreground). */
export function fadeEsc(fg, bg, t) {
  const rf = escRgb(fg);
  const rb = escRgb(bg, '48;2;');
  if (!rf || !rb) return fg;
  const k = Math.max(0, Math.min(1, t));
  return rgbEsc([
    rb[0] + (rf[0] - rb[0]) * k,
    rb[1] + (rf[1] - rb[1]) * k,
    rb[2] + (rf[2] - rb[2]) * k,
  ]);
}

/** A slow breathing colour between two truecolor SGR foregrounds, by wall-clock phase. */
export function breathePair(rest, peak, phaseMs, cycleMs = 1800, reduced = false) {
  const a = escRgb(rest);
  const b = escRgb(peak);
  if (reduced || !a || !b || !TRUECOLOR) return rest;
  const k = 0.5 - 0.5 * Math.cos(((phaseMs % cycleMs) / Math.max(1, cycleMs)) * Math.PI * 2);
  return rgbEsc([
    a[0] + (b[0] - a[0]) * k,
    a[1] + (b[1] - a[1]) * k,
    a[2] + (b[2] - a[2]) * k,
  ]);
}

/** One-shot positional easing for panel and overlay transitions. */
export function easeOut(elapsed, dur, kind = 'out-cubic', reduced = false) {
  if (reduced) return 1;
  const d = Math.max(1, dur);
  const x = Math.max(0, Math.min(1, elapsed / d));
  if (kind === 'linear') return x;
  if (kind === 'in-out-cubic') return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2;
  if (kind === 'out-back') {
    const c1 = 1.70158;
    const c3 = c1 + 1;
    return 1 + c3 * Math.pow(x - 1, 3) + c1 * Math.pow(x - 1, 2);
  }
  return 1 - Math.pow(1 - x, 3);
}

/** How many rows of a panel should be visible `elapsedMs` after it opened — the height animation */
export function openRows(elapsedMs, total, dur = 120) {
  const n = Math.max(0, Math.round(total) || 0);
  if (!n) return 0;
  return Math.max(0, Math.min(n, Math.floor(easeOut(elapsedMs, dur, 'out-cubic') * n)));
}

// ---- interruptible value tween -------------------------------------------

/** The value a tween record has reached at `now`. */
export function tweenValue(rec, now) {
  if (!rec) return 0;
  const dur = Math.max(1, Number(rec.dur) || 1);
  const x = Math.max(0, Math.min(1, (now - rec.at) / dur));
  let k;
  if (rec.kind === 'linear') k = x;
  else if (rec.kind === 'in-cubic') k = x * x * x;
  else if (rec.kind === 'in-out-cubic') k = x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2;
  else k = 1 - Math.pow(1 - x, 3);   // out-cubic: quick start, soft settle
  return rec.from + (rec.to - rec.from) * k;
}

/** Retarget a tween record, starting from wherever it currently is. */
export function tweenTo(rec, target, now, dur, kind = 'out-cubic') {
  const to = Number(target) || 0;
  const d = Math.max(1, Number(dur) || 1);
  if (!rec) return { from: to, to, at: now, dur: d, kind };
  if (rec.to === to) return rec;
  return { from: tweenValue(rec, now), to, at: now, dur: d, kind };
}

/** True while a tween record is still travelling toward its target. */
export function tweenLive(rec, now) {
  if (!rec) return false;
  if (rec.from === rec.to) return false;
  return now < rec.at + Math.max(1, Number(rec.dur) || 1);
}

/** A 0..1 hover amount for one target, animated and INTERRUPTIBLE. */
export function hoverAmount(state, key, on, now = Date.now(), dur = 250) {
  const bag = state._tweens || (state._tweens = {});
  const target = on ? 1 : 0;
  let rec = bag[key];
  if (!rec) {
    rec = { from: 0, to: target, at: now, dur };
  } else if (rec.to !== target) {
    rec = tweenTo(rec, target, now, dur, 'in-out-cubic');
  }
  bag[key] = rec;
  return Math.max(0, Math.min(1, tweenValue(rec, now)));
}

/** True while any recorded tween on the state is still in flight. */
export function tweensLive(state, now = Date.now()) {
  if (!state) return false;
  for (const bag of [state._tweens, state._panelRows, state._listTween]) {
    if (!bag) continue;
    for (const k in bag) if (tweenLive(bag[k], now)) return true;
  }
  return false;
}
