// «الرفوف في الذيل» (phase 12; 2.1 moved it here): the folders at the
// panel's foot, their keys, and a row dragged onto one.

import { diag } from '../diag.js';
import { formatNumber, t } from '../i18n.js';
import { maskedWords, presenting, sensitive } from '../presentation/state.js';
import { ALERT, LOCK, contentTypeIcon, createIcon } from '../icons.js';
import { hotkeyDisplay } from '../logic.js';
import { api, on } from '../store.js';
import { listEl, panelEl, rackRailEl, rackShelfEl } from './dom.js';
import { errorMessage, reducedMotion, showToast } from './feedback.js';
import { linkParts, setSelection } from './list.js';
import { hoverIntent, kindWords, requestPreview } from './preview.js';
import { installQueue, isQueueKind, noteRacksRead, openQueue } from './queue.js';
import { registerSplitAction } from './split.js';
import { ACCESS_TOAST_MS, PIN_TOAST_MS, S, hooks } from './state.js';

// ─── «الرفوف في الذيل» (phase 12) ──────────────────────────────────────────
//
// Sultan chose shape B in the usability tasks (phase 1): the racks at the
// panel's foot. Then he drew them as folders, each with what it holds on a
// sheet standing out of it, and asked for them smaller (2026-12-02): a band
// above the footer, one folder per rack, and a click pastes from it. What
// phase 1 showed was not found: putting a history row on a rack. So with a
// row selected, the folders turn teal and each shows the shortcut that puts
// the row there (ت١١٢), and that shortcut, pressed in the panel, does.
//
// The engine is phase 11's. Rust registers the racks' shortcuts, takes them
// first, and says so with `raff://rack-shortcut` while the panel is up
// (`hud.rs`: `{ kind: 'copy' | 'paste', n }`, and no key sent); a shortcut
// Rust did not register reaches the panel's own keydown. The paste itself
// goes through `api.pasteFromRack` (`paste_from_rack` in rack_session.rs).

/** More than this, and the folders show their numbers only. */
export const RACK_CHIPS_WITH_TEXT = 3;

/** What of a rack's content a name or a tooltip carries. */
export const RACK_NAME_CHARS = 80;

/** What a sheet shows, cut in the text and not by the eye: a Latin run in an
 *  Arabic line is cut by the eye at its start («…7519» for «SA03 8000…7519»),
 *  so the words are cut here, at their end, and the ellipsis is a guard. */
export const RACK_SHEET_CHARS = 18;

export const RACK_SHEET_CHARS_COMPACT = 8;

export const RACK_GLINT_MS = 700;

/** A rack's shortcuts, as `storage.rs` defaults them where none is saved. */
export function rackShortcuts(n) {
  const saved = S.state.settings?.racks?.shortcuts?.[n - 1];
  return {
    copy: saved?.copy ?? `ctrl+alt+shift+${n}`,
    paste: saved?.paste ?? `ctrl+alt+${n}`,
  };
}

/** The racks to draw: none while they are off or unknown. */
export function racksInUse() {
  return S.racks?.enabled ? S.racks.racks.filter((rack) => Number.isInteger(rack?.n)) : [];
}

/** The racks' own stylesheet (3.2): the queue's sheet, the split dialog,
 *  the queue button. Linked once, by the first module that needs it. */
export function ensureRackStyles(doc = globalThis.document) {
  if (!doc?.head || doc.getElementById('racks-css')) return;
  const link = doc.createElement('link');
  link.id = 'racks-css';
  link.rel = 'stylesheet';
  link.href = 'css/racks.css';
  doc.head.append(link);
}

/** Rack `n` as `get_racks` last said it, or null. */
export const rackFor = (n) => (S.racks?.racks ?? []).find((rack) => rack?.n === n) ?? null;

/** A rack's symbol and name (3.2), trimmed and joined; '' when it has none. */
export function rackTitleOf(rack) {
  // A rack's name and symbol are the user's own words (5.1): its number alone.
  if (presenting()) return '';
  return [rack?.symbol, rack?.name]
    .filter((part) => typeof part === 'string' && part.trim())
    .map((part) => part.trim())
    .join(' ');
}

/** What a rack is called: «2 · name» with a name, its number without. Its
 *  number and its shortcuts never change with it. */
export function rackLabel(n, rack = rackFor(n)) {
  const title = rackTitleOf(rack);
  return title ? t('racks.label', { n: formatNumber(n), name: title }) : formatNumber(n);
}

export const rackName = (n) => t('panel.racks.name', { n: rackLabel(n) });

export const clipText = (text, max) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

export const isolate = (keys) => `⁦${keys}⁩`;

