// Pure frontend logic — no Tauri imports, unit-tested with `npm test`.
// Its words come from `src/locales/<lang>/core.json` (i18n.js); every number
// it writes is in 123 digits, in both languages.

import { formatDate, plural, t } from './i18n.js';

// What «بأرقام هندية» writes: the only place the app turns digits Hindi, and
// only when the user asks it to.
const ARABIC_DIGITS = ['٠', '١', '٢', '٣', '٤', '٥', '٦', '٧', '٨', '٩'];

// ─── «لصق محوَّلًا» (phase 10, Sultan's decisions of 2026-12-02) ──────────

/** The seven ⌃⏎ offers, in the menu's order: a transform's number in the
 * menu is its place here. Rust turns the full text at paste time
 * (paste_arabic.rs); the panel only asks which of them would change an item
 * (`transformChanges`). Both sides are held to
 * tests/fixtures/arabic-transforms-vectors.json. `example` is shown beside
 * the name: a before and after, a phrase, or nothing. */
// The label (and a phrase example) are read in the interface language each
// time they are asked for; the before-and-after examples are Arabic text in
// both languages, since that is what the transforms turn.
const transform = (id, key, example) => ({
  id,
  get label() {
    return t(`core.transform.${key}`);
  },
  get example() {
    return example === 'phrase' ? t(`core.transform.${key}.example`) : example;
  },
});
export const TRANSFORMS = [
  transform('tashkeel', 'tashkeel', ['مُحَمَّد', 'محمد']),
  transform('tatweel', 'tatweel', ['الســلام', 'السلام']),
  transform('latin-digits', 'latinDigits', ['١٢٣', '123']),
  transform('hindi-digits', 'hindiDigits', ['123', '١٢٣']),
  transform('bidi-marks', 'bidiMarks', null),
  transform('steady', 'steady', 'phrase'),
  transform('layout', 'layout', ['hgsghl', 'السلام']),
];

const within = (ranges) => (ch) => {
  const cp = ch.codePointAt(0);
  return ranges.some(([lo, hi]) => cp >= lo && cp <= hi);
};
// The same ranges as paste_arabic.rs, character for character.
const isArabicLetter = within([
  [0x0620, 0x063f], [0x0641, 0x064a], [0x066e, 0x066f], [0x0671, 0x06d3],
  [0x06d5, 0x06d5], [0x06ee, 0x06ef], [0x06fa, 0x06fc], [0x06ff, 0x06ff],
  [0x0750, 0x077f], [0x08a0, 0x08c9], [0xfb50, 0xfd3d], [0xfd50, 0xfdc7],
  [0xfdf0, 0xfdfb], [0xfe80, 0xfefc],
]);
// What «بلا تشكيل» drops besides tatweel. The combining madda and hamzas
// stay (in decomposed text they spell أ إ آ), as do ۝ ۞ ۩ and the small
// waw and yeh.
const isTashkeel = within([
  [0x064b, 0x0652], [0x0656, 0x065e], [0x0670, 0x0670], [0x06d6, 0x06dc],
  [0x06df, 0x06e4], [0x06e7, 0x06e8], [0x06ea, 0x06ed],
]);
// The letters Apple's Arabic keyboard layouts type: what «بتصحيح التخطيط»
// can turn back into a key (پ, say, has none).
const isKeyedArabicLetter = within([[0x0621, 0x063a], [0x0641, 0x064a]]);
const isKeptMark = within([[0x0610, 0x061a], [0x0653, 0x0655], [0x065f, 0x065f]]);
const isBidiMark = within([[0x061c, 0x061c], [0x200e, 0x200f], [0x202a, 0x202e], [0x2066, 0x2069]]);
const isHebrewLetter = within([[0x05d0, 0x05ea], [0x05ef, 0x05f2], [0xfb1d, 0xfb1d], [0xfb1f, 0xfb28], [0xfb2a, 0xfb4f]]);
const inRtlBlock = within([[0x0590, 0x08ff], [0xfb1d, 0xfdff], [0xfe70, 0xfeff]]);
const TATWEEL = 'ـ';
const WHITE = /\p{White_Space}/u;
const ALPHABETIC = /\p{Alphabetic}/u;
const LATIN_LETTER = /[A-Za-z]/;
const DIGIT = /[0-9]/;
const LINE_BREAK = /[\n\r\v\f\u0085\u2028\u2029]/u;

