// The panel's «transforms» area (phase 3.5): three actions in the registry,
// and the saved transforms' shortcuts.
//
//   transforms:run      «Transform with...»: the saved transforms, one to paste
//   transforms:book     «Clean text from a book»: the cleanup, its suggestions
//                       the reader's to keep or refuse, before pasting
//   transforms:compare  «Compare with the original»: any transform's result
//                       against the item, its steps to turn off
//
// Every one reads the item's whole text (`get_item_text`), never the rows'
// cut, works on it here and pastes the result with `paste_text`: the item
// is never changed, and nothing new enters history, so the tashkeel stays in
// history while the paste has none. A saved transform with a shortcut runs
// on the selected row by Ctrl+Alt and its digit.

import { t } from '../i18n.js';
import { api, on } from '../store.js';
import { S } from '../panel/state.js';
import { openOverlay, overlaysHidden } from '../panel/overlay.js';
import { STEPS, runSteps, stepOf } from './engine.js';
import { openReview } from './review.js';
import { BOOK_STEPS, analyzeBook, cleanBook } from './text.js';

const STYLE_HREF = 'css/transforms.css';

/** The saved transforms, as last read. */
let saved = [];

/** The area's state, for tests. */
export const areaState = {
  get saved() {
    return saved;
  },
};

export async function reloadSaved() {
  try {
    const list = await api.listTransforms();
    saved = Array.isArray(list) ? list : [];
  } catch {
    saved = [];
  }
  return saved;
}

const one = (ctx) => ctx?.item ?? null;
const hasText = (ctx) => Boolean(one(ctx)) && one(ctx).type !== 'image';

/** The stylesheet, once per document. */
export function ensureStyles(doc) {
  if (!doc?.head || doc.querySelector(`link[href="${STYLE_HREF}"]`)) return;
  const link = doc.createElement('link');
  link.rel = 'stylesheet';
  link.href = STYLE_HREF;
  doc.head.append(link);
}

async function feedback() {
  return import('../panel/feedback.js');
}

/** The item's whole text, or null (and a word why) when there is none. */
async function wholeText(id, deps) {
  try {
    return String(await deps.api.getItemText(id));
  } catch (err) {
    const key = String(err) === 'raff/text-too-long' ? 'transforms.error.tooLong' : 'transforms.error.read';
    await deps.toast(t(key), 'error');
    return null;
  }
}

/** Pastes `text` as the item would be pasted; one paste at a time. */
async function pasteResult(text, deps) {
  if (S.pasting) return false;
  S.pasting = true;
  try {
    const pasted = await deps.api.pasteText(text);
    if (pasted !== true) await deps.toast(t('panel.paste.copied', { keys: '\u2066\u2318V\u2069' }));
    return true;
  } catch (err) {
    const { errorMessage } = await feedback();
    await deps.toast(errorMessage(err), 'error');
    return false;
  } finally {
    S.pasting = false;
  }
}

const defaultDeps = {
  api,
  doc: () => globalThis.document,
  parent: () => globalThis.document?.getElementById('panel'),
  fallbackFocus: () => globalThis.document?.getElementById('search'),
  async toast(message, kind = 'success') {
    const { showToast } = await feedback();
    showToast(message, undefined, kind);
  },
};

/** The six builtins and the saved ones, as the compare view lists them. */
function compareChoices() {
  const builtins = ['tashkeel', 'tatweel', 'latin-digits', 'hindi-digits', 'bidi-marks', 'steady'].map((id) => ({
    id: `builtin:${id}`,
    name: t(stepOf(id).label),
    steps: [{ step: id, enabled: true }],
  }));
  return [...saved.map((def) => ({ ...def, id: `saved:${def.id}` })), ...builtins];
}

function stepSections(def) {
  return [
    {
      title: t('transforms.review.steps'),
      options: def.steps.map((entry, index) => ({
        id: `step:${index}`,
        label: stepOf(entry.step) ? t(stepOf(entry.step).label) : entry.step,
        detail: t('transforms.review.stepNumber', { n: index + 1 }),
        checked: entry.enabled !== false,
      })),
    },
  ];
}

const withChoices = (def, on) => def.steps.map((entry, index) => ({ step: entry.step, enabled: on.get(`step:${index}`) !== false }));