/** What a chip says of what a rack holds: a link by its domain, as its row
 *  says it; anything else by its first words, on one line. */
export function rackPreview(item) {
  // His drawing's words on an empty folder: what to do with it.
  if (!item) return { text: t('panel.racks.dragHere'), dir: null };
  // While presenting a rack says its kind alone (5.1): sheet, name, tooltip
  // and the dragged copy all read from here.
  if (presenting()) return { text: maskedWords(item.type), dir: 'auto' };
  const link = item.type === 'link' ? linkParts(item.text) : null;
  if (link) return { text: link.host.replace(/^www\./iu, ''), dir: 'ltr' };
  const text = String(item.text ?? '').replace(/\s+/gu, ' ').trim();
  // A picture's text is its size, as Rust writes it («صورة 1440×900»);
  // one without says what it is all the same.
  if (!text && item.type === 'image') return { text: t('panel.racks.image'), dir: 'auto' };
  return { text, dir: 'auto' };
}

/** Why nothing is copied onto a rack from the apps now, if something stops
 *  it (ت١٠٧): putting a row from history and pasting still work. */
export function rackCopyStop() {
  if (S.state.unreadableSettings || S.state.settings?.captureEnabled === false) return 'off';
  if (S.state.pastePermissionNeeded) return 'permission';
  const kind = S.state.capturePause?.kind;
  if (kind === 'timed' || kind === 'untilRestart') return 'paused';
  return null;
}

// Not «لرفّ» in `permission`: beside a rack's chip the app's name reads as
// the rack.
export const rackCopyStopWords = (stop) => t(`panel.racks.stop.${stop}`);

export const ARIA_MODIFIERS = Object.freeze({
  ctrl: 'Control',
  control: 'Control',
  alt: 'Alt',
  option: 'Alt',
  shift: 'Shift',
  super: 'Meta',
  cmd: 'Meta',
  command: 'Meta',
  meta: 'Meta',
});

/** An accelerator as `aria-keyshortcuts` names it: «ctrl+alt+1» → «Control+Alt+1». */
export function ariaKeys(accel) {
  const parts = String(accel).split('+').map((part) => part.trim()).filter(Boolean);
  const key = parts.pop() ?? '';
  const mods = parts.map((part) => ARIA_MODIFIERS[part.toLowerCase()]).filter(Boolean);
  const name = key.toLowerCase() === 'space' ? 'Space' : key.toUpperCase();
  return [...mods, name].join('+');
}

/** The key's place (`code`) a racks' accelerator names: the racks take only
 *  what the recorder writes — a letter, a digit, F1–F24 or Space (phase 9). */
export function acceleratorCode(key) {
  if (/^[0-9]$/u.test(key)) return `Digit${key}`;
  if (/^[a-z]$/u.test(key)) return `Key${key.toUpperCase()}`;
  if (/^f([1-9]|1[0-9]|2[0-4])$/u.test(key)) return key.toUpperCase();
  if (key === 'space') return 'Space';
  return null;
}

/** Whether `e` is exactly `accel`, by the key's place, as Rust registers it. */
export function matchesAccelerator(e, accel) {
  const parts = String(accel).toLowerCase().split('+').map((part) => part.trim()).filter(Boolean);
  const code = acceleratorCode(parts.pop() ?? '');
  if (!code || e.code !== code) return false;
  const has = (...names) => parts.some((part) => names.includes(part));
  return (
    e.ctrlKey === has('ctrl', 'control') &&
    e.altKey === has('alt', 'option') &&
    e.shiftKey === has('shift') &&
    e.metaKey === has('super', 'cmd', 'command', 'meta')
  );
}

/** The rack shortcut `e` is, if any: `{ action: 'copy' | 'paste', n }`. */
export function rackKeyFor(e) {
  if (e.isComposing) return null;
  for (const { n } of racksInUse()) {
    const keys = rackShortcuts(n);
    if (matchesAccelerator(e, keys.copy)) return { action: 'copy', n };
    if (matchesAccelerator(e, keys.paste)) return { action: 'paste', n };
  }
  return null;
}

/** The legend's «⌃⌥⇧1–5 إلى رفّ» for number-only chips, when the racks'
 *  copy shortcuts are one family over their digits; otherwise each chip's
 *  tooltip carries its own. */
export function compactPutHint() {
  const list = racksInUse();
  if (list.length <= RACK_CHIPS_WITH_TEXT) return null;
  const copies = list.map(({ n }) => rackShortcuts(n).copy);
  const family = copies[0].replace(/\+[^+]*$/u, '');
  const oneFamily = copies.every((accel, i) => accel === `${family}+${list[i].n}`);
  if (!oneFamily) return null;
  return [`${hotkeyDisplay(`${family}+${list[0].n}`)}–${list.at(-1).n}`, t('panel.keys.toRack')];
}

