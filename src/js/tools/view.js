// The card a tool's result appears in (conventions §3: through the panel's one
// overlay layer, so presentation mode can hide it). It owns the keyboard while
// it has it: Esc closes, Tab stays inside, ⌘↵ pastes what is offered first,
// and no key reaches the panel's own (which would paste the item behind).

import { onLanguageChange, t, userContent, ltrIsolate } from '../i18n.js';
import { errorMessage, showToast } from '../panel/feedback.js';
import { openOverlay } from '../panel/overlay.js';
import { api, on } from '../store.js';
import { parseColor, FORMATS, formatHex, formatRgb } from './color.js';
import { compactJson, formatJson, parsePath } from './code.js';
import { extractValues, joinValues, uniqueValues } from './extract.js';
import { analyzeLink } from './link.js';
import { canSend, sendValues } from './send.js';

const doc = () => document;

let current = null;

function el(tag, className, ...children) {
  const node = doc().createElement(tag);
  if (className) node.className = className;
  node.append(...children);
  return node;
}

function words(tag, className, key, params) {
  const node = el(tag, className);
  node.textContent = t(key, params);
  return node;
}

/** A value of the user's: its own direction, or always left to right. */
function value(text, { ltr = false, tag = 'bdi', className = 'tool-value' } = {}) {
  const node = el(tag, className);
  node.textContent = text;
  return ltr ? ltrIsolate(node) : userContent(node, { inline: tag === 'bdi' });
}

function button(key, onPress, className = 'btn') {
  const node = words('button', className, key);
  node.type = 'button';
  node.addEventListener('click', onPress);
  return node;
}

function styles() {
  if (doc().getElementById('tools-css')) return;
  const link = el('link');
  link.id = 'tools-css';
  link.rel = 'stylesheet';
  link.href = 'css/tools.css';
  doc().head.append(link);
}

export function closeCard() {
  current?.overlay.close();
}

/** Opens the card; `draw(card)` fills it, and again when the language turns. */
function openCard(titleKey, draw) {
  current?.overlay.close({ refocus: false });
  styles();
  const card = el('section', 'tool-card');
  card.setAttribute('role', 'dialog');
  card.setAttribute('aria-labelledby', 'tool-card-title');
  card.tabIndex = -1;
  const panel = doc().getElementById('panel');
  panel.insertBefore(card, doc().getElementById('panel-feedback'));

  const state = { card, primary: null };
  const render = () => {
    const title = words('h2', 'tool-title', titleKey);
    title.id = 'tool-card-title';
    const close = button('tools.close', closeCard, 'btn btn-quiet');
    const body = el('div', 'tool-body');
    const foot = el('div', 'tool-foot');
    state.primary = null;
    card.replaceChildren(el('header', 'tool-head', title, close), body, foot);
    draw({ body, foot, setPrimary: (press) => (state.primary = press), state });
  };
  render();

  const stopLanguage = onLanguageChange(render);
  state.redraw = render;
  state.overlay = openOverlay(card, {
    fallbackFocus: doc().getElementById('search'),
    onClose: () => {
      stopLanguage();
      card.remove();
      if (current === state) current = null;
    },
  });
  card.addEventListener('keydown', (e) => keys(e, state));
  current = state;
  focusFirst(card);
  return state;
}

const focusables = (card) =>
  [...card.querySelectorAll('button, input, textarea')].filter((node) => !node.disabled);

function focusFirst(card) {
  const [, first] = focusables(card); // the close button comes first
  (card.querySelector('textarea') ?? first ?? card).focus({ preventScroll: true });
}

function keys(e, state) {
  e.stopPropagation();
  if (e.key === 'Escape') {
    e.preventDefault();
    state.overlay.close();
  } else if (e.key === 'Tab') {
    e.preventDefault();
    const list = focusables(state.card);
    const at = list.indexOf(doc().activeElement);
    const next = at < 0 ? 0 : (at + (e.shiftKey ? -1 : 1) + list.length) % list.length;
    list[next]?.focus();
  } else if (e.key === 'Enter' && e.metaKey && !e.repeat) {
    e.preventDefault();
    state.primary?.();
  } else if (e.metaKey && e.code === 'Digit1') {
    e.preventDefault();
  }
}