/** Which tatweels join two letters: only those go. One that ends a word
 * stays, as in «هـ» and «صـ», and so does one on its own. */
function joiningTatweels(chars) {
  const passes = (c) => c === TATWEEL || isTashkeel(c) || isKeptMark(c);
  const afterLetter = new Array(chars.length).fill(false);
  let letter = false;
  chars.forEach((c, i) => {
    afterLetter[i] = letter;
    if (!passes(c)) letter = isArabicLetter(c);
  });
  const joining = new Array(chars.length).fill(false);
  letter = false;
  for (let i = chars.length - 1; i >= 0; i -= 1) {
    if (chars[i] === TATWEEL) joining[i] = afterLetter[i] && letter;
    if (!passes(chars[i])) letter = isArabicLetter(chars[i]);
  }
  return joining;
}

function withoutTashkeel(text) {
  const chars = Array.from(text);
  const joining = joiningTatweels(chars);
  return chars.filter((c, i) => !joining[i] && !isTashkeel(c)).join('');
}

function withoutTatweel(text) {
  const chars = Array.from(text);
  const joining = joiningTatweels(chars);
  return chars.filter((_, i) => !joining[i]).join('');
}

function latinDigits(text) {
  return Array.from(text, (c) => {
    const cp = c.codePointAt(0);
    if (cp >= 0x0660 && cp <= 0x0669) return String(cp - 0x0660);
    if (cp >= 0x06f0 && cp <= 0x06f9) return String(cp - 0x06f0);
    return { '٫': '.', '٬': ',', '٪': '%' }[c] ?? c;
  }).join('');
}

/** How many points the number around `at` has: digits, points and commas. */
function pointsInNumber(word, at) {
  const part = (c) => DIGIT.test(c) || c === '.' || c === ',';
  let start = at;
  while (start > 0 && part(word[start - 1])) start -= 1;
  let end = at;
  while (end < word.length && part(word[end])) end += 1;
  return word.slice(start, end).filter((c) => c === '.').length;
}

function toHindi(word) {
  const digit = (k) => k >= 0 && k < word.length && DIGIT.test(word[k]);
  // A keycap emoji is a digit, then U+FE0F or U+20E3 («1», U+FE0F, U+20E3):
  // it stays whole (RA-019), as in paste_arabic.rs.
  const keycap = (k) => word[k + 1] === '\uFE0F' || word[k + 1] === '\u20E3';
  return word
    .map((c, k) => {
      if (DIGIT.test(c) && keycap(k)) return c;
      if (DIGIT.test(c)) return ARABIC_DIGITS[Number(c)];
      if (c === '.' && digit(k - 1) && digit(k + 1) && pointsInNumber(word, k) === 1) return '٫';
      if (c === ',' && digit(k - 1) && digit(k + 1) && digit(k + 2) && digit(k + 3) && !digit(k + 4)) return '٬';
      if (c === '%' && digit(k - 1)) return '٪';
      return c;
    })
    .join('');
}

/** A word with a Latin letter stays (H2O, a link, an address), and so does a
 * number right after a Latin word of two letters or more across spaces alone
 * («iPhone 15», Sultan, 2026-12-02). */