/** «Compare with the original»: `start` is the transform shown first. */
export async function openCompare(item, deps = defaultDeps, start = null) {
  const text = await wholeText(item.id, deps);
  if (text === null) return null;
  const doc = deps.doc();
  ensureStyles(doc);
  const list = compareChoices();
  let def = list.find((entry) => entry.id === start) ?? list[0];

  const header = doc.createElement('label');
  header.className = 'tf-review-pick';
  const caption = doc.createElement('span');
  caption.textContent = t('transforms.review.transform');
  const select = doc.createElement('select');
  for (const entry of list) {
    const option = doc.createElement('option');
    option.value = entry.id;
    option.textContent = entry.name;
    select.append(option);
  }
  select.value = def.id;
  header.append(caption, select);

  const review = openReview({
    doc,
    parent: deps.parent(),
    title: t('transforms.action.compare'),
    original: text,
    header,
    sections: stepSections(def),
    compute: (on) => runSteps(text, withChoices(def, on)),
    paste: (result) => pasteResult(result, deps),
    fallbackFocus: deps.fallbackFocus(),
  });
  select.addEventListener('change', () => {
    def = list.find((entry) => entry.id === select.value) ?? def;
    review.setSections(stepSections(def));
  });
  return review;
}

/** A join's two sides, a few words each. */
function joinExcerpt(lines, at) {
  const tail = lines[at].body.trim().split(/\s+/u).slice(-3).join(' ');
  const head = lines[at + 1].body.trim().split(/\s+/u).slice(0, 3).join(' ');
  return `\u2026${tail} \u21b5 ${head}\u2026`;
}

/** The book cleanup's choices: the processings, then each suggestion. */
export function bookSections(text) {
  const analysis = analyzeBook(text);
  const sections = [
    {
      title: t('transforms.book.steps'),
      options: BOOK_STEPS.map((step) => ({ id: `step:${step}`, label: t(`transforms.book.step.${step}`), checked: true })),
    },
  ];
  if (analysis.joins.length) {
    sections.push({
      title: t('transforms.book.joins'),
      options: analysis.joins.map((join) => ({
        id: `join:${join.at}`,
        kind: join.suggested ? 'suggested' : 'join',
        label: t('transforms.book.join', { n: join.at + 1 }),
        detail: joinExcerpt(analysis.lines, join.at),
        checked: join.suggested,
      })),
    });
  }
  if (analysis.pages.length) {
    sections.push({
      title: t('transforms.book.pages'),
      options: analysis.pages.map((page) => ({
        id: `page:${page.line}`,
        kind: page.year ? 'year' : 'page',
        label: t(page.year ? 'transforms.book.pageYear' : 'transforms.book.page', { n: page.line + 1 }),
        detail: page.number,
        checked: page.suggested,
      })),
    });
  }
  return sections;
}

/** The cleanup the choices `on` ask for. */
export function bookResult(text, on) {
  const steps = Object.fromEntries(BOOK_STEPS.map((step) => [step, on.get(`step:${step}`) !== false]));
  const picked = (prefix) =>
    new Set([...on].filter(([id, value]) => value && id.startsWith(prefix)).map(([id]) => Number(id.slice(prefix.length))));
  return cleanBook(text, { steps, joins: picked('join:'), pages: picked('page:') });
}

/** «Clean text from a book». */
export async function openBook(item, deps = defaultDeps) {
  const text = await wholeText(item.id, deps);
  if (text === null) return null;
  const doc = deps.doc();
  ensureStyles(doc);
  return openReview({
    doc,
    parent: deps.parent(),
    title: t('transforms.action.book'),
    original: text,
    sections: bookSections(text),
    compute: (on) => bookResult(text, on),
    paste: (result) => pasteResult(result, deps),
    fallbackFocus: deps.fallbackFocus(),
  });
}

/** A saved transform on the item, pasted with no view between. */
export async function runSaved(item, def, deps = defaultDeps) {
  const text = await wholeText(item.id, deps);
  if (text === null) return false;
  return pasteResult(runSteps(text, def.steps), deps);
}

/** «Transform with...»: the saved ones, Return to paste, Alt+Return to
 *  compare first. */
