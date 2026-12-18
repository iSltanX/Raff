// Cleaning text copied from a book or a PDF (feature 08), as steps that each
// run on their own: joining the lines the reader chose, dropping the page
// numbers they approved, Arabic punctuation, the spaces around punctuation,
// and the spaces themselves. None of them touches a letter: hamza, spelling
// and tashkeel come out as they went in.
//
// `analyzeBook(text)` reads the text into lines and says where a join is
// suggested and which lines look like page numbers; `cleanBook(text, choice)`
// applies what the reader kept. The single steps a custom transform chains
// (`joinLines`, `removePageNumbers`, `collapseSpaces`, `punctSpaces`,
// `arabizePunct`) take the suggestions as they stand.
//
// The text is the item's whole text, never the preview's cut, and every
// step works line by line, so a Latin line, a link or a number in an Arabic
// paragraph keeps its own punctuation.

// Arabic letters (the same ranges logic.js reads as Arabic), and the marks
// that sit on them.
const ARABIC_LETTER = /[\u0620-\u063f\u0641-\u064a\u066e-\u066f\u0671-\u06d3\u06d5\u06ee-\u06ef\u06fa-\u06fc\u06ff\u0750-\u077f\u08a0-\u08c9\ufb50-\ufd3d\ufd50-\ufdc7\ufdf0-\ufdfb\ufe80-\ufefc]/u;
const ARABIC_MARK = /[\u0610-\u061a\u0640\u064b-\u065f\u0670\u06d6-\u06ed]/u;
const BIDI_MARK = /[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/u;
// Every space but a line break: the runs `collapseSpaces` folds.
const HSPACE = '[\\t \\u00a0\\u1680\\u2000-\\u200a\\u202f\\u205f\\u3000]';
const HSPACE_RE = new RegExp(HSPACE, 'u');
const HSPACE_RUN = new RegExp(`${HSPACE}+`, 'gu');
const DIGIT = /[0-9\u0660-\u0669\u06f0-\u06f9]/u;

const COMMA = '\u060c';
const SEMICOLON = '\u061b';
const QUESTION = '\u061f';

/** A line as read: its text without a trailing `\r`, and that `\r`. */
function splitLines(text) {
  return String(text ?? '')
    .split('\n')
    .map((raw) => (raw.endsWith('\r') ? { body: raw.slice(0, -1), cr: '\r' } : { body: raw, cr: '' }));
}

const isBlank = (line) => [...line].every((c) => HSPACE_RE.test(c) || BIDI_MARK.test(c));

// A page number on a line of its own: «12», «- 12 -», «(12)», «[12]», and
// the Arabic and Latin words for page before it. At most four digits.
const PAGE_LINE = new RegExp(
  `^${HSPACE}*[-\\u2013\\u2014(\\[]?${HSPACE}*` +
    `(?:(?:\\u0635\\u0641\\u062d\\u0629|\\u0635\\.?|p\\.|page|p)${HSPACE}*)?` +
    `([0-9\\u0660-\\u0669\\u06f0-\\u06f9]{1,4})` +
    `${HSPACE}*[-\\u2013\\u2014)\\]]?${HSPACE}*$`,
  'iu'
);

// A verse: two hemistichs apart, by a tab or a star, or by one wide gap of
// three spaces or more where every other space is single and the halves are
// of a size. A paragraph with a few stray double spaces is not one.
const VERSE_MARK = new RegExp(`\\S(?:\\t|${HSPACE}+(?:\\*{1,3}|\\u066d)${HSPACE}+)\\S`, 'u');

function isVerse(body) {
  const trimmed = body.trim();
  if (VERSE_MARK.test(trimmed)) return true;
  const runs = [...trimmed.matchAll(/[ \u00a0]+/gu)];
  const wide = runs.filter((run) => run[0].length >= 3);
  if (wide.length !== 1 || runs.some((run) => run[0].length === 2)) return false;
  const left = trimmed.slice(0, wide[0].index).length;
  const right = trimmed.length - wide[0].index - wide[0][0].length;
  return Math.min(left, right) * 2.5 >= Math.max(left, right);
}

// A list item: a bullet or a dash, a number or a letter and its mark.
const LIST_ITEM = new RegExp(
  `^${HSPACE}*(?:[-\\u2013\\u2014\\u2022\\u25aa\\u25e6\\u00b7*]${HSPACE}+` +
    `|[0-9\\u0660-\\u0669\\u06f0-\\u06f9]{1,3}[.)\\-\\u2013:]${HSPACE}*\\S` +
    `|[(\\[][0-9\\u0660-\\u0669\\u06f0-\\u06f9]{1,3}[)\\]]` +
    `|[A-Za-z\\u0621-\\u064a][.)\\-\\u2013]${HSPACE}+)`,
  'u'
);

// What ends a sentence, before any closing quote, bracket or mark.
const ENDS_SENTENCE = new RegExp(`[.!?:\\u061f\\u06d4\\u2026]["'\\u00bb\\u201d)\\]\\u200e\\u200f${HSPACE.slice(1, -1)}]*$`, 'u');

/** What a line is: `blank`, `page`, `verse`, `list` or `text`. */
export function lineKind(body) {
  if (isBlank(body)) return 'blank';
  if (PAGE_LINE.test(body)) return 'page';
  if (isVerse(body)) return 'verse';
  if (LIST_ITEM.test(body)) return 'list';
  return 'text';
}

/**
 * The text as lines, and what can be done to it:
 *   lines  [{ body, cr, kind }]
 *   joins  [{ at, suggested }]  the break after line `at`, between two lines
 *          that are not blank: suggested between two lines of prose where
 *          the first does not end a sentence. A verse, a list item, a page
 *          number or a lone year is never joined unless the reader asks.
 *   pages  [{ line, number, year, suggested }]  lines that look like a page
 *          number; `year` for four digits, which may be a year instead.
 */
export function analyzeBook(text) {
  const lines = splitLines(text).map((line) => ({ ...line, kind: lineKind(line.body) }));
  const joins = [];
  for (let at = 0; at < lines.length - 1; at += 1) {
    const a = lines[at];
    const b = lines[at + 1];
    if (a.kind === 'blank' || b.kind === 'blank') continue;
    const suggested = a.kind === 'text' && b.kind === 'text' && !ENDS_SENTENCE.test(a.body);
    joins.push({ at, suggested });
  }
  const pages = [];
  lines.forEach((line, index) => {
    if (line.kind !== 'page') return;
    const number = line.body.match(PAGE_LINE)[1];
    pages.push({ line: index, number, year: number.length === 4, suggested: true });
  });
  return { lines, joins, pages };
}

/** The suggested joins and pages, as the sets `cleanBook` takes. */
export function suggestions(analysis) {
  return {
    joins: new Set(analysis.joins.filter((j) => j.suggested).map((j) => j.at)),
    pages: new Set(analysis.pages.filter((p) => p.suggested).map((p) => p.line)),
  };
}

/** Lines `at` and the next, joined by one space; the ends' spaces go. */
function joinBodies(left, right) {
  const a = left.replace(new RegExp(`${HSPACE}+$`, 'u'), '');
  const b = right.replace(new RegExp(`^${HSPACE}+`, 'u'), '');
  return a && b ? `${a} ${b}` : a + b;
}

/**
 * Joins and page numbers as `joins` (break indices) and `pages` (line
 * indices) say; the others stay. A page line that stood between two blank
 * lines takes one of them with it, so a paragraph boundary stays one.
 */
function applyLines(text, { joins = new Set(), pages = new Set() } = {}) {
  const { lines } = analyzeBook(text);
  const dropped = new Set();
  for (const index of pages) {
    if (lines[index]?.kind !== 'page') continue;
    dropped.add(index);
    if (lines[index - 1]?.kind === 'blank' && lines[index + 1]?.kind === 'blank') dropped.add(index + 1);
  }
  const out = [];
  let previous = -1;
  lines.forEach((line, index) => {
    if (dropped.has(index)) return;
    const joined = previous === index - 1 && previous >= 0 && joins.has(previous) && !dropped.has(previous);
    if (joined) {
      const last = out[out.length - 1];
      last.body = joinBodies(last.body, line.body);
      last.cr = line.cr;
    } else {
      out.push({ body: line.body, cr: line.cr });
    }
    previous = index;
  });
  return out.map((line) => line.body + line.cr).join('\n');
}

/** «Join the suggested lines»: the paragraphs' lines, nothing else. */
export function joinLines(text) {
  return applyLines(text, { joins: suggestions(analyzeBook(text)).joins });
}

/** «Remove page numbers»: every line that looks like one. */
export function removePageNumbers(text) {
  return applyLines(text, { pages: suggestions(analyzeBook(text)).pages });
}

/** Applies `fn` to each line's body, keeping its `\r`. */
function eachLine(text, fn) {
  return splitLines(text)
    .map(({ body, cr }) => fn(body) + cr)
    .join('\n');
}

/**
 * «Clean spaces, keep paragraphs»: a run of spaces is one space, a line has
 * none at its ends, a blank line is empty and two or more of them are one.
 * A verse keeps the gap between its hemistichs.
 */
export function collapseSpaces(text) {
  const lines = splitLines(text).map(({ body, cr }) => {
    if (isBlank(body)) return { body: '', cr, blank: true };
    const trimmed = body.replace(new RegExp(`^${HSPACE}+|${HSPACE}+$`, 'gu'), '');
    return { body: isVerse(trimmed) ? trimmed : trimmed.replace(HSPACE_RUN, ' '), cr, blank: false };
  });
  const out = [];
  for (const line of lines) {
    if (line.blank && out.length && out[out.length - 1].blank) continue;
    out.push(line);
  }
  return out.map((line) => line.body + line.cr).join('\n');
}

const isArabicContext = (c) => Boolean(c) && (ARABIC_LETTER.test(c) || ARABIC_MARK.test(c));

/** A token that is a link or an address: its punctuation is its own. */
const isAddress = (token) => /:\/\/|^www\.|@/iu.test(token);

/** The last character before `at` that is not a space or a bidi mark. */
function before(chars, at) {
  for (let k = at - 1; k >= 0; k -= 1) {
    if (!HSPACE_RE.test(chars[k]) && !BIDI_MARK.test(chars[k])) return chars[k];
  }
  return '';
}

/** Which characters of `chars` belong to a link or an address. */
function addressMask(chars) {
  const mask = new Array(chars.length).fill(false);
  let start = 0;
  for (let i = 0; i <= chars.length; i += 1) {
    if (i === chars.length || /\s/u.test(chars[i])) {
      if (i > start && isAddress(chars.slice(start, i).join(''))) mask.fill(true, start, i);
      start = i + 1;
    }
  }
  return mask;
}

/**
 * «Arabic punctuation»: a comma, a semicolon or a question mark after an
 * Arabic word becomes the Arabic one. Not in a number («1,000»), a link or
 * a Latin sentence.
 */
export function arabizePunct(text) {
  return eachLine(text, (body) => {
    const chars = [...body];
    const address = addressMask(chars);
    return chars
      .map((c, i) => {
        const swap = { ',': COMMA, ';': SEMICOLON, '?': QUESTION }[c];
        if (!swap || address[i]) return c;
        if (!isArabicContext(before(chars, i))) return c;
        if (DIGIT.test(chars[i + 1] ?? '')) return c;
        return swap;
      })
      .join('');
  });
}

// Punctuation a space never comes before; what opens, a space never follows.
const CLOSES = new Set([COMMA, SEMICOLON, QUESTION, '!', ',', '.', ';', ':', '?', ')', ']', '}', '\u00bb', '\u2026']);
const OPENS = new Set(['(', '[', '{', '\u00ab']);
const ARABIC_PUNCT = new Set([COMMA, SEMICOLON, QUESTION]);

/**
 * «Spaces around punctuation»: none before a comma, a period or a closing
 * bracket, none after an opening one, and one after Arabic punctuation (and
 * after a Latin mark between two Arabic words). Links, numbers and Latin
 * text keep theirs.
 */
export function punctSpaces(text) {
  return eachLine(text, (body) => {
    const chars = [...body];
    const address = addressMask(chars);
    const out = [];
    for (let i = 0; i < chars.length; i += 1) {
      const c = chars[i];
      if (HSPACE_RE.test(c) && !address[i]) {
        // The run of spaces, and what comes after it.
        let j = i;
        while (j < chars.length && HSPACE_RE.test(chars[j])) j += 1;
        const next = chars[j];
        const prev = out[out.length - 1];
        const startsLine = out.length === 0;
        const closes = next !== undefined && CLOSES.has(next) && !address[j] && !(next === '.' && DIGIT.test(chars[j + 1] ?? '')) && !(next === '.' && chars[j + 1] === '.');
        const afterOpen = prev !== undefined && OPENS.has(prev);
        if (!startsLine && (closes || afterOpen)) {
          i = j - 1;
          continue;
        }
        out.push(...chars.slice(i, j));
        i = j - 1;
        continue;
      }
      out.push(c);
      const next = chars[i + 1];
      if (next === undefined || address[i] || HSPACE_RE.test(next) || CLOSES.has(next)) continue;
      const arabicBefore = isArabicContext(before(chars, i));
      // A period is left alone: an abbreviation has one between letters.
      const wantsSpace =
        (ARABIC_PUNCT.has(c) && (/[\p{L}\p{N}]/u.test(next) || OPENS.has(next))) ||
        (['!', ':', ',', ';', '?'].includes(c) && arabicBefore && isArabicContext(next));
      if (wantsSpace) out.push(' ');
    }
    return out.join('');
  });
}

/** The reader's processings in the book cleanup, in the order they run. */
export const BOOK_STEPS = Object.freeze(['pages', 'join', 'arabize', 'punct', 'collapse']);

/**
 * The book cleanup as the reader left it:
 *   steps  which processings run ({ pages, join, arabize, punct, collapse })
 *   joins  the breaks they accepted (indices of `analyzeBook(text).joins[].at`)
 *   pages  the page-number lines they approved
 * Missing `joins` or `pages` are the suggestions.
 */
export function cleanBook(text, { steps = {}, joins = null, pages = null } = {}) {
  const analysis = analyzeBook(text);
  const suggested = suggestions(analysis);
  let out = applyLines(text, {
    joins: steps.join ? (joins ?? suggested.joins) : new Set(),
    pages: steps.pages ? (pages ?? suggested.pages) : new Set(),
  });
  if (steps.arabize) out = arabizePunct(out);
  if (steps.punct) out = punctSpaces(out);
  if (steps.collapse) out = collapseSpaces(out);
  return out;
}
