// «مبدّل الرفوف» (المرحلة ١٣، switcher.rs). Rust decides — what is chosen,
// what is pasted — and sends this window alone `raff://switcher`; the page
// draws it and sends back the keys pressed in it, by name, through the one
// command it may call: `switcher_key` (`api.switcherKey`).

import { api, on } from './store.js';
import { direction, formatNumber, onLanguageChange, t } from './i18n.js';
import {
  followPresentation,
  maskedWords,
  onPresentationChange,
  presenting,
  sensitive,
  setPresenting,
} from './presentation/state.js';

const PER_ROW = 5;

/** The line of keys under the cards: keycaps, spaces, and the words'
 * names in the catalog (`windows.switcher.hint.*`). */
export const HINTS = {
  held: [
    ['kbd', 'V'], ' ', ['word', 'move'], ['sep'], ['word', 'release'], ['sep'],
    ['kbd', '⇧'], ' ', ['word', 'plain'], ['sep'], ['kbd', 'Esc'], ' ', ['word', 'cancel'],
  ],
  sticky: [
    ['word', 'pick'], ' ', ['kbd', 'V'], ' ', ['word', 'pick_after'], ['sep'],
    ['kbd', '⏎'], ' ', ['word', 'paste'], ['sep'], ['kbd', 'Esc'], ' ', ['word', 'cancel'],
  ],
};

function hint(doc, parts) {
  const out = doc.createDocumentFragment();
  for (const part of parts) {
    if (typeof part === 'string') {
      out.append(part);
    } else if (part[0] === 'word') {
      out.append(t(`windows.switcher.hint.${part[1]}`));
    } else if (part[0] === 'kbd') {
      const kbd = doc.createElement('kbd');
      kbd.textContent = part[1];
      out.append(kbd);
    } else {
      const sep = doc.createElement('span');
      sep.className = 'sep';
      sep.setAttribute('aria-hidden', 'true');
      sep.textContent = '·';
      out.append(sep);
    }
  }
  return out;
}

/** What a rack is called (3.2): its number, then its symbol and name; the
 *  number alone without them. */
export function rackLabel(rack) {
  const title = [rack?.symbol, rack?.name]
    .filter((part) => typeof part === 'string' && part.trim())
    .map((part) => part.trim())
    .join(' ');
  return title ? t('racks.label', { n: formatNumber(rack.n), name: title }) : formatNumber(rack.n);
}

/** What a rack's kind adds to its card's head. */
export function kindLabel(rack) {
  // A repeating queue: its place and its mark (3.2).
  if (rack.kind === 'queue' && rack.looping && Number.isInteger(rack.position) && rack.queued > 0) {
    return t('racks.queue.loopMark', { place: rack.position, total: rack.queued });
  }
  if (rack.kind === 'temporaryQueue') {
    return rack.queued > 0 ? t('racks.switcher.temporaryQueueCount', { n: rack.queued }) : t('racks.switcher.temporaryQueue');
  }
  if (rack.kind === 'queue') {
    return rack.queued > 0 ? t('windows.switcher.queue_count', { n: rack.queued }) : t('windows.switcher.queue');
  }
  if (rack.kind === 'temporary') return t('windows.switcher.temporary');
  if (rack.kind === 'locked') return t('windows.switcher.locked');
  return '';
}

function card(doc, rack, chosen) {
  const el = doc.createElement('div');
  const item = rack.item ?? null;
  el.className = item ? 'sw-card' : 'sw-card empty';
  el.id = `sw-${rack.n}`;
  el.dataset.n = String(rack.n);
  el.setAttribute('role', 'option');
  el.setAttribute('aria-selected', String(rack.n === chosen));
  if (!item) el.setAttribute('aria-disabled', 'true');

  const head = doc.createElement('div');
  head.className = 'sw-head';
  const key = doc.createElement('kbd');
  key.textContent = String(rack.n);
  const name = doc.createElement('span');
  name.className = 'sw-name';
  // While presenting (5.1) a rack is its number: its name and symbol are the
  // user's own words.
  const hide = presenting();
  name.textContent = t('windows.switcher.rack', { n: rackLabel(hide ? { n: rack.n } : rack) });
  if (!hide) sensitive(name);
  head.append(key, name);
  const kind = kindLabel(rack);
  if (kind) {
    const tag = doc.createElement('span');
    tag.className = 'sw-kind';
    tag.textContent = kind;
    head.append(tag);
  }

  const text = doc.createElement('p');
  text.className = 'sw-text';
  text.dir = 'auto';
  // A locked rack's text is «••••» from Rust; VoiceOver hears the card's
  // name from Rust too («رفّ مقفل»), never the dots.
  // While presenting, the kind stands for what is held; a locked rack's dots
  // hold nothing already.
  const words = () => {
    if (!item) return t('windows.switcher.empty');
    if (hide && rack.kind !== 'locked') return maskedWords(item.hasImage ? 'image' : item.type);
    return item.hasImage ? t('windows.switcher.image') : String(item.text ?? '');
  };
  text.textContent = words();
  if (item && !hide) sensitive(text);
  if (rack.kind === 'locked') text.setAttribute('aria-hidden', 'true');

  const source = doc.createElement('span');
  source.className = 'sw-source';
  source.dir = 'auto';
  source.textContent = item && !hide ? String(item.sourceApp ?? '') : '';
  if (item && !hide) sensitive(source);

  el.append(head, text, source);
  return el;
}

/** Draws `state` — `{ open, mode, chosen, racks }` — into `root`. Closed,
 * the cards go: what the racks hold does not wait in a hidden window. */