export function setText(el, text) {
  if (el.textContent !== text) el.textContent = text;
}

/**
 * A rack as a folder (Sultan's drawing, 2026-12-02): the sheet standing out
 * of it holds the start of what is on the rack; the folder's front carries
 * the kind, the rack's name and its key. Drawn flat, in tone and a 1px line.
 */
export function buildRackChip(n) {
  const chip = document.createElement('button');
  chip.type = 'button';
  chip.className = 'rack-chip';
  chip.dataset.n = String(n);
  const sheet = document.createElement('span');
  sheet.className = 'rack-sheet';
  sheet.setAttribute('aria-hidden', 'true');
  const text = document.createElement('span');
  text.className = 'rack-text';
  sheet.append(text);
  const front = document.createElement('span');
  front.className = 'rack-front';
  front.setAttribute('aria-hidden', 'true');
  const kind = document.createElement('span');
  kind.className = 'rack-kind';
  const label = document.createElement('span');
  label.className = 'rack-name';
  const key = document.createElement('kbd');
  key.className = 'rack-key';
  key.dir = 'ltr';
  // The kind of rack, when it is not a plain one (المرحلة ١٣).
  const tag = document.createElement('span');
  tag.className = 'rack-tag';
  tag.hidden = true;
  front.append(kind, label, tag, key);
  // The name the screen reader says: what a click does, the rack, and what
  // it holds — what the folder shows in pieces, in one sentence.
  const name = document.createElement('span');
  name.className = 'sr-only';
  chip.append(sheet, front, name);
  return chip;
}

/** The kind's icon on the folder's front; an empty rack's is a plus, drawn
 *  in CSS (`.rack-kind.is-empty`), and a locked rack's a lock: what is in it
 *  is not told, not even its type (المرحلة ١٣ب). Replaced only when it
 *  changes. */
export function setRackKind(el, item, locked = false) {
  const kind = item ? (locked ? { asset: LOCK } : contentTypeIcon(item.type)) : null;
  const want = kind ? kind.asset : 'empty';
  if (el.dataset.kind === want) return;
  el.dataset.kind = want;
  el.classList.toggle('is-empty', !kind);
  el.replaceChildren(...(kind ? [createIcon(kind.asset)] : []));
}

/** What a rack's kind says of it: its face, its name and its tooltip. A queue
 *  carries its count; a temporary rack its word (المرحلة ١٣). */
export function rackKindWords({ kind, queued, looping, position }, compact) {
  // A repeating queue: its place and its mark (3.2).
  if (kind === 'queue' && looping && Number.isInteger(position) && queued > 0) {
    return {
      face: t('racks.chip.loopFace', { place: position, total: queued }),
      said: t('racks.chip.loopSaid', { place: position, total: queued }),
    };
  }
  if (kind === 'temporaryQueue') {
    const count = Number.isInteger(queued) && queued > 0 ? formatNumber(queued) : '';
    return {
      face: compact ? count : count ? t('racks.chip.temporaryQueueFace', { count }) : t('racks.chip.temporaryQueue'),
      said: count ? t('racks.chip.temporaryQueueSaid', { count }) : t('racks.chip.temporaryQueue'),
    };
  }
  if (kind === 'queue') {
    const count = Number.isInteger(queued) && queued > 0 ? formatNumber(queued) : '';
    return {
      face: compact ? count : count ? t('panel.racks.kind.queueCount', { count }) : t('panel.racks.kind.queue'),
      said: count ? t('panel.racks.kind.queueSaid', { count }) : t('panel.racks.kind.queue'),
    };
  }
  if (kind === 'temporary') {
    return { face: compact ? '' : t('panel.racks.kind.temporary'), said: t('panel.racks.kind.temporary') };
  }
  if (kind === 'locked') return { face: compact ? '' : t('panel.racks.kind.locked'), said: t('panel.racks.kind.lockedSaid') };
  return null;
}

/** A locked rack that cannot open here (المرحلة ١٣ب): why, in its words.
 *  Decided by Rust without the Secure Enclave (`sealState`). */
export const LOCKED_AWAY = new Set(['otherDevice', 'damaged']);

export const lockedAwayWords = (sealState) => (LOCKED_AWAY.has(sealState) ? t(`panel.racks.away.${sealState}`) : null);