function hindiDigits(text) {
  const chars = Array.from(text);
  let out = '';
  let afterLatinWord = false;
  let i = 0;
  while (i < chars.length) {
    if (WHITE.test(chars[i])) {
      if (LINE_BREAK.test(chars[i])) afterLatinWord = false;
      out += chars[i];
      i += 1;
      continue;
    }
    const start = i;
    while (i < chars.length && !WHITE.test(chars[i])) i += 1;
    const word = chars.slice(start, i);
    const latin = word.filter((c) => LATIN_LETTER.test(c)).length;
    out += latin > 0 || (afterLatinWord && DIGIT.test(word[0])) ? word.join('') : toHindi(word);
    afterLatinWord = latin >= 2 && LATIN_LETTER.test(word[word.length - 1]);
  }
  return out;
}

const RLM = '‏';
const LRM = '‎';
const RLI = '⁧';
const LRI = '⁦';
const PDI = '⁩';

/** A line with Arabic in it, between a mark and an isolate of the direction
 * most of its letters read in (Arabic wins a tie). */
function steadyLine(line) {
  const end = line.endsWith('\r') ? '\r' : '';
  const body = end ? line.slice(0, -1) : line;
  const wrapped =
    (body.startsWith(RLM + RLI) || body.startsWith(LRM + LRI)) && body.endsWith(PDI);
  const chars = Array.from(body);
  if (wrapped || !chars.some(isArabicLetter)) return line;
  const rtl = chars.filter((c) => isArabicLetter(c) || isHebrewLetter(c)).length;
  const ltr = chars.filter((c) => ALPHABETIC.test(c) && !inRtlBlock(c)).length;
  return rtl >= ltr ? `${RLM}${RLI}${body}${PDI}${end}` : `${LRM}${LRI}${body}${PDI}${end}`;
}

const TURN = {
  tashkeel: withoutTashkeel,
  tatweel: withoutTatweel,
  'latin-digits': latinDigits,
  'hindi-digits': hindiDigits,
  'bidi-marks': (text) => Array.from(text).filter((c) => !isBidiMark(c)).join(''),
  steady: (text) => text.split('\n').map(steadyLine).join('\n'),
};

/** The text a transform turns `text` into, as Rust pastes it; `null` for an
 * unknown id and for «بتصحيح التخطيط», whose key tables live in the system. */
export function transformText(id, text) {
  const turn = TURN[id];
  return turn ? turn(String(text ?? '')) : null;
}

/** Whether a transform would change this text: what the menu offers.
 * «بتصحيح التخطيط» is offered wherever there is a letter a keyboard layout
 * types: a Latin one, or an Arabic one Apple's Arabic layouts have a key for. */
export function transformChanges(id, text) {
  const value = String(text ?? '');
  if (id === 'layout') return Array.from(value).some((c) => LATIN_LETTER.test(c) || isKeyedArabicLetter(c));
  const turned = transformText(id, value);
  return turned !== null && turned !== value;
}

/** Whether «بلا تشكيل» would change this text: harakat and their kin, the
 * superscript alef, Quranic marks, or a tatweel between two letters. */
export function hasTashkeel(text) {
  return transformChanges('tashkeel', text);
}

/** A release's `YYYY-MM-DD` as a reader says it (audit 022 ج3): «20 أكتوبر
 * 2026» in Arabic, “October 20, 2026” in English — the interface language's
 * long date, in 123 digits. A calendar day, so it is never shifted by a time
 * zone. `null` for anything that is not such a date. */
export function releaseDate(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/u.exec(String(iso ?? ''));
  if (!m) return null;
  const [year, month, day] = m.slice(1).map(Number);
  const at = new Date(Date.UTC(year, month - 1, day));
  if (at.getUTCFullYear() !== year || at.getUTCMonth() !== month - 1 || at.getUTCDate() !== day) {
    return null;
  }
  return formatDate(at, { year: 'numeric', month: 'long', day: 'numeric', timeZone: 'UTC' });
}

/** Strips Arabic diacritics (tashkeel) and tatweel, folds Arabic-Indic digits
 *  to Western, and folds the two spellings people actually disagree about —
 *  forgiving search in both directions.
 *
 *  This is the search normalizer and nothing else: stored and displayed text
 *  keeps every letter the user copied.
 *
 *  The fold is deliberately two rules and stays two. Taa marbuta against haa
 *  is the obvious next candidate and is left out on purpose: it buys a
 *  handful of spelling slips and pays for them in false matches on every
 *  feminine noun. */