export async function openPicker(item, deps = defaultDeps) {
  await reloadSaved();
  const doc = deps.doc();
  ensureStyles(doc);
  const root = doc.createElement('div');
  root.className = 'tf-picker';
  root.setAttribute('role', 'dialog');
  root.setAttribute('aria-modal', 'true');
  const title = doc.createElement('h2');
  title.className = 'tf-review-title';
  title.id = 'tf-picker-title';
  title.textContent = t('transforms.picker.title');
  root.setAttribute('aria-labelledby', title.id);
  const menu = doc.createElement('div');
  menu.className = 'tf-picker-menu';
  menu.setAttribute('role', 'menu');
  menu.setAttribute('aria-labelledby', title.id);
  menu.tabIndex = -1;
  const hint = doc.createElement('p');
  hint.className = 'tf-picker-hint';
  hint.textContent = t('transforms.picker.hint');
  root.append(title, menu, hint);

  const entries = saved.map((def, index) => {
    const el = doc.createElement('div');
    el.className = 'tf-picker-item';
    el.id = `tf-picker-item-${index}`;
    el.setAttribute('role', 'menuitem');
    const key = doc.createElement('bdi');
    key.className = 'tf-picker-key';
    key.textContent = index < 9 ? String(index + 1) : '';
    key.setAttribute('aria-hidden', 'true');
    const name = doc.createElement('span');
    name.textContent = def.name;
    const steps = doc.createElement('span');
    steps.className = 'tf-picker-steps';
    steps.textContent = def.steps
      .filter((entry) => entry.enabled !== false)
      .map((entry) => (stepOf(entry.step) ? t(stepOf(entry.step).label) : entry.step))
      .join(t('transforms.picker.then'));
    el.append(key, name, steps);
    el.addEventListener('click', (e) => void choose(index, e.altKey));
    menu.append(el);
    return el;
  });
  if (!entries.length) {
    const empty = doc.createElement('p');
    empty.className = 'tf-picker-hint';
    empty.textContent = t('transforms.picker.empty');
    menu.append(empty);
  }
  deps.parent().append(root);

  let active = entries.length ? 0 : -1;
  const mark = () => {
    entries.forEach((el, i) => el.classList.toggle('is-active', i === active));
    if (active >= 0) menu.setAttribute('aria-activedescendant', entries[active].id);
  };
  mark();

  const win = doc.defaultView;
  function onKey(e) {
    if (e.key === 'Escape') {
      e.preventDefault();
      overlay.close();
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (entries.length) active = (active + (e.key === 'ArrowDown' ? 1 : -1) + entries.length) % entries.length;
      mark();
    } else if (e.key === 'Enter' && active >= 0) {
      e.preventDefault();
      void choose(active, e.altKey);
    } else if (/^Digit[1-9]$/u.test(e.code) && !e.metaKey && !e.ctrlKey) {
      e.preventDefault();
      const index = Number(e.code.slice(5)) - 1;
      if (index < entries.length) void choose(index, e.altKey);
    } else if (e.key === 'Tab') {
      e.preventDefault();
    }
    e.stopPropagation();
  }
  win?.addEventListener('keydown', onKey, true);
  const overlay = openOverlay(root, {
    fallbackFocus: deps.fallbackFocus(),
    onClose() {
      win?.removeEventListener('keydown', onKey, true);
      root.remove();
    },
  });
  menu.focus?.({ preventScroll: true });

  async function choose(index, compare) {
    const def = saved[index];
    if (!def) return;
    overlay.close({ refocus: !compare });
    if (compare) await openCompare(item, deps, `saved:${def.id}`);
    else await runSaved(item, def, deps);
  }
  return { el: root, close: () => overlay.close(), choose };
}

/** Ctrl+Alt+digit: the saved transform with that shortcut, on the selected
 *  row. Only while nothing is open over the panel. */
function installShortcuts(win) {
  win.addEventListener('keydown', (e) => {
    if (!e.ctrlKey || !e.altKey || e.metaKey || e.shiftKey || !/^Digit[1-9]$/u.test(e.code)) return;
    if (overlaysHidden() || e.defaultPrevented) return;
    const n = Number(e.code.slice(5));
    const def = saved.find((entry) => entry.shortcut === n);
    const id = S.previewWant?.id ?? S.selectedId;
    const item = S.visible.find((entry) => entry.id === id);
    if (!def || !item || item.type === 'image') return;
    e.preventDefault();
    if (!e.repeat) void runSaved(item, def);
  });
}

/** Adds this area's actions to `registry` (`registerAction` and friends). */
export function register(registry) {
  registry.registerAction({
    id: 'transforms:run',
    group: 'transforms',
    label: 'transforms.action.run',
    applies: (ctx) => hasText(ctx) && saved.length > 0,
    run: (ctx) => openPicker(one(ctx)),
  });
  registry.registerAction({
    id: 'transforms:book',
    group: 'transforms',
    label: 'transforms.action.book',
    applies: hasText,
    run: (ctx) => openBook(one(ctx)),
  });
  registry.registerAction({
    id: 'transforms:compare',
    group: 'transforms',
    label: 'transforms.action.compare',
    applies: hasText,
    run: (ctx) => openCompare(one(ctx)),
  });
  if (typeof window === 'undefined') return;
  void reloadSaved();
  on('raff://transforms-changed', () => void reloadSaved()).catch(() => {});
  window.addEventListener('focus', () => void reloadSaved());
  installShortcuts(window);
}

export { STEPS };