export function fillRackChip(chip, rack, { target, compact, stop }) {
  const { n, item } = rack;
  const kindWords = rackKindWords(rack, compact);
  const tag = chip.querySelector('.rack-tag');
  setText(tag, kindWords?.face ?? '');
  tag.hidden = !kindWords?.face;
  const named = kindWords ? rackKindWords(rack, false) : null;
  const keys = rackShortcuts(n);
  const copyKeys = hotkeyDisplay(keys.copy);
  const pasteKeys = hotkeyDisplay(keys.paste);
  const preview = rackPreview(item);
  // A locked rack: «••••» on its sheet and in its tooltip, and to a screen
  // reader «رفّ مقفل» — never a character of what it holds.
  const locked = rack.kind === 'locked' && Boolean(item);
  // Only what Rust knows is said: «unchecked» (this Mac's id did not read)
  // is not «another Mac».
  const away = locked ? lockedAwayWords(rack.sealState) : null;
  const held = item && !locked ? clipText(preview.text, RACK_NAME_CHARS) : '';
  const note = !item && stop ? rackCopyStopWords(stop) : null;

  chip.classList.toggle('is-empty', !item);
  chip.classList.toggle('is-target', target);
  chip.classList.toggle('is-away', Boolean(away));
  // A kind's word on the front leaves room for the number alone, and no
  // icon (RA-004): the whole name is in the tooltip and the said name.
  chip.classList.toggle('has-tag', Boolean(kindWords?.face));
  setRackKind(chip.querySelector('.rack-kind'), item, locked);
  // Many racks: their numbers only on the front, the rest in the name. A
  // named rack shows its name beside its number (3.2), its symbol even when
  // there is room for nothing else.
  const rackTitle = rackTitleOf(rack);
  const symbol = !presenting() && typeof rack.symbol === 'string' ? rack.symbol.trim() : '';
  const short = symbol ? `${formatNumber(n)} ${symbol}` : formatNumber(n);
  const titled = rackTitle ? t('racks.label', { n: formatNumber(n), name: rackTitle }) : rackName(n);
  setText(chip.querySelector('.rack-name'), compact || kindWords?.face ? short : titled);
  chip.classList.toggle('is-named', Boolean(rackTitle));
  // The key that does what can be done now (ت١١٢): with a row selected, the
  // one that puts it here; else a full rack's paste, an empty rack's copy.
  setText(chip.querySelector('.rack-key'), target || !item ? copyKeys : pasteKeys);
  const textEl = chip.querySelector('.rack-text');
  if (item) sensitive(textEl);
  else textEl.removeAttribute('data-sensitive');
  // The words that stand for content are not content: nothing to hide.
  if (presenting()) textEl.removeAttribute('data-sensitive');
  setText(textEl, item ? clipText(preview.text, compact ? RACK_SHEET_CHARS_COMPACT : RACK_SHEET_CHARS) : preview.text);
  if (preview.dir) textEl.dir = preview.dir;
  else textEl.removeAttribute('dir');
  // With a row selected, the name says what its shortcut does too: the
  // tooltip that says it is not reliably read.
  const putAction = t(item ? 'panel.racks.putReplace' : 'panel.racks.putOn');
  const rackLabel = rackName(n);
  const withNote = (said) => (note ? t('panel.racks.said.note', { said, note }) : said);
  const said = locked
    ? away
      ? t('panel.racks.said.lockedAway', { rack: rackLabel, kind: named.said, away })
      : t('panel.racks.said.lockedOpen', { rack: rackLabel, kind: named.said })
    : named
      ? item
        ? t('panel.racks.said.namedHeld', { rack: rackLabel, kind: named.said, held })
        : withNote(t('panel.racks.said.namedEmpty', { rack: rackLabel, kind: named.said }))
      : item
        ? t('panel.racks.said.held', { rack: rackLabel, held })
        : withNote(t('panel.racks.said.empty', { rack: rackLabel }));
  setText(
    chip.querySelector('.sr-only'),
    target
      ? t('panel.racks.said.note', { said, note: t('panel.racks.putWith', { action: putAction, keys: copyKeys }) })
      : said
  );
  chip.setAttribute('aria-keyshortcuts', ariaKeys(keys.paste));

  const lines = [
    item
      ? t('panel.racks.tip.held', { rack: rackLabel, held: locked ? preview.text : held })
      : t('panel.racks.said.empty', { rack: rackLabel }),
  ];
  if (named) lines.push(named.said);
  if (away) lines.push(away);
  if (note) lines.push(note);
  if (item) lines.push(t('panel.racks.tip.paste', { keys: pasteKeys }));
  if (target) lines.push(t('panel.racks.tip.keys', { action: putAction, keys: copyKeys }));
  else if (!item) {
    lines.push(t('panel.racks.tip.keys', { action: t(note ? 'panel.racks.tip.putRow' : 'panel.racks.tip.copyTo'), keys: copyKeys }));
  }
  if (!item && !target) lines.push(t('panel.racks.tip.drag'));
  const title = lines.join('\n');
  if (chip.title !== title) chip.title = title;
}