export function normalizeArabic(s) {
  return s
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[ً-ٰٟ]/g, '') // tashkeel
    .replace(/ـ/g, '') // tatweel
    .replace(/[أإآ]/g, 'ا') // alef forms
    .replace(/ى/g, 'ي') // dotless ya
    .toLowerCase();
}

const DAY_MS = 86_400_000;

/** Whole calendar days from `thenMs` to `nowMs` in local time — at least one,
 *  since it is asked only of times a day or more apart (a short DST day can
 *  fit 24 hours inside one date). */
function calendarDaysBetween(thenMs, nowMs) {
  const midnight = (ms) => {
    const d = new Date(ms);
    d.setHours(0, 0, 0, 0);
    return d.getTime();
  };
  return Math.max(1, Math.round((midnight(nowMs) - midnight(thenMs)) / DAY_MS));
}

/**
 * Which day panel a capture belongs to: 'today', 'yesterday' or 'older'.
 * Calendar days in local time, as the panel's «اليوم» and «أمس» say — not
 * 24-hour windows. A time ahead of `nowMs` (a clock moved back) is today.
 */
export function dayBucket(createdAt, nowMs = Date.now()) {
  const midnight = new Date(nowMs);
  midnight.setHours(0, 0, 0, 0);
  if (createdAt >= midnight.getTime()) return 'today';
  const yesterday = new Date(midnight.getTime() - DAY_MS / 2);
  yesterday.setHours(0, 0, 0, 0);
  return createdAt >= yesterday.getTime() ? 'yesterday' : 'older';
}

/** The words that narrow a search to a day panel, as normalised. */
const DAY_WORDS = new Map([
  ['اليوم', 'today'],
  ['امس', 'yesterday'],
  ['اقدم', 'older'],
]);
const FROM_PREFIX = 'من:';

/**
 * Reads a search the way the panel's placeholder teaches it: «من:» and an
 * app's name narrow by source, «اليوم» «أمس» «أقدم» by day, and the rest is
 * one phrase matched as a substring — exactly what the whole query was
 * before. A query with none of these words is that phrase untouched.
 *
 * `text` is normalised for matching; `textRaw` is the phrase as typed, for
 * Rust's deep search, which normalises on its side.
 */
export function parseQuery(query) {
  const raw = String(query ?? '').trim();
  const words = raw.split(/\s+/u).filter(Boolean);
  const sources = [];
  const days = [];
  const rest = [];
  for (let at = 0; at < words.length; at++) {
    const word = normalizeArabic(words[at]);
    if (word.startsWith(FROM_PREFIX)) {
      const app = word.slice(FROM_PREFIX.length) || (at + 1 < words.length ? normalizeArabic(words[++at]) : '');
      if (app) sources.push(app);
    } else if (DAY_WORDS.has(word)) {
      days.push({ bucket: DAY_WORDS.get(word), word });
    } else {
      rest.push(words[at]);
    }
  }
  const special = sources.length > 0 || days.length > 0 || words.some((w) => normalizeArabic(w).startsWith(FROM_PREFIX));
  const textRaw = special ? rest.join(' ') : raw;
  return { sources, days, text: normalizeArabic(textRaw), textRaw };
}

/**
 * Instant filter over preview text and source app name.
 *
 * `alsoMatchIds` carries the rows Rust matched in the part of the text this
 * side never receives — the preview is cut at 1000 characters. It is a union,
 * not a replacement: the local pass stays synchronous so typing never waits
 * on IPC, and the deeper answer widens the result when it arrives. It widens
 * the phrase only: «من:» and the day still apply to what Rust found.
 *
 * A day word is also a word: an item from another day whose text says it is
 * still found, so naming a day never hides what the plain search found.
 */
