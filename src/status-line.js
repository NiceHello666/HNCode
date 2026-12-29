// The session tallies as one line of text: rounds, steps, tokens per second.
//
// WHY THIS IS ITS OWN MODULE. The terminal draws this sentence with colour codes and a hitbox
// column, and a window has no use for either: but the WORDS are worth sharing: they go through
// the i18n table, so a Chinese terminal and a Chinese window print the same thing instead of two
// translations that drift apart. Putting it here lets both front ends import it without the
// headless run pulling in tui.js, which is a large module that exists to drive a terminal.
import { t as i18nT } from './i18n.js';

let lang = 'en';

/** Point the shared wording at a language. Same two ids the rest of the UI offers. */
export function setStatusLang(next) { lang = next === 'zh' ? 'zh' : 'en'; }

function tr(key, fallback, vars) {
  const s = i18nT(lang, key) || fallback;
  if (!vars) return s;
  let out = s;
  for (const k of Object.keys(vars)) out = out.split('{' + k + '}').join(String(vars[k]));
  return out;
}

/**
 * One line: `12 turns | 3 steps | 41 tok/s` in the current language, e.g. the Chinese
 * wording in a Chinese interface.
 *
 * @param {object} o
 * @param {number} o.rounds - completed turns.
 * @param {number} o.steps - model rounds counted so far.
 * @param {number} o.tokRate - output tokens per second, already a short-window rate.
 * @param {string} [o.cost] - formatted cost; omitted when no price is known, because a guessed
 *   figure reads as "this was free" rather than "this is unknown".
 */
export function statusTallyText({ rounds = 0, steps = 0, tokRate = 0, cost = '' } = {}) {
  const parts = [];
  if (cost) parts.push(`${cost} ${tr('cost', 'cost')}`);
  parts.push(rounds === 1
    ? tr('status.turnsOne', '{n} turn', { n: rounds })
    : tr('status.turns', '{n} turns', { n: rounds }));
  parts.push(steps === 1
    ? tr('status.stepsOne', '{n} step', { n: steps })
    : tr('status.steps', '{n} steps', { n: steps }));
  // THE RATE IS ALWAYS PRINTED, ZERO INCLUDED. Zero says the model is not producing right
  // now, which is a fact about the turn; dropping the part made the row look broken.
  //
  // NOT WHEN IT IS NOT A NUMBER. A rate is measured over an interval, and an interval of zero: the first
  // chunk of a turn, a resumed session with no timing: divides into NaN, which printed as "NaN tok/s".
  // Zero says the same thing truthfully.
  const rate = Number.isFinite(tokRate) ? Math.round(tokRate) : 0;
  parts.push(`${rate} tok/s`);
  return parts.join(' | ');
}

export default { statusTallyText, setStatusLang };