/** Accessibility is needed to paste from a rack (ت١١١), not to put a row on
 *  one: a sign at the rail, which leads to it. */
export function buildRackAccessSign() {
  const sign = document.createElement('button');
  sign.type = 'button';
  sign.className = 'rack-access';
  const label = t('panel.racks.access');
  sign.setAttribute('aria-label', label);
  sign.title = `${label}\n${t('panel.racks.accessClick')}`;
  sign.append(createIcon(ALERT));
  return sign;
}

export function grantAccessibility() {
  api.requestAccessibility().catch(() => {});
  api.openAccessibilitySettings().catch(() => {});
}

/**
 * Draws the chips from `racks` and the selection. Called with the legend —
 * on every render, selection move and focus change — so the chips are
 * updated in place: a chip holding focus is never replaced under it.
 */
export function renderRackRail() {
  if (!rackRailEl) return;
  noteRacksRead(S.racks);
  const list = S.phase === 'ready' ? racksInUse() : [];
  const shown = list.length > 0;
  rackRailEl.hidden = !shown;
  if (rackShelfEl) rackShelfEl.hidden = !shown;
  // The toasts rise above the band while it is there.
  panelEl.classList.toggle('has-racks', shown);
  if (!shown) {
    if (rackRailEl.firstChild) rackRailEl.replaceChildren();
    return;
  }
  const compact = list.length > RACK_CHIPS_WITH_TEXT;
  rackRailEl.classList.toggle('is-compact', compact);
  const stop = rackCopyStop();
  if (stop) rackRailEl.dataset.capture = stop;
  else delete rackRailEl.dataset.capture;

  let sign = rackRailEl.querySelector('.rack-access');
  const needsAccess = S.state.axTrusted === false;
  if (needsAccess && !sign) {
    sign = buildRackAccessSign();
    rackRailEl.prepend(sign);
  }
  if (sign) sign.hidden = !needsAccess;

  const target = Boolean(S.selectedId) && S.visible.some((item) => item.id === S.selectedId);
  const chips = new Map([...rackRailEl.querySelectorAll('.rack-chip')].map((el) => [Number(el.dataset.n), el]));
  for (const [n, el] of chips) {
    if (!list.some((rack) => rack.n === n)) el.remove();
  }
  const queueButtons = new Map(
    [...rackRailEl.querySelectorAll('.rack-queue-btn')].map((el) => [Number(el.dataset.n), el])
  );
  for (const [n, el] of queueButtons) {
    if (!list.some((rack) => rack.n === n && isQueueKind(rack.kind))) el.remove();
  }
  let after = sign;
  for (const rack of list) {
    let chip = chips.get(rack.n);
    if (!chip) chip = buildRackChip(rack.n);
    // In order, after the sign: a raised count adds chips at the end.
    if ((after ? after.nextElementSibling : rackRailEl.firstElementChild) !== chip) {
      if (after) after.after(chip);
      else rackRailEl.prepend(chip);
    }
    fillRackChip(chip, rack, { target, compact, stop });
    after = chip;
    // A queue's values, all of them, behind a button of its own (3.2).
    if (isQueueKind(rack.kind)) {
      let queueButton = queueButtons.get(rack.n);
      if (!queueButton) queueButton = buildQueueButton(rack.n);
      if (chip.nextElementSibling !== queueButton) chip.after(queueButton);
      fillQueueButton(queueButton, rack);
      after = queueButton;
    }
  }
}

/** The small button beside a queue's folder that opens its values. */
export function buildQueueButton(n) {
  ensureRackStyles();
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'rack-queue-btn';
  btn.dataset.n = String(n);
  btn.setAttribute('aria-haspopup', 'dialog');
  const glyph = document.createElement('span');
  glyph.className = 'rack-queue-glyph';
  glyph.setAttribute('aria-hidden', 'true');
  glyph.textContent = '≡';
  btn.append(glyph);
  return btn;
}

export function fillQueueButton(btn, rack) {
  const label = t('racks.chip.showQueue', { rack: rackName(rack.n) });
  if (btn.getAttribute('aria-label') !== label) btn.setAttribute('aria-label', label);
  if (btn.title !== label) btn.title = label;
  btn.classList.toggle('is-looping', rack.looping === true);
}