// ─── Paste and copy ──────────────────────────────────────────────────────

let pasting = false;

/** Pastes a worked-out text as an item is pasted; it enters no history. */
async function paste(text) {
  if (pasting || !text) return;
  pasting = true;
  closeCard();
  try {
    const outcome = await api.pasteText(text);
    if (outcome === true) return;
    const keys = '\u2066\u2318V\u2069';
    if (outcome === 'copiedOverRaff') showToast(t('panel.paste.copiedOverRaff', { keys }), 6000);
    else if (outcome === false && (await api.axStatus().catch(() => true)) === false) {
      showToast(t('panel.paste.copiedNeedsAccess', { keys }), 6000);
    } else showToast(t('panel.paste.copied', { keys }));
  } catch (err) {
    showToast(errorMessage(err), undefined, 'error');
  } finally {
    pasting = false;
  }
}

async function copy(text) {
  if (!text) return;
  try {
    await api.copyText(text);
    showToast(t('panel.copy.done'));
  } catch (err) {
    showToast(errorMessage(err), undefined, 'error');
  }
}

/** One offered result: its name, itself, and copy and paste. */
function offer(name, text, { ltr = true } = {}) {
  const label = el('span', 'tool-name', name);
  const shown = value(text, { ltr });
  // The fixed-width face has no Arabic: it breaks the letters apart.
  if (/^[\x20-\x7e]*$/u.test(text)) shown.classList.add('is-code');
  const row = el('div', 'tool-row', label, shown);
  const act = el(
    'span',
    'tool-row-actions',
    button('tools.copy', () => copy(text), 'btn btn-quiet'),
    button('tools.paste', () => paste(text))
  );
  row.append(act);
  row.dataset.value = text;
  return row;
}

const note = (key, params, className = 'tool-note') => words('p', className, key, params);

/** A text to read, select part of, copy or paste. */
function textResult({ body, foot, setPrimary }, text, { code = false } = {}) {
  const area = el('textarea', code ? 'tool-text is-code' : 'tool-text');
  area.readOnly = true;
  area.value = text;
  area.setAttribute('aria-label', t('tools.result'));
  area.spellcheck = false;
  area.dir = code ? 'ltr' : 'auto';
  const chosen = () => (area.selectionEnd > area.selectionStart ? area.value.slice(area.selectionStart, area.selectionEnd) : text);
  body.append(area);
  foot.append(button('tools.copy', () => copy(chosen())), button('tools.paste', () => paste(chosen()), 'btn btn-primary'));
  setPrimary(() => paste(chosen()));
}

// ─── The tools ───────────────────────────────────────────────────────────

const OCR_ERRORS = Object.freeze({
  'raff/not-found': 'tools.ocr.notFound',
  'raff/ocr-file-missing': 'tools.ocr.fileMissing',
  'raff/ocr-failed': 'tools.ocr.failed',
  'raff/ocr-empty': 'tools.ocr.empty',
});

async function ocr(item) {
  let result = null;
  let failure = null;
  const state = openCard('tools.ocr.title', (card) => {
    if (result) {
      if (!result.arabic) card.body.append(note('tools.ocr.noArabic'));
      textResult(card, result.text);
    } else if (failure) {
      card.body.append(note(OCR_ERRORS[failure] ?? 'tools.ocr.failed', {}, 'tool-note is-warning'));
      card.body.append(note('tools.ocr.kept'));
    } else {
      const wait = note('tools.ocr.reading');
      wait.setAttribute('role', 'status');
      card.body.append(wait);
    }
  });
  try {
    result = await api.ocrItem(item.id);
  } catch (err) {
    failure = String(err);
  }
  if (current !== state) return; // closed while reading
  const held = state.card.contains(doc().activeElement);
  state.redraw();
  if (held) focusFirst(state.card);
}