export function render(root, state) {
  const doc = root.ownerDocument;
  const { open = false, mode = 'held', chosen = null, racks = [] } = state ?? {};
  const list = root.querySelector('#sw-cards');
  const line = root.querySelector('#sw-hint');
  list.replaceChildren();
  line.replaceChildren();
  root.hidden = !open;
  if (!open) {
    list.removeAttribute('aria-activedescendant');
    return;
  }
  root.dataset.mode = mode === 'sticky' ? 'sticky' : 'held';
  root.style.setProperty('--cols', String(Math.min(Math.max(racks.length, 1), PER_ROW)));
  for (const rack of racks) list.append(card(doc, rack, chosen));
  if (chosen != null && racks.some((r) => r.n === chosen)) {
    list.setAttribute('aria-activedescendant', `sw-${chosen}`);
  } else {
    list.removeAttribute('aria-activedescendant');
  }
  line.append(hint(doc, HINTS[root.dataset.mode]));
}

/** A key pressed in the switcher, as the name `switcher_key` takes, or
 * `null` for one it does not answer. V held down is not V pressed again. */
export function keyFor(event) {
  const digit = /^(?:Digit|Numpad)([1-9])$/.exec(event.code ?? '');
  if (digit) return { key: 'pick', n: Number(digit[1]), shift: false };
  switch (event.code) {
    case 'Escape':
      return { key: 'cancel', n: null, shift: false };
    case 'KeyV':
      return event.repeat ? null : { key: 'next', n: null, shift: false };
    // The next card is where the interface reads next: left in Arabic,
    // right in English.
    case 'ArrowLeft':
      return { key: direction() === 'rtl' ? 'next' : 'previous', n: null, shift: false };
    case 'ArrowRight':
      return { key: direction() === 'rtl' ? 'previous' : 'next', n: null, shift: false };
    case 'Enter':
    case 'NumpadEnter':
      return { key: 'confirm', n: null, shift: Boolean(event.shiftKey) };
    default:
      return null;
  }
}

/** The browser preview's racks, its words in the interface language. */
function demo() {
  const item = (type, text, sourceApp, hasImage = false) => ({ type, text, sourceApp, placedAt: 0, hasImage });
  return [
    { n: 1, kind: 'normal', queued: 1, expiresAt: null, item: item('text', t('windows.switcher.demo.transfer'), 'Notes') },
    { n: 2, kind: 'queue', queued: 3, expiresAt: null, item: item('link', 'https://github.com/iSltanX/Raff', 'Safari') },
    { n: 3, kind: 'normal', queued: 0, expiresAt: null, item: null },
    { n: 4, kind: 'temporary', queued: 1, expiresAt: 1, item: item('text', t('windows.switcher.demo.code'), 'Messages') },
    { n: 5, kind: 'normal', queued: 1, expiresAt: null, item: item('image', '800×600', 'Preview', true) },
    // `?count=6`: a locked rack (المرحلة ١٣ب), as Rust sends it.
    { n: 6, kind: 'locked', queued: 1, expiresAt: null, sealState: 'ok', item: item('text', '••••', '') },
  ].map((rack, i) => {
    // 3.2: `?names=a,b` names the preview's racks; `?racks=queues` makes
    // rack 2 a repeating queue and rack 4 a temporary queue.
    const q = new URLSearchParams(globalThis.location?.search ?? '');
    const name = q.get('names')?.split(',')[i] || null;
    const queues = q.get('racks') === 'queues';
    const kind = queues && rack.n === 4 ? { kind: 'temporaryQueue', queued: 3 } : {};
    const loop = queues && rack.n === 2 ? { looping: true, position: 2 } : {};
    return { ...rack, ...kind, ...loop, ...(name ? { name } : {}) };
  });
}

const root = typeof document === 'undefined' ? null : document.getElementById('switcher');
if (root) {
  const preview = !window.__TAURI__;
  const send = (key) =>
    key && !preview ? api.switcherKey(key.key, key.n, key.shift).catch(() => {}) : Promise.resolve();
  document.addEventListener('keydown', (event) => {
    if (root.hidden) return;
    // Nothing reaches a field or the page's own scrolling: the keys are the
    // switcher's while it is open.
    event.preventDefault();
    send(keyFor(event));
  });
  let drawn = null; // what is on screen, to draw again in another language
  const draw = (state) => {
    drawn = state;
    render(root, state);
  };
  const translate = () => {
    for (const node of root.querySelectorAll('[data-i18n-label]')) node.setAttribute('aria-label', t(node.dataset.i18nLabel));
    if (drawn) render(root, drawn);
  };
  onLanguageChange(translate);
  onPresentationChange(() => drawn && render(root, drawn));
  translate();
  root.querySelector('#sw-cards').addEventListener('click', (event) => {
    const el = event.target.closest?.('.sw-card');
    if (!el || el.classList.contains('empty')) return;
    const plain = event.shiftKey || event.altKey;
    // In order: the card chosen, then pasted.
    send({ key: 'pick', n: Number(el.dataset.n), shift: false }).then(() =>
      send({ key: 'confirm', n: null, shift: plain }),
    );
  });
  if (!preview) {
    void followPresentation({ listen: on, query: api.presentationState });
    on('raff://switcher', (event) => {
      draw(event.payload);
      if (!root.hidden) root.querySelector('#sw-cards').focus();
    });
  } else {
    // A browser preview: `?mode=held|sticky&chosen=2&count=5` draws one.
    const q = new URLSearchParams(location.search);
    // `?presenting=1`: the preview as the screen is shared (5.1).
    setPresenting(q.get('presenting') === '1');
    const count = Math.min(Math.max(Number(q.get('count') ?? 5), 1), demo().length);
    const chosen = q.has('chosen') ? Number(q.get('chosen')) : null;
    const show = () => draw({ open: true, mode: q.get('mode') ?? 'held', chosen, racks: demo().slice(0, count) });
    onLanguageChange(show);
    show();
  }
}