export function filterItems(items, query, alsoMatchIds = null, nowMs = Date.now()) {
  const q = parseQuery(query);
  if (!q.text && q.sources.length === 0 && q.days.length === 0) return items;
  return items.filter((item) => {
    const source = normalizeArabic(item.sourceApp || '');
    if (q.sources.length > 0 && !q.sources.some((app) => source.includes(app))) return false;
    const text = normalizeArabic(item.text);
    const label = item.isPinned ? normalizeArabic(item.label || '') : '';
    if (
      q.days.length > 0 &&
      !q.days.some(
        ({ bucket, word }) =>
          dayBucket(item.createdAt, nowMs) === bucket || text.includes(word) || label.includes(word)
      )
    ) {
      return false;
    }
    if (!q.text) return true;
    return (
      Boolean(alsoMatchIds?.has(item.id)) ||
      text.includes(q.text) ||
      label.includes(q.text) ||
      source.includes(q.text)
    );
  });
}

/** One character through `normalizeArabic`, remembered: a text repeats a few
 *  dozen characters, so the five replacements run once for each. Bounded, as
 *  pasted text can bring any character. */
const FOLDED = new Map();
function foldChar(ch) {
  let piece = FOLDED.get(ch);
  if (piece === undefined) {
    piece = normalizeArabic(ch);
    if (FOLDED.size > 4096) FOLDED.clear();
    FOLDED.set(ch, piece);
  }
  return piece;
}

/**
 * Where a normalised phrase occurs in `text` as it was copied: `[start, end)`
 * pairs of indices into `text`, for marking the match in yellow.
 *
 * The search folds harakat, tatweel, alef forms and digits; the row shows the
 * text untouched. So the comparison runs on a folded copy that remembers,
 * for each of its characters, the character it came from — and the marks that
 * folding dropped after the last matched letter belong to that letter.
 */
export function highlightRanges(text, phrase) {
  const needle = String(phrase ?? '');
  const source = String(text ?? '');
  // Every drawn row is asked on every keystroke: most have no match, and the
  // whole-text fold the filter itself uses says so at once.
  if (!needle || !normalizeArabic(source).includes(needle)) return [];
  let folded = '';
  const from = [];
  for (let at = 0; at < source.length; at++) {
    const piece = foldChar(source[at]);
    folded += piece;
    for (let k = 0; k < piece.length; k++) from.push(at);
  }
  const ranges = [];
  for (let hit = folded.indexOf(needle); hit !== -1; hit = folded.indexOf(needle, hit + needle.length)) {
    const start = from[hit];
    let end = from[hit + needle.length - 1] + 1;
    while (end < source.length && foldChar(source[end]) === '') end++;
    ranges.push([start, end]);
  }
  return ranges;
}

/**
 * The panel's compact relative time, in the interface language, matching the
 * identity samples: "الآن", "قبل 3 د", "قبل ساعة", "قبل ساعتين", "قبل 3 س",
 * "أمس", "قبل يومين"… (core.time.* in core.json).
 *
 * Under a day the hours say it; from a day on, the days are calendar days,
 * as the panel's «اليوم» «أمس» «أقدم» panels count them (phase 7): «أمس» is
 * the day before today, never two days back that happen to be under 48 hours.
 */
export function timeAgo(thenMs, nowMs = Date.now()) {
  const diff = Math.max(0, nowMs - thenMs);
  const minutes = Math.floor(diff / 60000);
  if (!(minutes >= 1)) return t('core.time.now');
  if (minutes < 60) return plural('core.time.minutesAgo', minutes);
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return plural('core.time.hoursAgo', hours);
  const days = calendarDaysBetween(thenMs, nowMs);
  if (days < 7) return plural('core.time.daysAgo', days);
  const weeks = Math.floor(days / 7);
  if (days < 30) return plural('core.time.weeksAgo', weeks);
  const at = new Date(thenMs);
  if (Number.isNaN(at.getTime())) return t('core.time.now');
  return formatDate(at, { day: 'numeric', month: 'numeric', year: 'numeric' });
}

