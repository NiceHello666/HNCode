// The travelling-light animation, and the spinner that goes with it.
//
// Everything here is geometry: a phase in milliseconds becomes a brightness per character. No module here knows what
// a transcript is, which is what lets the same sweep drive the Working row and a pending tool row without the two
// drifting apart — they were once two hand-written copies of the same loop, and one of them stepped at a different
// rate until its light never finished a round.

import { lerpColor, TRUECOLOR, C } from './colors.js';
import { col } from './text.js';

// Braille spinner frames for the "Working" indicator (orange).
export const SPINNER = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'];

// The REDUCED-MOTION spinner: a single dot that breathes on a slow cycle rather than rotating a glyph. A fully static
// glyph reads as "hung", so the slow brightness change is what says "still working" without any motion. Two seconds
// is slow enough not to draw the eye.
export const REDUCED_MOTION_DOT = '●';
export const REDUCED_MOTION_CYCLE_MS = 2000;

// Stand-in for the LIVE spinner glyph inside a CACHED row. A pending thinking block must not be re-wrapped by the
// spin tick, so its preview is cached with this sentinel and the real frame is substituted afterwards. It occupies
// zero columns, so the swap never disturbs the layout.
export const SPIN_PLACEHOLDER = '\u0000';

/** Is reduced motion on for this session? Read from the state, or the env override. */
export function reducedMotionOn(state) {
  if (!state) return false;
  if (state.reducedMotion !== undefined) return !!state.reducedMotion;
  const env = process.env.HNCODE_REDUCED_MOTION;
  if (env !== undefined) return /^(1|true|yes|on)$/i.test(env);
  return !!(state.cfg && state.cfg.reducedMotion);
}

/**
 * The frames a SPINNER-style animation shows: { glyph, dim }.
 *
 * In normal mode the glyph rotates and is never dim. In reduced motion the glyph is a constant dot whose brightness
 * flips once per second. Returning both pieces means every caller — the Working row, a pending tool, a thinking
 * preview — gets the same treatment from one place.
 */
export function spinnerFrame(state, tick) {
  if (reducedMotionOn(state)) {
    const t = tick !== undefined ? tick : (state && state.spin) || 0;
    return { glyph: REDUCED_MOTION_DOT, dim: Math.floor(t / (REDUCED_MOTION_CYCLE_MS / 80)) % 2 === 1 };
  }
  const n = SPINNER.length;
  const i = ((tick !== undefined ? tick : (state && state.spin) || 0) % n + n) % n;
  return { glyph: SPINNER[i], dim: false };
}

/**
 * A sweep that SETTLES: a character the band has passed stays at 1.
 *
 * The shape the Working row's colour phase needs, and two earlier attempts got it wrong by reusing a travelling
 * PULSE: a ramp DOWN as the head passes makes a character light up and then go dark again, so the phrase never
 * becomes orange at all.
 *
 * The convention, stated once:
 *
 *   `dist >= 0`          the band is past this character -> 1 (settled)
 *   `-half < dist < 0`   the band is on it -> ramp 0 -> 1
 *   `dist <= -half`      not reached yet -> 0
 *
 * `dist` is `head - position`, so a LARGER `dist` means "further behind the head". `edge` shapes only the transition:
 * `cosine` keeps both ends gentle, `linear` is sharpest at the settle point.
 */
export function sweepSettle(dist, half, edge = 'cosine') {
  const h = Math.max(1e-6, half);
  if (dist >= 0) return 1;              // passed: stays lit
  if (dist <= -h) return 0;             // not yet reached
  const x = (dist + h) / h;             // 0 at the far edge, 1 at the settle point
  return edge === 'linear' ? x : 0.5 * (1 - Math.cos(Math.PI * x));
}