/** The chip a put reached, lit for a moment. A second glint restarts the
 *  first, its whole length. */
export const glintTimers = new Map();

export function glintRack(n) {
  const chip = rackRailEl?.querySelector(`.rack-chip[data-n="${n}"]`);
  if (!chip) return;
  clearTimeout(glintTimers.get(n));
  chip.classList.remove('is-glint');
  void chip.offsetWidth;
  chip.classList.add('is-glint');
  glintTimers.set(
    n,
    setTimeout(() => chip.classList.remove('is-glint'), reducedMotion() ? 300 : RACK_GLINT_MS)
  );
}

export function emptyRackMessage(n) {
  return t('panel.racks.emptyMessage', { rack: rackName(n), keys: isolate(hotkeyDisplay(rackShortcuts(n).copy)) });
}

export function offerRackAccess() {
  showToast(t('panel.racks.accessToast'), ACCESS_TOAST_MS, 'error', {
    label: t('panel.action.grant'),
    onClick: grantAccessibility,
  });
}

export function rackFailure(err, n) {
  if (String(err) === 'raff/rack-empty') {
    showToast(emptyRackMessage(n), ACCESS_TOAST_MS, 'error');
    // Emptied somewhere the panel did not hear of: show it as it is.
    hooks.refresh();
  } else if (String(err) === 'raff/queue-full') {
    // The queue's limit is Rust's (`MAX_QUEUE`, 20); the rack is named here.
    showToast(
      t('panel.racks.queueFull', { rack: rackName(n), max: 20 }),
      PIN_TOAST_MS,
      'error'
    );
  } else if (String(err) === 'raff/needs-accessibility') {
    offerRackAccess();
  } else if (LOCKED_REFUSALS[String(err)]) {
    // A locked rack that cannot open here (المرحلة ١٣ب): said before the
    // panel moves, with «أفرغ», the one way out.
    showToast(LOCKED_REFUSALS[String(err)](n), ACCESS_TOAST_MS, 'error', {
      label: t('panel.action.emptyRack'),
      onClick: () => {
        api
          .clearRack(n)
          .then(() => hooks.refresh())
          .catch((clearErr) => showToast(errorMessage(clearErr), PIN_TOAST_MS, 'error'));
      },
    });
  } else if (String(err) === 'raff/locked-unavailable') {
    showToast(t('panel.racks.lockedUnavailable'), PIN_TOAST_MS, 'error');
  } else if (String(err) === 'raff/lock-failed') {
    showToast(t('panel.racks.lockFailed', { rack: rackName(n) }), PIN_TOAST_MS, 'error');
  } else if (RACK_FAILURES_AFTER_HIDING.has(String(err))) {
    // Failed after the panel went: the HUD says it (phase 11). Said here
    // too, it would be said twice — the second time by a hidden panel, and
    // «on the clipboard», which the engine has put back.
    diag('rack-paste:failed-after-hiding', err);
  } else {
    showToast(errorMessage(err), PIN_TOAST_MS, 'error');
  }
}

/** What a paste from a rack fails with once the panel has gone (phase 11);
 *  a locked rack's confirmation, declined or failed, is asked after it too. */
export const RACK_FAILURES_AFTER_HIDING = new Set([
  'raff/paste-failed',
  'raff/clipboard-off',
  'raff/locked-cancelled',
  'raff/locked-not-confirmed',
]);

/** A locked rack refused before the panel moves, in words with its name. */
export const LOCKED_REFUSALS = Object.freeze({
  'raff/locked-elsewhere': (n) => t('panel.racks.lockedElsewhere', { rack: rackName(n) }),
  'raff/locked-damaged': (n) => t('panel.racks.lockedDamaged', { rack: rackName(n) }),
});

/** «الصق من الرفّ ن»: a chip's click or the paste shortcut, through the
 *  engine. One paste at a time, the history's included (DS-001). */
export function pasteFromRack(n, plain) {
  const rack = racksInUse().find((candidate) => candidate.n === n);
  if (!rack || S.pasting) return;
  if (!rack.item) {
    showToast(emptyRackMessage(n), ACCESS_TOAST_MS, 'error');
    return;
  }
  if (S.state.axTrusted === false) {
    offerRackAccess();
    return;
  }
  S.pasting = true;
  Promise.resolve()
    .then(() => api.pasteFromRack(n, plain))
    .finally(() => {
      S.pasting = false;
    })
    .then((pasted) => {
      // Pasted: Rust hides the panel. `false` (phase 11, `5940967`): no app
      // to paste into — the panel was over رفّ itself, or the app in front
      // changed. Not «on the clipboard»: the engine puts the clipboard back.
      if (pasted === true) return;
      showToast(t('panel.racks.notPasted', { rack: rackName(n) }), ACCESS_TOAST_MS, 'error');
    })
    .catch((err) => rackFailure(err, n));
}