/** Meta line: "المصدر • الوقت" (e.g. "ChatGPT • قبل ساعة"). */
export function metaLine(item, nowMs = Date.now()) {
  const time = timeAgo(item.createdAt, nowMs);
  return item.sourceApp ? `${item.sourceApp} • ${time}` : time;
}

const MOD_SYMBOLS = [
  [/^(cmd|command|super|meta)$/, '⌘'],
  [/^(ctrl|control)$/, '⌃'],
  [/^(alt|option)$/, '⌥'],
  [/^shift$/, '⇧'],
];
const MOD_ORDER = { '⌃': 0, '⌥': 1, '⇧': 2, '⌘': 3 };
/** Named keys as macOS menus write them (RA-009): «⌘Space», not «⌘space». */
const KEY_NAMES = Object.freeze({ space: 'Space', tab: 'Tab', escape: 'Esc', return: 'Return' });

/** "shift+super+v" → "⇧⌘V" (modifier order follows macOS convention). */
export function hotkeyDisplay(accel) {
  const parts = String(accel).split('+').map((p) => p.trim()).filter(Boolean);
  const mods = [];
  let key = '';
  for (const part of parts) {
    const symbol = MOD_SYMBOLS.find(([re]) => re.test(part.toLowerCase()))?.[1];
    if (symbol) mods.push(symbol);
    else key = part.length === 1 || /^f\d+$/iu.test(part) ? part.toUpperCase() : (KEY_NAMES[part.toLowerCase()] ?? part);
  }
  mods.sort((a, b) => MOD_ORDER[a] - MOD_ORDER[b]);
  return mods.join('') + key;
}

/**
 * Builds an accelerator string from a KeyboardEvent, or null when the combo
 * is not a valid global shortcut (needs ≥1 modifier + a real key).
 */
export function hotkeyFromEvent(e) {
  const mods = [];
  if (e.ctrlKey) mods.push('ctrl');
  if (e.altKey) mods.push('alt');
  if (e.shiftKey) mods.push('shift');
  if (e.metaKey) mods.push('super');
  if (mods.length === 0) return null;

  const code = e.code || '';
  let key = null;
  if (/^Key[A-Z]$/.test(code)) key = code.slice(3).toLowerCase();
  else if (/^Digit[0-9]$/.test(code)) key = code.slice(5);
  else if (/^F([1-9]|1[0-9]|2[0-4])$/.test(code)) key = code;
  else if (code === 'Space') key = 'space';
  if (!key) return null;

  return [...mods, key].join('+');
}

/**
 * Why an accelerator cannot be one of رفّ's global shortcuts — the panel's or
 * a rack's — or null when it can.
 *
 * A global shortcut is taken from every app while رفّ runs. With no modifier
 * but ⇧ it would take a capital letter from all typing; ⌘ with C, V, X, A, Z,
 * Q or W, the edit and window commands every app relies on; ⌘Tab and
 * ⌘Space, which switch apps and open Spotlight (ت١١٧: the panel's shortcut
 * as well as the racks'). The backend refuses the same ones, as
 * `raff/hotkey-shared` (`hotkey_refusal` in commands.rs, from
 * `hotkeys::reserved`).
 */
const SHARED_HOTKEYS = new Set(
  ['c', 'v', 'x', 'a', 'z', 'q', 'w', 'tab', 'space'].map((key) => `super+${key}`)
);

export function hotkeyRefusal(accel) {
  const mods = String(accel).split('+').slice(0, -1);
  if (!mods.some((mod) => mod !== 'shift')) return 'needs-modifier';
  if (SHARED_HOTKEYS.has(accel)) return 'shared';
  return null;
}

/** The most racks there can be, one per digit (`MAX_RACKS` in storage.rs). */
export const MAX_RACKS = 9;

/** Rack `n`'s shortcuts when none are stored: ⌃⌥N pastes, ⌃⌥⇧N copies
 *  (`RackShortcuts::default_for`, ت١١٢). */