/**
 * A sweep that PASSES: a character lights up under the band and returns to 0 after it.
 *
 * The counterpart to `sweepSettle`, and the difference is the whole point:
 *
 *   sweepSettle  a character the band has passed STAYS at 1 — paint being laid down
 *   sweepPulse   a character returns to 0 once the band leaves — a light moving over
 *
 * `half` is the HALF-width of the light, so `2 * half` is its full width, and `flat` is the half-width of its FULLY
 * LIT CORE:
 *
 *   |dist| <= flat          the core, at 1
 *   flat < |dist| < half    a shoulder, falling from 1 to 0
 *
 * Both outer ends reach 0, which is what makes the light arrive and leave without a seam. `flat = 0` ramps across
 * the whole width leaving a single bright point; `flat = half` is a solid block with no fade.
 */
export function sweepPulse(dist, half, edge = 'cosine', flat = 0) {
  const h = Math.max(1e-6, half);
  if (dist <= -h || dist >= h) return 0;   // outside the light
  const core = Math.max(0, Math.min(h, flat));
  const a = Math.abs(dist);
  if (a <= core) return 1;
  const x = (a - core) / (h - core);       // 0 where the core ends, 1 at the outer edge
  if (edge === 'linear') return 1 - x;
  // A GAUSSIAN SHOULDER, not a raised cosine.
  //
  // A cosine falls fastest in the middle of its shoulder, so the light's edge reads as a ramp with two visible
  // knees — one where it leaves the core and one where it meets the dark. A gaussian spends most of its width in
  // the faint end, so the light fades OUT of nothing and INTO nothing: the eye sees a sheen with a soft edge rather
  // than a bright block with a gradient attached.
  //
  // `4.5` is the sharpness: higher would bring back the knees, lower would wash the whole row. The `(1 - x²)` factor
  // is what makes the curve reach exactly 0 at the outer edge — a gaussian alone is still ~1% there, and a hard cut
  // shows as a step.
  return Math.exp(-4.5 * x * x) * (1 - x * x);
}

/**
 * The light's CORE width as a fraction of the row.
 *
 * Claude Code's shimmer has no core at all — a single index is bright. A glint is a point travelling along the row,
 * not a wash sweeping over it.
 *
 * WHY NOT NARROWER: the eye reads CONTINUITY from overlap. Two neighbours are lit at once only while the band is at
 * least a third of the row — narrower, and the next character starts lighting after the previous one has gone dark,
 * which is the "bright squares crawling one cell at a time" a reader described: lit-then-dark events with a gap
 * between them, not a sheen crossing the word. (Measured on a four-character name: peaks nine frames apart, each
 * character lit for nineteen — the shape was right, the width was not.)
 */
export const LIGHT_FRACTION = 1 / 3;

/** Milliseconds per unit of `state.spin`. The spinner advances every 80ms, so a caller holding a tick count needs
 *  this to convert — named here so the timer and the geometry cannot drift apart. */
export const SPIN_TICK_MS = 80;

/**
 * The light's FULLY LIT CORE, in characters: a quarter of the row, rounded down.
 *
 * Rounding down is deliberate: `Working...` is ten characters, so its core is two. A fractional width is something
 * no terminal draws. The floor of 2 keeps a short row visible — a one-character core with a fade either side barely
 * registers.
 *
 * This is the core, NOT the total extent: `TAIL_CHARS` of fade is added either side.
 */
export function lightWidth(n) {
  return Math.max(2, Math.floor(n * LIGHT_FRACTION));
}

/**
 * The fade either side of the core, in characters, at its NARROWEST.
 *
 * A FIXED tail is what made the light look like a hard band: four characters of fade is a sharp edge in truecolor
 * whatever the row's length, so a short row got a light as wide as its own fade and a long row got a stripe with
 * hard sides. The tail now scales with the row — see `tailCharsFor` — and this is the floor it never goes below.
 *
 * Two, not one: a band of one character is wide enough in truecolor but vanishes under 256 colours, where a single
 * lit cell is a blink.
 */
export const TAIL_CHARS = 2;

/**
 * The fade either side of the core for a row of `n` characters.
 *
 * SCALED, because a fade is a fraction of the light and not a number of cells. A quarter of the row on each side
 * means the light arrives and leaves over as much room as its core occupies, so the shape is the same on
 * `Working...` and on a forty-character phrase — the short row is not a stripe and the long one is not a wash.
 * Capped at 8 so a very long row does not spend its whole width fading.
 */