/** «أرسل إلى طابور» in a card, when a queue rack is there. */
function sendButton(values, from) {
  if (!canSend()) return null;
  return button('tools.send', async () => {
    const list = values();
    if (list.length > 0 && (await sendValues(list, from))) closeCard();
  });
}

function extract(text, item) {
  const all = extractValues(text);
  let unique = false;
  const chosen = new Set(all);
  openCard('tools.extract.title', ({ body, foot, setPrimary, state }) => {
    if (all.length === 0) {
      body.append(note('tools.extract.none'));
      return;
    }
    const shown = unique ? uniqueValues(all) : all;
    const picked = () => shown.filter((entry) => chosen.has(entry));
    const sync = () => {
      const n = picked().length;
      all_.checked = n === shown.length;
      all_.indeterminate = n > 0 && n < shown.length;
      for (const control of foot.querySelectorAll('button')) control.disabled = n === 0;
    };
    const check = (checked, key) => {
      const box = el('input');
      box.type = 'checkbox';
      box.checked = checked;
      return [box, el('label', 'tool-check', box, words('span', '', key))];
    };
    const [all_, allLabel] = check(true, 'tools.extract.all');
    const [dedupe, dedupeLabel] = check(unique, 'tools.extract.unique');
    const list = el('ul', 'tool-list');
    const boxes = shown.map((entry) => {
      const box = el('input');
      box.type = 'checkbox';
      box.checked = chosen.has(entry);
      box.addEventListener('change', () => {
        if (box.checked) chosen.add(entry);
        else chosen.delete(entry);
        sync();
      });
      const context = el('span', 'tool-context', entry.before, value(entry.value, { tag: 'mark' }), entry.after);
      userContent(context);
      const kind = words('span', 'tool-name', `tools.extract.kind.${entry.kind}`);
      list.append(el('li', '', el('label', 'tool-item', box, kind, context)));
      return box;
    });
    all_.addEventListener('change', () => {
      shown.forEach((entry, i) => {
        boxes[i].checked = all_.checked;
        if (all_.checked) chosen.add(entry);
        else chosen.delete(entry);
      });
      sync();
    });
    dedupe.addEventListener('change', () => {
      unique = dedupe.checked;
      state.redraw();
      state.card.querySelectorAll('input')[1]?.focus();
    });
    body.append(el('div', 'tool-options', allLabel, dedupeLabel), list);
    const result = () => joinValues(picked());
    const send = sendButton(() => picked().map((entry) => entry.value), [item.id]);
    if (send) foot.append(send);
    foot.append(button('tools.copy', () => copy(result())), button('tools.paste', () => paste(result()), 'btn btn-primary'));
    setPrimary(() => paste(result()));
    sync();
  });
}

/**
 * Pictures first (5.2): each picture's text read, the texts as they are, all
 * in the order copied, in one card. A picture that gives nothing is said.
 */
export async function ocrSelection(items) {
  listen();
  let result = null;
  const state = openCard('tools.ocr.title', (card) => {
    if (!result) {
      const wait = note('tools.ocr.reading');
      wait.setAttribute('role', 'status');
      card.body.append(wait);
      return;
    }
    if (result.unread > 0) card.body.append(note('tools.ocr.unread', { count: String(result.unread) }, 'tool-note is-warning'));
    if (result.parts.length === 0) return;
    textResult(card, result.parts.map((part) => part.text).join('\n'));
    const send = sendButton(() => result.parts.map((part) => part.text), result.parts.map((part) => part.id));
    if (send) card.foot.prepend(send);
  });
  const parts = [];
  let unread = 0;
  for (const item of items) {
    try {
      const text = item.type === 'image' ? (await api.ocrItem(item.id)).text : await api.getItemText(item.id);
      parts.push({ id: item.id, text });
    } catch {
      unread += 1;
    }
    if (current !== state) return; // closed while reading
  }
  result = { parts, unread };
  const held = state.card.contains(doc().activeElement);
  state.redraw();
  if (held) focusFirst(state.card);
}