export function defaultRackShortcuts(n) {
  return { copy: `ctrl+alt+shift+${n}`, paste: `ctrl+alt+${n}` };
}

/** All nine racks' shortcuts, rack N at N − 1, the defaults standing in for
 *  any not stored (`RackSettings::shortcuts_for`). */
export function rackShortcutList(stored) {
  const list = Array.isArray(stored) ? stored : [];
  return Array.from({ length: MAX_RACKS }, (_, i) => {
    const keys = list[i];
    return typeof keys?.copy === 'string' && typeof keys?.paste === 'string'
      ? { copy: keys.copy, paste: keys.paste }
      : defaultRackShortcuts(i + 1);
  });
}

const sameKeys = (a, b) => a.copy === b.copy && a.paste === b.paste;

/**
 * What an imported backup changes in Settings (IMP-05): preferences only.
 *
 * Capture, the history's limit and retention, and the concealed-item rule
 * are this Mac's: a file from another Mac neither deletes rows here (a
 * smaller limit or shorter retention prunes at once) nor lets more in (a
 * file with concealed items allowed). Excluded apps only ever grow. The
 * hotkey comes apart, saved on its own after the rest: one this Mac refuses
 * must not take the other preferences down with it.
 *
 * «الرفوف» (ت١١٨): whether they are on, how many, and «أعد حافظة النظام»
 * are preferences, in `patch.racks`; «بلا استعادة» only grows, as the
 * excluded apps do. Their shortcuts come apart like the panel's, as
 * `rackShortcuts`: the file's list, or null when it matches this Mac's. They
 * are saved after everything else, a rack at a time, so one refused leaves
 * the others standing.
 *
 * `racksInFile` false (RA-003): the file has no racks — 7.0.3 wrote none —
 * and what Rust hands back for them is its defaults, not the file's
 * preferences, so none of them is applied.
 */
export function settingsFromBackup(current, file, { racksInFile = true } = {}) {
  const patch = {};
  for (const key of ['launchAtLogin', 'learningEnabled', 'appearance', 'followSystem']) {
    if (key in file && file[key] !== current[key]) patch[key] = file[key];
  }
  const grown = (have, theirs) => {
    const added = (theirs ?? []).filter((id, i, all) => !have.includes(id) && all.indexOf(id) === i);
    return added.length > 0 ? [...have, ...added] : null;
  };
  const excludedApps = grown(current.excludedApps ?? [], file.excludedApps);
  if (excludedApps) patch.excludedApps = excludedApps;
  const hotkey = file.hotkey && file.hotkey !== current.hotkey ? file.hotkey : null;

  const theirs = racksInFile && file.racks && typeof file.racks === 'object' ? file.racks : null;
  if (!theirs) return { patch, hotkey, rackShortcuts: null };
  const ours = current.racks ?? {};
  const racks = {};
  if (typeof theirs.enabled === 'boolean' && theirs.enabled !== ours.enabled) racks.enabled = theirs.enabled;
  if (Number.isInteger(theirs.count) && theirs.count >= 1 && theirs.count <= MAX_RACKS && theirs.count !== ours.count) {
    racks.count = theirs.count;
  }
  if (typeof theirs.restoreClipboard === 'boolean' && theirs.restoreClipboard !== ours.restoreClipboard) {
    racks.restoreClipboard = theirs.restoreClipboard;
  }
  if (typeof theirs.announceNameOnly === 'boolean' && theirs.announceNameOnly !== ours.announceNameOnly) {
    racks.announceNameOnly = theirs.announceNameOnly;
  }
  const noRestoreApps = grown(ours.noRestoreApps ?? [], theirs.noRestoreApps);
  if (noRestoreApps) racks.noRestoreApps = noRestoreApps;
  if (Object.keys(racks).length > 0) patch.racks = racks;

  // Only what the file says: a list cut short leaves the racks past it as
  // they are here.
  const listed = Array.isArray(theirs.shortcuts)
    ? theirs.shortcuts
        .slice(0, MAX_RACKS)
        .filter((keys) => typeof keys?.copy === 'string' && typeof keys?.paste === 'string')
        .map(({ copy, paste }) => ({ copy, paste }))
    : [];
  const here = rackShortcutList(ours.shortcuts);
  const differs = listed.some((keys, i) => !sameKeys(keys, here[i]));
  return { patch, hotkey, rackShortcuts: differs ? listed : null };
}