export function tailCharsFor(n) {
  return Math.max(TAIL_CHARS, Math.min(8, Math.round(n / 4)));
}

/**
 * The light's half-width, INCLUDING the fade. This is the extent `lightAt` sweeps.
 *
 * THE TAILS ARE CAPPED so the light stays narrower than the row: the total is held to `n - 1`, which keeps at least
 * one dark column at each end. Those dark columns are what make the light read as an object with edges instead of as
 * a row that brightens and dims.
 *
 * The CORE gives way first — `coreHalf` shrinks with the cap — because the fade is what makes the light arrive and
 * leave smoothly, and a short row needs that more than a wide middle.
 */
function totalHalf(n) {
  const want = lightWidth(n) + 2 * tailCharsFor(n);
  // The band may be WIDER than the row. Capping it at the row's own length left a four-character name with a band
  // three characters across, of which the core took two — so there was half a character of fade on each side, and
  // a neighbour was never in it. A band that is allowed to overhang the row's ends is what buys the fade its room.
  const capped = Math.min(want, Math.max(3, n + 2));
  return capped / 2;
}

/**
 * The half-width of the fully lit core, for `sweepPulse`'s `flat` parameter.
 *
 * THE CORE NEVER OUTWEIGHS ITS FADE. A short row's core could otherwise fill almost the whole band — on `Read`
 * the light rose from 0 to 1 in three frames and then sat at full brightness for five, which is exactly the
 * "bright squares crawling one cell at a time" a reader described: a rising edge, a plateau, and nothing smooth
 * between. Holding the core to half the band guarantees the fade has at least as much room as the bright part,
 * so every character spends more frames arriving than it does being lit.
 */
function coreHalf(n) {
  const total = totalHalf(n) * 2;
  const core = Math.min(lightWidth(n), total);
  // A THIRD, not a half. The fade is what makes a character ARRIVE, and a character that arrives in three frames
  // while its neighbour is still dark reads as a square lighting up rather than as a light passing over. With the
  // core at a third, the shoulder spans two thirds of the band — wider than a character step, so a neighbour is
  // always somewhere on its own rise.
  return Math.min(core, total / 3) / 2;
}

/** The animation's frame rate: 30fps, the whole program's rate for animated rows. */
export const ANIM_FPS = 30;
export const FRAME_MS = 1000 / ANIM_FPS;

/**
 * How long one step of the light lasts, in milliseconds.
 *
 * FIXED, rather than following the output rate. That was tried and dropped: a model writing slowly got a sweep so
 * slow it looked stuck, a fast one got a blur, and the same row changed pace between turns for no reason the reader
 * could see. One rate is calmer and predictable, which is what an ambient indicator needs to be.
 */
export const STEP_MS = 65;

/**
 * The step for a TOOL name, slower than the Working row's.
 *
 * A tool name is short — `Read` is four characters — so at the Working row's rate the light crosses it quickly and
 * the row is dark for the rest of the cycle, which reads as a single flash rather than as movement.
 *
 * BUT NOT AS SLOW AS IT USED TO BE. At 150ms the neighbours' peaks were 300ms apart while each character stayed lit
 * for 630ms: the light had left one character long before the next began, and a four-character name read as four
 * separate blinks — the "bright squares crawling one cell at a time" a reader reported. At 90ms the peaks are 180ms
 * apart, well inside each character's lit span, so two neighbours are always lit together and the light is one
 * shape crossing the word. The cycle is still long enough that the row goes dark between rounds, so it reads as
 * movement and not as a flash.
 */
export const TOOL_STEP_MS = 90;

/**
 * How far outside the row the light starts and ends, in characters.
 *
 * TEN, exactly as Claude Code's `messageWidth + 20` splits into ten either side. This is what sets the pace of a
 * round: a 10-character row travels 30 cells, so a round is 1500ms. A shorter margin made the sweep finish sooner and
 * read as a twitch. It must not be shorter than the light's own half-width either, or the light would still be
 * lighting the last characters when the round ended; `lightMargin` takes the larger of the two.
 */