/** «ضع المحدَّد على الرفّ ن» (report §7.1): the copy shortcut with a row
 *  selected. It reads no clipboard, so a pause does not stop it (ت١٠٧). */
export function putSelectedOnRack(n) {
  const id = S.visible.some((item) => item.id === S.selectedId) ? S.selectedId : null;
  if (!id) {
    showToast(
      t('panel.racks.chooseFirst', { keys: isolate(hotkeyDisplay(rackShortcuts(n).copy)), rack: rackName(n) }),
      ACCESS_TOAST_MS
    );
    return;
  }
  putRowOnRack(n, id);
}

/** Puts row `id` on rack `n` — by its shortcut or by a drop — and says so. */
export function putRowOnRack(n, id) {
  api
    .putOnRack(n, id)
    .then(() => {
      showToast(t('panel.racks.put', { rack: rackName(n) }));
      glintRack(n);
    })
    .catch((err) => rackFailure(err, n));
}

// ─── A row dragged onto a folder (Sultan, 2026-12-02: «نعم، السحب») ────────
//
// The way with no shortcut to put a history row on a rack; his drawing wrote
// «اسحب عنصرًا هنا» on the empty one. Drawn with the mouse's own events, in
// this page alone: an HTML drag would write the row onto the system's drag
// pasteboard, for whatever it is dropped on. A press that moves past a few
// points drags; one that does not is the click it always was. While a row is
// dragged it is the selection, so every folder shows itself as a target and
// the key that would do the same. A drop on a folder puts the row there and
// is no click: WebKit sends the release's click to the row it began on.

export const ROW_DRAG_START = 6;

/** `{ id, x, y, ghost, over }` from a row's press; `ghost` once it moves. */
export let swallowClick = false;

/** Set when a drag is called off with the button perhaps still down. */
export let swallowNextRelease = false;

export function startRowDrag(drag) {
  const row = [...listEl.querySelectorAll('.row[data-id]')].find((el) => el.dataset.id === drag.id);
  const item = S.visible.find((candidate) => candidate.id === drag.id);
  if (!row || !item) return false;
  hoverIntent.cancel();
  if (S.previewWant?.mode === 'hover') requestPreview(null);
  setSelection(drag.id);
  const ghost = document.createElement('div');
  ghost.className = 'drag-ghost';
  ghost.setAttribute('aria-hidden', 'true');
  // As the row says it: text only, never markup.
  ghost.textContent = clipText(rackPreview(item).text, RACK_NAME_CHARS);
  if (!presenting()) sensitive(ghost);
  // Its own direction, so Latin words are cut at their end, not their start.
  ghost.dir = 'auto';
  document.body.append(ghost);
  drag.ghost = ghost;
  panelEl.classList.add('is-dragging-row');
  return true;
}

/** Over the pointer, and inside the panel: a copy cut off by the window's
 *  edge says less than one moved a little to stay whole. */
export const GHOST_MARGIN = 8;

export function moveRowDrag(drag, e) {
  const { offsetWidth: width, offsetHeight: height } = drag.ghost;
  const most = Math.max(GHOST_MARGIN, window.innerWidth - width - GHOST_MARGIN);
  const left = Math.min(Math.max(e.clientX - width / 2, GHOST_MARGIN), most);
  drag.ghost.style.left = `${Math.round(left)}px`;
  drag.ghost.style.top = `${Math.round(Math.max(e.clientY - height - GHOST_MARGIN, GHOST_MARGIN))}px`;
  const over = e.target?.closest?.('#rack-rail .rack-chip') ?? null;
  if (over === drag.over) return;
  drag.over?.classList.remove('is-drop');
  over?.classList.add('is-drop');
  drag.over = over;
}

export function endRowDrag(drag) {
  drag.ghost?.remove();
  drag.over?.classList.remove('is-drop');
  panelEl.classList.remove('is-dragging-row');
}