/**
 * What an imported file's racks empty here, for the import's own line
 * (ت١١٦، ت١٤٣(٤)): racks turned off empty every one, fewer racks empty those
 * past the new count — the locked ones too. '' when none is emptied.
 * `before` is the racks as they were; `patchRacks` what the import saved.
 */
export function racksEmptiedLine(before, patchRacks) {
  if (!patchRacks || before?.enabled === false) return '';
  if (patchRacks.enabled === false) return t('core.racks.offInFile');
  const count = patchRacks.count;
  if (!Number.isInteger(count) || !(count < before.count)) return '';
  const [first, last] = [count + 1, before.count];
  let what = t('core.racks.emptied.range', { first, last });
  if (first === last) what = t('core.racks.emptied.one', { first });
  else if (last === first + 1) what = t('core.racks.emptied.pair', { first, last });
  return t('core.racks.emptied.line', { count, what });
}

/**
 * The racks an import's rack settings would empty here, by number (fix 1):
 * racks turned off empty every one, fewer racks those past the new count —
 * the locked ones too. Empty when none would be, or when the racks here are
 * off already.
 */
export function racksEmptied(before, patchRacks) {
  if (!patchRacks || before?.enabled === false) return [];
  const count = Number.isInteger(before?.count) ? before.count : 3;
  if (patchRacks.enabled === false) return Array.from({ length: count }, (_, i) => i + 1);
  const next = patchRacks.count;
  if (!Number.isInteger(next) || !(next < count)) return [];
  return Array.from({ length: count - next }, (_, i) => next + 1 + i);
}

/**
 * What a backup would change here, sorted into the three things the user
 * chooses between before anything is written (fix 1):
 *
 *   - `pinned`: the file's pinned items, and how many this shelf lacks;
 *   - `preferences`: what `settingsFromBackup` would save outside the racks
 *     (the panel's hotkey with them), and which fields;
 *   - `racks`: the racks' settings and shortcuts, which racks they would
 *     empty, and whether the file has racks at all (`inFile`, false for a
 *     file from before them).
 *
 * `file` is what `inspect_backup` read. Nothing here is saved.
 */
export function backupImpact(current, file) {
  const racksInFile = file?.racksInFile !== false;
  const { patch, hotkey, rackShortcuts } = settingsFromBackup(current, file?.settings ?? {}, { racksInFile });
  const { racks: racksPatch, ...preferences } = patch;
  const before = current?.racks ?? {};
  const emptied = racksEmptied(
    { enabled: before.enabled ?? true, count: before.count ?? 3 },
    racksPatch
  );
  const total = Number.isInteger(file?.pinned) ? file.pinned : 0;
  const added = Number.isInteger(file?.newPinned) ? file.newPinned : total;
  return {
    pinned: { total, added, any: added > 0 },
    preferences: {
      patch: preferences,
      hotkey,
      fields: [...Object.keys(preferences), ...(hotkey ? ['hotkey'] : [])],
      any: Object.keys(preferences).length > 0 || Boolean(hotkey),
    },
    racks: {
      inFile: racksInFile,
      patch: racksPatch ?? null,
      shortcuts: rackShortcuts,
      fields: [...Object.keys(racksPatch ?? {}), ...(rackShortcuts ? ['shortcuts'] : [])],
      any: Boolean(racksPatch) || Boolean(rackShortcuts),
      countFrom: before.count ?? 3,
      countTo: racksPatch?.count ?? before.count ?? 3,
      turnsOff: racksPatch?.enabled === false,
      emptied,
    },
  };
}