export const ENTRY_EXIT_CHARS = 10;

/**
 * The margin for a row of `n` characters: the target ten, or the light's half-width if that is larger — but CAPPED so
 * the light reaches the text in reasonable time.
 *
 * Ten cells either side is what makes the timing match on a long row. On a SHORT row it is most of the cycle: `Edit`
 * is four characters, so the light spends its first several steps still outside the text, showing nothing. A row that
 * looks frozen and then blinks once reads as broken.
 */
export function lightMargin(n) {
  const half = totalHalf(Math.max(1, n));
  return Math.max(1, Math.min(ENTRY_EXIT_CHARS, Math.max(half, Math.ceil(Math.max(1, n) / 4))));
}

/**
 * The crossing time for a row of `count` characters — ONE FULL ROUND, entry and exit included.
 *
 * `SWEEP_TICKS` IS THE RESOLUTION KNOB. At a lower value a ten-character row crossed in too few frames, and the light
 * traversed its own band in a third of that, so each glyph took only a handful of distinct brightness values and the
 * fade read as a step. Every doubling of the tick count doubles the frames each glyph is under the light, which is
 * the only way to make the fade finer without changing its shape or its speed across the row.
 */
export function crossMs(count, stepMs = STEP_MS) {
  const cells = Math.max(1, count) + 2 * lightMargin(count);
  return cells * stepMs * (SWEEP_TICKS / 10);
}

/**
 * The rest between rounds, in milliseconds.
 *
 * NOT zero. With `REST_MS = 0` the sweep wrapped straight back to the start the instant it left the right edge, so
 * the row went from "light on the last letter" to "light on nothing" to "light on the first letter" within two frames
 * — which reads as the animation resetting rather than restarting.
 */
export const REST_MS = 300;

/** The full cycle for a row: one crossing, then the rest. `count` enters into it, because a longer row has more
 *  characters to light. */
export function cycleMs(count, stepMs = STEP_MS) {
  return crossMs(count, stepMs) + REST_MS;
}

/**
 * The wall-clock time the light's animation began, for a row anchored at this tick.
 *
 * `spin` advances every SPIN_TICK_MS while the render path redraws far more often, so a phase taken straight from the
 * tick count steps in 80ms jumps. Converting the anchor ONCE to a wall-clock origin lets every later frame measure
 * real elapsed time instead.
 *
 * The store is MODULE-LEVEL, and deliberately not a field on `state`: the caller for a pending tool row is
 * `formatToolLine`, which has no access to `state`, and reading it there threw "state is not defined" and took the
 * whole TUI down through the unhandledRejection handler. The key is the anchor tick, so a new turn gets a new origin.
 */
const lightOrigins = new Map();

/**
 * @param {string} key     identifies the animation — `tool:12`, `work:12` — so two rows anchored on the same tick
 *                         keep separate origins.
 * @param {number} anchor  the tick the animation began on.
 * @param {number} now     the tick it is being drawn at.
 *
 * `key` and `anchor` are separate arguments on purpose. An earlier version took only the anchor and derived the key
 * from it, so a caller passing an already-prefixed `tool:0` produced `(0 - 'tool:0') * 80` — arithmetic on a string,
 * which is NaN. The origin became NaN, every colour became an invalid escape, and the terminal drew the row in the
 * default colour: a silent failure that looked like the animation simply not running.
 */