function color(text) {
  const parsed = parseColor(text);
  openCard('tools.color.title', ({ body, setPrimary }) => {
    if (!parsed) return void body.append(note('tools.gone'));
    const swatch = el('span', 'tool-swatch');
    // The sample shows what sRGB can; the checkerboard under it shows alpha.
    swatch.style.setProperty('--tool-swatch', formatRgb(parsed));
    swatch.setAttribute('role', 'img');
    swatch.setAttribute('aria-label', t('tools.color.sample', { value: `\u2066${formatHex(parsed)}\u2069` }));
    body.append(el('div', 'tool-sample', swatch, value(parsed.original, { ltr: true })));
    if (parsed.outOfGamut) {
      body.append(note('tools.color.outOfGamut', {}, 'tool-note is-warning'));
      body.append(offer(t('tools.color.original'), parsed.original));
    }
    for (const [name, format] of FORMATS) {
      // OKLCH of an out-of-gamut colour is the original itself.
      if (parsed.outOfGamut && name === 'OKLCH') continue;
      body.append(offer(name, format(parsed)));
    }
    setPrimary(() => paste(parsed.outOfGamut ? parsed.original : formatHex(parsed)));
  });
}

function link(text) {
  const info = analyzeLink(text);
  openCard('tools.link.title', ({ body, setPrimary }) => {
    if (!info) return void body.append(note('tools.gone'));
    if (info.signed) body.append(note('tools.link.signed', {}, 'tool-note is-warning'));
    if (info.removed.length === 0) body.append(note('tools.link.clean'));
    else {
      const removed = note('tools.link.removed');
      removed.append(' ', value(info.removed.join(', '), { ltr: true }));
      body.append(removed);
    }
    if (info.signed) body.append(offer(t('tools.link.original'), info.original));
    if (info.removed.length > 0) body.append(offer(t('tools.link.cleaned'), info.cleaned));
    body.append(offer(t('tools.link.domain'), info.domain), offer(t('tools.link.markdown'), info.markdown));
    body.append(note('tools.link.local'));
    setPrimary(() => paste(info.preferred));
  });
}

function json(text, lay) {
  const out = lay(text);
  openCard('tools.json.title', (card) => {
    if (out === null) card.body.append(note('tools.json.invalid', {}, 'tool-note is-warning'));
    else textResult(card, out, { code: true });
  });
}

function path(text) {
  const parts = parsePath(text);
  openCard('tools.path.title', ({ body, setPrimary }) => {
    if (!parts) return void body.append(note('tools.gone'));
    body.append(offer(t('tools.path.name'), parts.name, { ltr: false }));
    body.append(offer(t('tools.path.parent'), parts.parent));
    if (parts.ext) body.append(offer(t('tools.path.ext'), parts.ext));
    else body.append(note('tools.path.noExt'));
    body.append(note('tools.path.local'));
    setPrimary(() => paste(parts.name));
  });
}

const TEXT_TOOLS = Object.freeze({
  'tools:extract': extract,
  'tools:color': color,
  'tools:link': link,
  'tools:json-format': (text) => json(text, formatJson),
  'tools:json-compact': (text) => json(text, compactJson),
  'tools:path': path,
});

let listening = false;

/** A card does not outlive the panel's showing. */
function listen() {
  if (listening) return;
  listening = true;
  on('panel://hidden', () => current?.overlay.close({ refocus: false }))?.catch?.(() => {});
  on('panel://shown', () => current?.overlay.close({ refocus: false }))?.catch?.(() => {});
}

/** Runs the tool behind `actionId` on `item`, on the whole of its text. */
export async function runTool(actionId, item) {
  listen();
  if (actionId === 'tools:ocr') return ocr(item);
  const text = await api.getItemText(item.id);
  return TEXT_TOOLS[actionId]?.(text, item);
}