export function installRowDrag() {
  listEl.addEventListener('mousedown', (e) => {
    if (e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey) return;
    const row = e.target.closest?.('.row[data-id]');
    if (!row || e.target.closest('button') || racksInUse().length === 0) return;
    S.rowDrag = { id: row.dataset.id, x: e.clientX, y: e.clientY, ghost: null, over: null };
  });

  window.addEventListener('mousemove', (e) => {
    const drag = S.rowDrag;
    if (!drag) return;
    // No button down: the release happened where the page could not hear it
    // (another window, a system menu). The press is over, and so is the drag.
    if (e.buttons === 0) {
      cancelRowDrag();
      return;
    }
    if (!drag.ghost) {
      if (Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < ROW_DRAG_START) return;
      if (!startRowDrag(drag)) {
        S.rowDrag = null;
        return;
      }
    }
    e.preventDefault();
    moveRowDrag(drag, e);
  });

  // A new press is a press of its own: whatever a called-off drag left to
  // swallow was never released here, and must not take this one's click.
  window.addEventListener(
    'mousedown',
    () => {
      swallowNextRelease = false;
    },
    true
  );

  window.addEventListener(
    'mouseup',
    (e) => {
      // Only the button that pressed lets go of the row.
      if (e.button !== 0) return;
      if (swallowNextRelease) {
        swallowNextRelease = false;
        swallowThisClick();
      }
      const drag = S.rowDrag;
      S.rowDrag = null;
      if (!drag?.ghost) return;
      const chip = e.target?.closest?.('#rack-rail .rack-chip') ?? drag.over;
      endRowDrag(drag);
      swallowThisClick();
      if (chip) putRowOnRack(Number(chip.dataset.n), drag.id);
    },
    true
  );

  window.addEventListener(
    'click',
    (e) => {
      if (!swallowClick) return;
      swallowClick = false;
      e.preventDefault();
      e.stopPropagation();
    },
    true
  );
  window.addEventListener('blur', cancelRowDrag);
}

/** The click that follows this release is the drag's, wherever it lands. */
export function swallowThisClick() {
  swallowClick = true;
  setTimeout(() => {
    swallowClick = false;
  }, 0);
}

/** Esc, a lost focus, a hidden panel: the drag ends where it was, nothing put. */
export function cancelRowDrag() {
  const drag = S.rowDrag;
  S.rowDrag = null;
  if (!drag?.ghost) return false;
  endRowDrag(drag);
  // The button may still be down: its release's click is the drag's too,
  // or WebKit hands it to the row and pastes what was just called off.
  swallowNextRelease = true;
  return true;
}

/** A rack's shortcut, from the panel's keys or from Rust. `false` when there
 *  is no such rack in use, and nothing was done. */
export function handleRackKey(action, n) {
  if (!racksInUse().some((rack) => rack.n === n)) return false;
  if (action === 'copy') {
    // As the preview's keys: an item previewed by hover is the one meant.
    if (S.previewWant && S.previewWant.id !== S.selectedId) setSelection(S.previewWant.id);
    putSelectedOnRack(n);
  } else if (action === 'paste') {
    pasteFromRack(n, false);
  }
  return true;
}

export function installRackRail() {
  // 3.2: the queue's sheet follows what Rust announces, and «split into a
  // queue» joins the actions menu.
  installQueue();
  registerSplitAction();
  if (rackRailEl) {
    // A press on a chip leaves the focus in search, as a row's buttons do.
    rackRailEl.addEventListener('mousedown', (e) => {
      if (e.button === 0 && e.target.closest?.('button')) e.preventDefault();
    });
    rackRailEl.addEventListener('click', (e) => {
      if (e.target.closest?.('.rack-access')) {
        grantAccessibility();
        return;
      }
      const queueButton = e.target.closest?.('.rack-queue-btn');
      if (queueButton) {
        void openQueue(Number(queueButton.dataset.n));
        return;
      }
      const chip = e.target.closest?.('.rack-chip');
      if (chip) pasteFromRack(Number(chip.dataset.n), e.altKey);
    });
  }
}

// A rack's shortcut while the panel is up (phase 11 registers them): the
// panel is the key window, so a ⌘C sent now would copy from the panel itself.
// Rust leaves the deed to the panel instead, which knows the selected row.
// A held key is one press here too, as in `keydown` (DS-008): should Rust
// send one word per repeat, those that follow each other closely are one.
export const RACK_KEY_REPEAT_MS = 400;

export let lastRackKey = { key: '', at: 0 };

export function installRackShortcutEvent() {
  on('raff://rack-shortcut', (event) => {
    // Phase 11 names the deed `kind` (`hud.rs`, `Event::PanelKey`).
    const { kind: action, n } = event?.payload ?? {};
    if (!S.isShown) return;
    const key = `${action}:${n}`;
    const at = Date.now();
    const repeat = key === lastRackKey.key && at - lastRackKey.at < RACK_KEY_REPEAT_MS;
    lastRackKey = { key, at };
    if (!repeat) handleRackKey(action, Number(n));
  }).catch((err) => diag('listen:failed', err));
}