export function lightOrigin(key, anchor, now) {
  let origin = lightOrigins.get(key);
  if (origin === undefined) {
    // THE ORIGIN IS "NOW", NOT BACK-DATED FROM THE TICK COUNT.
    //
    // Back-dating picked up the phase the anchor implied, but the first frame a row is DRAWN is not the tick its
    // anchor was set on — the start animation runs first, several ticks earlier. That made the sweep begin part-way
    // across, so the light appeared to jump forward and then restart from the left.
    //
    // `anchor` and `now` stay in the signature because callers pass them and the shape is part of the contract.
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

/**
 * How lit one character is, given its index and the row length.
 *
 * Returns 0..1. The position arrives as an INDEX and the row length rather than a pre-divided fraction, because the
 * light's width is itself a fraction of the row — both are then in the same unit of "characters", so the light cannot
 * be scaled twice by accident.
 *
 * `phaseMs` is MILLISECONDS within the cycle, not a tick count. Time is the right unit because the light's smoothness
 * depends on how far it moves per RENDERED frame, and the frame rate is not the caller's spinner tick. Stepping by
 * that tick forced a many-second crossing on a long row.
 */
export function lightAt(phaseMs, index, count, edge = 'cosine', stepMs = STEP_MS) {
  const n = Math.max(1, count);
  // `half` is the OUTER edge (core plus the fade either side) and `core` is the part that stays at full brightness.
  const half = totalHalf(n);
  const core = coreHalf(n);
  // The character's centre. Measuring against the left edge would make the light peak BETWEEN characters, so each
  // would flash at less than full strength.
  const centre = index + 0.5;
  // The centre crosses from fully off the left of the row to fully off its right, so the light slides in and out
  // rather than popping into existence on the first character.
  //
  // THE REST HALF NEEDS NO SPECIAL CASE. Past the crossing the progress exceeds 1 and the head travels further past
  // the row's right edge — where `sweepPulse` is already 0 — so the light is dark by the same arithmetic that makes it
  // leave.
  const margin = lightMargin(n);
  const travel = n + 2 * margin;
  // THE HEAD IS CONTINUOUS, NOT QUANTISED TO WHOLE STEPS. Rounding here made a ten-character row offer the light
  // about twenty distinct positions, so each glyph saw a handful of brightness values — a visible step ramp. The
  // position is a FLOAT: the pulse is already continuous in `dist`, so every frame lands the light somewhere between
  // two cells and the fade is as fine as the frame rate allows.
  const progress = Math.max(0, Math.min(1, phaseMs / crossMs(n, stepMs)));
  const head = (-margin + progress * travel) * STEP_CHARS;
  // `edge` shapes the shoulder: a raised cosine leaves its outer end gentle, a linear one is sharpest where it meets
  // the core. It arrives as a PARAMETER rather than being read from config, because this is a module-level function
  // and the TUI state lives in a closure — the trap that once made a pending tool row throw and take the TUI down.
  return sweepPulse(head - centre, half, edge, core);
}

/**
 * Paint `text` with the travelling light already mixed into each glyph.
 *
 * ONE FUNCTION FOR BOTH ANIMATED ROWS — the Working row and a pending tool's "Using <Tool>" — because they were two
 * hand-written copies of the same loop. That is how they drifted: one stepped at a different rate inside a different
 * cycle length, and the slow one could not finish a round before its own modulus wrapped.
 *
 * Everything about the light is decided here — the rate, the shoulder shape, the band width — so a change lands on
 * both rows at once.
 *
 * @param {string}   text     the row's text
 * @param {number}   phaseMs  milliseconds into the cycle
 * @param {number[]} base     resting colour, [r, g, b]
 * @param {number[]} glint    the colour the light lifts the text toward
 * @param {string}   edge     shoulder shape: 'cosine' (default) or 'linear'
 * @returns {string}          ANSI, ready to splice into a row
 */
/**
 * The glint for a base colour: the same hue, lifted part-way to white.
 *
 * The light that travels across a word must be a SHADE of the word, not another colour.
 * `[255, 240, 120]` against orange reads as "this text is yellow now" — a status change —
 * while a few percent of lift reads as a sheen passing over.
 *
 * Derived rather than fixed because the base is not fixed: the Working row turns blue while
 * a compaction runs. A single hard-coded warm glint stayed yellow over that blue base, which
 * is two colours fighting rather than one highlight.
 *
 * 0.35, NOT 0.26. Measured in the xterm-256 index: orange `[255,140,0]` quantises to 214 and its
 * 0.26 glint `[255,170,66]` to 215 — one step, invisible in a 256-colour terminal. 0.35 lands on
 * 221 (7 steps), which is the visible-but-still-a-sheen range.
 */
export const GLINT_LIFT = 0.35;
export function glintFor(base) {
  const b = Array.isArray(base) ? base : [255, 140, 0];
  return [
    Math.round(b[0] + (255 - b[0]) * GLINT_LIFT),
    Math.round(b[1] + (255 - b[1]) * GLINT_LIFT),
    Math.round(b[2] + (255 - b[2]) * GLINT_LIFT),
  ];
}

/**
 * The number of brightness steps a 256-colour terminal can actually show for one hue.
 *
 * WHY A COUNT AND NOT A RAMP. The xterm palette has a colour cube with six levels per channel and a grey ramp with
 * twenty-four, but a HUE like this one lands in a range where the cube gives it two representable steps. The whole
 * shimmer — a continuous ramp from the base colour to a shade of it — quantised into those two steps is not a
 * gradient at all: it is the base colour, then the lit colour, and the reader sees one square light up and then the
 * next. That is the "bright squares crawling one cell at a time" a reader described, and it is a PALETTE fact, not a
 * curve fact: no smoothing of the curve can produce steps the palette does not have.
 *
 * So on a terminal without truecolor the light is drawn in DISCRETE bands instead, each one a real, different
 * colour the terminal can render — the base colour, then progressively brighter steps of the same hue. Four bands is
 * what the cube affords for a saturated hue without the top of the range turning into a different colour.
 */
const BANDED_STEPS = 4;

/**
 * The colour for one character at brightness `t`, on a terminal that cannot do truecolor.
 *
 * A BAND, NOT A MIX. The bands are the base hue at four levels of lightness, and each is quantised on its own so
 * they land on DIFFERENT palette entries — a mix that lands on the same entry as its neighbour is invisible.
 */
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
    // shade of the hue — it becomes a different colour, which is the very thing the lift was avoiding. Three
    // quarters of the way is as far as a band can go and still read as the base colour, lit.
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

/**
 * Band width in characters, scaled to the row so every row is equally smooth.
 *
 * HALF THE ROW, with a floor of 3 characters. Because the band is then always `n/2`, `BAND = 0.5` for every row of 6+
 * characters, so frames-per-character — and therefore the visual smoothness — is the SAME for a short tool name and a
 * long phrase. An earlier version capped the band at 6 characters, which made BAND shrink as the row grew: a long row
 * got fewer frames per character, so the cap defeated the very scaling it was part of.
 */
export function bandCharsFor(n) {
  return Math.max(3, n / 2);
}

/** Frames each character spends inside the band — the smoothness measure. */
export function framesPerChar(n, ticks = SWEEP_TICKS) {
  const BAND = bandCharsFor(n) / n;
  return (BAND * ticks) / (1 + BAND * SWEEP_TRAVEL_PAD);
}


/**
 * A slow, even breath between two colours, for a surface that is WAITING on the user.
 *
 * The screen has exactly one state where the user is the bottleneck: a prompt that blocks the agent until they answer
 * (a tool approval, a plan review, a question). Those boxes are currently drawn in a flat border colour, which reads as
 * ordinary chrome — and a reader busy in another window has no cue that the program has stopped for them.
 *
 * NOT the travelling light. A sweep says "work is happening", which is the opposite of the truth here: nothing is
 * happening until someone presses a key. A breath is the shape for waiting.
 *
 * `t` is a 0..1 triangle over the cycle, so the two ends meet exactly and there is no visible seam when it repeats.
 * Reduced motion collapses this to the resting colour: a surface that fades in and out is motion, and the point of
 * the setting is that there is none.
 *
 * @param {string} rest  the colour the surface rests at (an SGR foreground or background run)
 * @param {string} peak  the colour it breathes toward
 * @param {number} phaseMs milliseconds into the cycle
 * @param {number} cycleMs length of one full breath
 * @param {boolean} [reduced] true to return `rest` unchanged
 */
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

/**
 * The typewriter reveal: how many CHARACTERS of `text` are visible `elapsedMs` into a
 * `dur`-ms reveal, clamped to `text.length`.
 *
 * The default duration is 250ms: every animation in the program plays inside a quarter
 * second, and the typewriter is no exception. Character count, not column count: a CJK
 * glyph is one character and two columns, and the caller slices by character with
 * `sliceAnsi`. Reduced motion returns the whole string at once.
 */
export const TYPEWRITER_MS = 250;
export function typewriterCount(elapsedMs, totalChars, dur = TYPEWRITER_MS, reduced = false) {
  const n = Math.max(0, Math.round(totalChars) || 0);
  if (!n) return 0;
  if (reduced) return n;
  const d = Math.max(1, dur);
  const t = Math.max(0, Math.min(1, elapsedMs / d));
  // LINEAR, and deliberately so. The first attempt used out-cubic: on a 40-character
  // notice 70% of the glyphs arrived in the first 300ms and the last 10 took the other
  // 700 — the tail crawled one glyph every few frames and read as the text sticking,
  // not as typing. A typewriter is a constant-rate machine: every glyph takes the same
  // slice of the budget, so the reveal reads as even writing the whole way and still
  // finishes inside the 1s ceiling.
  return Math.min(n, Math.floor(t * n));
}

/**
 * The same reveal for a single string: the leading `elapsedMs`/`dur` portion, ready to
 * draw. Everything after the cut is the caller's padding, so a partially typed row never
 * shifts the layout.
 */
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

/**
 * Blend two foreground SGR colours by `t` (0 = a, 1 = b), truecolor only.
 * Falls back to `b` when either side is a named or 256-colour escape, so no row changes on such terminals.
 */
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

/**
 * Mix a foreground colour toward a background SGR's RGB by `t` (0 = page colour, 1 = full foreground).
 * Used to fade a notice in/out; non-truecolor falls back to the foreground.
 */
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

/**
 * A slow breathing colour between two truecolor SGR foregrounds, by wall-clock phase.
 *
 * Used for chrome that should read as "alive" while work is in flight — the title rule, the
 * active todo marker. Non-truecolor (or reduced motion) keeps `rest` unchanged.
 */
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

/**
 * One-shot positional easing for panel and overlay transitions.
 *
 * `kind` picks the curve: 'out-cubic' overshoots nothing and lands fast (the default for something
 * entering), 'in-out-cubic' is symmetric (a panel that grows in H while its rows settle), 'out-back'
 * goes slightly past 1 and comes back — a small spring, used for a card that pops in.
 *
 * Returns 0..1 eased for `elapsed` ms over `dur` ms, clamped at both ends. `reduced` collapses it to
 * 1 immediately, so a caller that multiplies a distance by this gives a motionless UI.
 */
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

/**
 * How many rows of a panel should be visible `elapsedMs` after it opened — the height animation
 * that lets a list UNFOLD instead of appearing at full size.
 *
 * Rounded DOWN and clamped to [0, total]: a fractional row would make the layout arithmetic and the
 * drawn rows disagree (the same class of bug the height/render pairs in panels.js exist to prevent),
 * so the count is always an integer a caller can use for both.
 */
export function openRows(elapsedMs, total, dur = 120) {
  const n = Math.max(0, Math.round(total) || 0);
  if (!n) return 0;
  return Math.max(0, Math.min(n, Math.floor(easeOut(elapsedMs, dur, 'out-cubic') * n)));
}

// ---- interruptible value tween -------------------------------------------
// A tiny retained tween: one record per animated value, RETARGETED in place. When
// the target changes mid-flight the new tween starts from the value the old one
// has reached right now, so an animation can be interrupted and reversed without
// snapping to either end. `at` is also what tells the render ticker to keep going.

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

/**
 * A 0..1 hover amount for one target, animated and INTERRUPTIBLE.
 *
 * First sight fades IN from 0 when the pointer arrives on the target; a target that
 * is off starts settled at 0. Every later change retargets from the value on screen,
 * so leaving mid-fade reverses from where it was instead of snapping.
 */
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
