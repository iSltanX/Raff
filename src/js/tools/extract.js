// «استخرج» (feature 10): the values inside a text, each with the words around
// it, in the order they appear. Pure: no DOM, no i18n. Digits are kept as
// written («00412» keeps its zeros, Arabic-Indic digits stay Arabic-Indic).

export const KINDS = Object.freeze(['link', 'email', 'phone', 'number', 'date', 'color']);

const CONTEXT = 24;

// Month names, Arabic ones by code point so no Arabic is written in the code.
const MONTHS = [
  '\u064a\u0646\u0627\u064a\u0631', '\u0641\u0628\u0631\u0627\u064a\u0631', '\u0645\u0627\u0631\u0633',
  '\u0623\u0628\u0631\u064a\u0644', '\u0625\u0628\u0631\u064a\u0644', '\u0645\u0627\u064a\u0648',
  '\u064a\u0648\u0646\u064a\u0648', '\u064a\u0648\u0644\u064a\u0648', '\u0623\u063a\u0633\u0637\u0633',
  '\u0633\u0628\u062a\u0645\u0628\u0631', '\u0623\u0643\u062a\u0648\u0628\u0631',
  '\u0646\u0648\u0641\u0645\u0628\u0631', '\u062f\u064a\u0633\u0645\u0628\u0631',
  'Jan(?:uary)?', 'Feb(?:ruary)?', 'Mar(?:ch)?', 'Apr(?:il)?', 'May', 'June?', 'July?',
  'Aug(?:ust)?', 'Sep(?:t(?:ember)?)?', 'Oct(?:ober)?', 'Nov(?:ember)?', 'Dec(?:ember)?',
].join('|');

const D = '\\p{Nd}';
const START = `(?<![A-Za-z_${D}])`;
const END = `(?![A-Za-z_${D}])`;

const DATE = new RegExp(
  [
    `${START}${D}{4}[-/.]${D}{1,2}[-/.]${D}{1,2}${END}`,
    `${START}${D}{1,2}[-/.]${D}{1,2}[-/.]${D}{2,4}${END}`,
    `${START}${D}{1,2}\\s+(?:${MONTHS})\\s+${D}{4}${END}`,
    `(?<![A-Za-z])(?:${MONTHS})\\.?\\s+${D}{1,2},?\\s+${D}{4}${END}`,
  ].join('|'),
  'giu'
);

// In order of claim: a span taken by an earlier kind is not offered again.
const PATTERNS = [
  ['link', /(?:https?:\/\/|(?<![\p{L}\p{Nd}.@/])www\.)[^\s<>"'`\u060c\u061b]+/giu],
  ['email', /[A-Za-z0-9._%+-]+@[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/gu],
  [
    'color',
    /#(?:[0-9a-f]{8}|[0-9a-f]{6}|(?=[0-9]*[a-f])[0-9a-f]{3,4})(?![\p{L}\p{Nd}_])|(?<![A-Za-z])(?:rgba?|hsla?|oklch)\([^()\n]{3,60}\)/giu,
  ],
  ['date', DATE],
  // Checked further below: an international or a local number, not any run.
  [
    'phone',
    // An unbroken number first, so what follows it is not taken in with it.
    new RegExp(`(?<![A-Za-z_${D}.,])(?:\\+?${D}{8,15}${END}|(?:\\+[ ]?)?\\(?${D}(?:[ \\-()]?${D}){6,16}${END})`, 'gu'),
  ],
  [
    'number',
    new RegExp(`${START}(?:[-\u2212+](?=${D}))?${D}+(?:[.,\u066b\u066c]${D}+)*(?:[%\u066a])?(?!${D})`, 'gu'),
  ],
];

/** Trailing punctuation is the sentence's, not the link's. */
function trimLink(link) {
  let out = link;
  for (;;) {
    const last = out.at(-1);
    const unbalanced = (open, close) => last === close && out.split(open).length < out.split(close).length;
    if (/[.,;:!?\u061f\u06d4*_]/u.test(last) || unbalanced('(', ')') || unbalanced('[', ']') || unbalanced('{', '}')) {
      out = out.slice(0, -1);
    } else return out;
  }
}

/** Whether a run of digits reads as a phone number. */
function isPhone(value) {
  const digits = value.match(/\p{Nd}/gu)?.length ?? 0;
  if (value.startsWith('+')) return digits >= 8 && digits <= 15;
  // A local or 00-prefixed number starts with a zero and is long.
  return /^\(?[0\u0660\u06f0]/u.test(value) && digits >= 9 && digits <= 15;
}

function contextOf(text, start, end) {
  const lineStart = text.lastIndexOf('\n', start - 1) + 1;
  const nextBreak = text.indexOf('\n', end);
  const lineEnd = nextBreak < 0 ? text.length : nextBreak;
  const from = Math.max(lineStart, start - CONTEXT);
  const to = Math.min(lineEnd, end + CONTEXT);
  return {
    before: (from > lineStart ? '\u2026' : '') + text.slice(from, start).trimStart(),
    after: text.slice(end, to).trimEnd() + (to < lineEnd ? '\u2026' : ''),
  };
}

/** `[{ kind, value, start, before, after }]`, by position. */
export function extractValues(text) {
  const taken = [];
  const free = (start, end) => taken.every((t) => end <= t.start || start >= t.end);
  for (const [kind, pattern] of PATTERNS) {
    for (const match of text.matchAll(pattern)) {
      let value = match[0];
      if (kind === 'link') value = trimLink(value);
      if (kind === 'phone' && !isPhone(value)) continue;
      const start = match.index;
      const end = start + value.length;
      if (!value || !free(start, end)) continue;
      taken.push({ kind, value, start, end });
    }
  }
  return taken
    .sort((a, b) => a.start - b.start)
    .map(({ kind, value, start, end }) => ({ kind, value, start, ...contextOf(text, start, end) }));
}

/** The first of each value of a kind, in place. */
export function uniqueValues(values) {
  const seen = new Set();
  return values.filter(({ kind, value }) => {
    const key = `${kind}\n${value}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** The chosen values as a list, one a line. */
export const joinValues = (values) => values.map((entry) => entry.value).join('\n');
