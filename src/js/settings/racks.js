// «الرفوف» (المرحلة ١١، م-ر٢): the switch and the count, the permission they
// need, a card per rack, and what happens to the system clipboard around a
// rack (REPORT §٧.٣). What a rack holds is the user's: shown in its own
// direction, never translated — and a locked rack's never shown at all.

import { api } from '../store.js';
import { formatNumber, getLanguage, plural, t } from '../i18n.js';
import { MAX_RACKS, hotkeyDisplay, hotkeyRefusal, metaLine, rackShortcutList } from '../logic.js';
import { ACCESSIBILITY, ALERT, LOCK, createIcon } from '../icons.js';
import { masked, maskedWords, sensitive } from '../presentation/state.js';
import { appListManager } from './apps.js';
import {
  HOTKEY_ERRORS,
  askForAccessibility,
  el,
  hooks,
  isolate,
  racksOf,
  save,
  setChecked,
  setText,
  sharedRefusal,
  showDataStatus,
  state,
  withPatch,
  withRackKeys,
} from './core.js';

let rackList = null;
let racksCount = null;
/** Rack n's card and its parts, made once and kept: a reload redraws what
 *  they say, so a badge being recorded and a status being read stay. */
const rackCards = new Map();
/** What the racks hold, from the last `get_racks`; null when it failed. */
let rackItems = new Map();
/** Whether this Mac can hold a locked rack (`get_racks`, المرحلة ١٣ب): only
 *  then is «مقفل» offered. */
let rackLockedAvailable = false;
/** Rack shortcuts saved but not registered at launch, as `kind:n`. */
let rackShortcutsOff = new Set();

/** «الرفّ 2» / “Rack 2”: a rack's name, its number in 123 digits. */
export const rackName = (n) => {
  const racks = state.settings?.racks ?? {};
  const title = [rackLabelPart(racks.symbols, n), rackLabelPart(racks.names, n)].filter(Boolean).join(' ');
  return t('settings.racks.name', { n: title ? t('racks.label', { n: formatNumber(n), name: title }) : formatNumber(n) });
};

/** Rack `n`'s kind as saved: normal where none is. */
const rackKindOf = (n) => {
  const kind = racksOf(state.settings).kinds[n - 1];
  return RACK_KINDS.includes(kind) || kind === 'locked' ? kind : 'normal';
};
const RACK_KINDS = ['normal', 'queue', 'temporary', 'temporaryQueue'];
/** A kind's words: 3.2's own kind is in the racks' namespace. */
const kindWords = (kind) => t(kind === 'temporaryQueue' ? 'racks.settings.kind.temporaryQueue' : `settings.racks.kind.${kind}`);
const kindNoteWords = (kind) =>
  t(kind === 'temporaryQueue' ? 'racks.settings.kindNote.temporaryQueue' : `settings.racks.kindNote.${kind}`);
/** The longest name and symbol Rust keeps (`RACK_NAME_MAX`, `RACK_SYMBOL_MAX`),
 *  counted in characters as Rust counts them. */
export const RACK_NAME_MAX = 40;
export const RACK_SYMBOL_MAX = 8;
const chars = (text) => [...String(text ?? '')].length;
/** Rack `n`'s saved name or symbol (3.2), '' where it has none. */
const rackLabelPart = (list, n) => (typeof list?.[n - 1] === 'string' ? list[n - 1].trim() : '');
/** All nine racks' names (or symbols) as they stand, rack `n`'s replaced. */
export function labelsWith(list, n, value) {
  const next = Array.from({ length: MAX_RACKS }, (_, i) => rackLabelPart(list, i + 1));
  next[n - 1] = String(value ?? '').trim();
  return next.some(Boolean) ? next : [];
}
/** All nine racks' «كرّر الطابور» as they stand, rack `n`'s replaced. */
export function loopsWith(list, n, on) {
  const next = Array.from({ length: MAX_RACKS }, (_, i) => list?.[i] === true);
  next[n - 1] = on === true;
  return next.some(Boolean) ? next : [];
}
/** A locked rack that cannot open here: why, as Rust decides it (`sealState`). */
const LOCKED_AWAY = {
  otherDevice: 'settings.racks.lockedAway.otherDevice',
  damaged: 'settings.racks.lockedAway.damaged',
};
/** What the secret field's «اقفل» meets, in words. */
const SEAL_REFUSALS = {
  'raff/not-locked': 'settings.racks.seal.notLocked',
  'raff/secret-invalid': 'settings.racks.seal.invalid',
  'raff/locked-unavailable': 'settings.racks.seal.unavailable',
};
const TEMPORARY_CHOICES = [
  [2, 'settings.racks.temp.m2'],
  [10, 'settings.racks.temp.m10'],
  [30, 'settings.racks.temp.m30'],
  [60, 'settings.racks.temp.m60'],
];
const KIND_WORDS = {
  paste: { label: 'settings.racks.paste', action: 'settings.racks.pasteFrom' },
  copy: { label: 'settings.racks.copy', action: 'settings.racks.copyTo' },
};
const kindAction = (kind, n) => t(KIND_WORDS[kind].action, { rack: rackName(n) });

function rackCard(n) {
  if (rackCards.has(n)) return rackCards.get(n);
  const id = (part) => `rack-${n}-${part}`;
  const card = document.createElement('div');
  card.className = 'settings-rows rack-card';
  card.id = `rack-card-${n}`;
  card.setAttribute('role', 'listitem');
  card.setAttribute('aria-labelledby', id('title'));

  const head = document.createElement('div');
  head.className = 'row rack-head';
  const clear = document.createElement('button');
  clear.type = 'button';
  clear.className = 'push-btn';
  clear.id = id('clear');
  clear.disabled = true;
  clear.addEventListener('click', () => void emptyRack(n));
  const label = document.createElement('div');
  label.className = 'row-label';
  const title = document.createElement('span');
  title.className = 'label-title rack-title';
  title.id = id('title');
  const preview = document.createElement('span');
  preview.className = 'label-sub rack-preview';
  preview.id = id('preview');
  // The page's direction: the text inside takes its own (`.rack-text`), so a
  // link does not swap it with where it came from.
  label.append(title, preview);
  head.append(clear, label);

  const body = document.createElement('div');
  body.className = 'rack-body';
  const keys = document.createElement('div');
  keys.className = 'rack-keys';
  const badges = {};
  const keyNames = {};
  for (const kind of ['paste', 'copy']) {
    const group = document.createElement('div');
    group.className = 'rack-key';
    const name = document.createElement('span');
    name.className = 'rack-key-label';
    name.setAttribute('aria-hidden', 'true'); // the badge's own name says it
    const badge = document.createElement('button');
    badge.type = 'button';
    badge.className = 'hotkey-badge';
    badge.id = id(kind);
    badge.dataset.kind = kind;
    badge.setAttribute('aria-describedby', `${id('note')} ${id('status')}`);
    badge.addEventListener('click', () => startRackRecording(n, kind));
    badge.addEventListener('blur', () => {
      if (state.rackRecording?.badge === badge) hooks.stopRecording();
    });
    group.append(name, badge);
    keys.append(group);
    badges[kind] = badge;
    keyNames[kind] = name;
  }
  // The rack's kind, and a line about what it does (المرحلة ١٣).
  const kindGroup = document.createElement('div');
  kindGroup.className = 'rack-key rack-kind-field';
  const kindName = document.createElement('span');
  kindName.className = 'rack-key-label';
  kindName.setAttribute('aria-hidden', 'true'); // the list's own name says it
  const kindWrap = document.createElement('div');
  kindWrap.className = 'select-wrap';
  const kindSelect = document.createElement('select');
  kindSelect.className = 'select';
  kindSelect.id = id('kind');
  kindSelect.setAttribute('aria-describedby', id('kind-note'));
  for (const value of RACK_KINDS) {
    const option = document.createElement('option');
    option.value = value;
    kindSelect.append(option);
  }
  kindSelect.addEventListener('change', () => {
    const chosen = kindSelect.value;
    void save((current) => ({
      racks: {
        kinds: Array.from({ length: MAX_RACKS }, (_, i) =>
          i === n - 1 ? chosen : (racksOf(current).kinds[i] ?? 'normal')
        ),
      },
    }));
  });
  kindWrap.append(kindSelect);
  kindGroup.append(kindName, kindWrap);
  keys.append(kindGroup);
  // Its name and symbol (3.2): saved when the field is left or Return is
  // pressed; an empty name gives the number back.
  const labelFields = {};
  for (const which of ['name', 'symbol']) {
    const group = document.createElement('div');
    group.className = `rack-key rack-${which}-field`;
    const caption = document.createElement('span');
    caption.className = 'rack-key-label';
    caption.setAttribute('aria-hidden', 'true');
    const input = document.createElement('input');
    input.type = 'text';
    input.className = `text-input rack-${which}-input`;
    input.id = id(which);
    input.dir = 'auto';
    input.spellcheck = false;
    input.setAttribute('autocomplete', 'off');
    input.setAttribute('aria-describedby', `${id('name-hint')} ${id('status')}`);
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.isComposing) {
        e.preventDefault();
        void saveRackLabel(n, which);
      }
    });
    input.addEventListener('change', () => void saveRackLabel(n, which));
    group.append(caption, input);
    keys.append(group);
    labelFields[which] = { caption, input };
  }
  const nameHint = document.createElement('p');
  nameHint.className = 'rack-kind-note rack-name-hint';
  nameHint.id = id('name-hint');
  nameHint.dir = 'auto';
  // «كرّر الطابور» (3.2): a queue's own switch.
  const loopRow = document.createElement('div');
  loopRow.className = 'row rack-loop-row';
  loopRow.hidden = true;
  const loop = document.createElement('button');
  loop.type = 'button';
  loop.className = 'switch rack-loop';
  loop.id = id('loop');
  loop.setAttribute('role', 'switch');
  loop.setAttribute('aria-checked', 'false');
  loop.setAttribute('aria-labelledby', id('loop-label'));
  loop.setAttribute('aria-describedby', id('loop-sub'));
  const knob = document.createElement('span');
  knob.className = 'switch-knob';
  loop.append(knob);
  loop.addEventListener('click', () => {
    const on = loop.getAttribute('aria-checked') !== 'true';
    void save((current) => ({ racks: { loops: loopsWith(current?.racks?.loops, n, on) } }));
  });
  const loopLabel = document.createElement('div');
  loopLabel.className = 'row-label';
  const loopTitle = document.createElement('span');
  loopTitle.className = 'label-title';
  loopTitle.id = id('loop-label');
  loopTitle.dir = 'auto';
  const loopSub = document.createElement('span');
  loopSub.className = 'label-sub';
  loopSub.id = id('loop-sub');
  loopSub.dir = 'auto';
  loopLabel.append(loopTitle, loopSub);
  loopRow.append(loop, loopLabel);
  const kindNote = document.createElement('p');
  kindNote.className = 'rack-kind-note';
  kindNote.id = id('kind-note');
  kindNote.dir = 'auto';
  kindNote.hidden = true;
  // A locked rack's secret field (المرحلة ١٣ب): typed or pasted, sealed by
  // «اقفل», and gone from the field at once. Shown while the rack is locked.
  const secretRow = document.createElement('div');
  secretRow.className = 'rack-secret';
  secretRow.hidden = true;
  const secret = document.createElement('input');
  secret.type = 'password';
  secret.className = 'text-input rack-secret-input';
  secret.id = id('secret');
  secret.dir = 'auto';
  secret.spellcheck = false;
  secret.setAttribute('autocomplete', 'off');
  secret.setAttribute('aria-describedby', id('status'));
  const seal = document.createElement('button');
  seal.type = 'button';
  seal.className = 'push-btn';
  seal.id = id('seal');
  seal.disabled = true;
  secret.addEventListener('input', () => {
    seal.disabled = !secret.value;
  });
  secret.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.isComposing) {
      e.preventDefault();
      void sealSecret(n);
    }
  });
  seal.addEventListener('click', () => void sealSecret(n));
  secretRow.append(secret, seal);
  // Saved, and not taken at launch: why, in general, and the step.
  const note = document.createElement('p');
  note.className = 'rack-note';
  note.id = id('note');
  note.dir = 'auto';
  note.hidden = true;
  // What the last recording met: a refusal, a warning, «أُفرغ». Kept rendered
  // and emptied, as the window's other status lines are.
  const status = document.createElement('span');
  status.className = 'label-sub is-status rack-status';
  status.id = id('status');
  status.dir = 'auto';
  status.setAttribute('role', 'status');
  status.setAttribute('aria-live', 'polite');
  status.setAttribute('aria-atomic', 'true');
  body.append(keys, nameHint, kindNote, loopRow, secretRow, note, status);

  card.append(head, body);
  const parts = {
    card,
    clear,
    title,
    preview,
    note,
    status,
    badges,
    keyNames,
    kindName,
    kind: kindSelect,
    kindNote,
    labelFields,
    nameHint,
    loopRow,
    loop,
    loopTitle,
    loopSub,
    secretRow,
    secret,
    seal,
  };
  rackCards.set(n, parts);
  return parts;
}

/** The card's own words, in the language: written each draw, only where
 *  they changed. */
function labelRackCard(n, parts) {
  const name = rackName(n);
  setText(parts.title, name);
  setText(parts.clear, t('settings.racks.empty'));
  parts.clear.setAttribute('aria-label', t('settings.racks.emptyNamed', { rack: name }));
  for (const kind of ['paste', 'copy']) setText(parts.keyNames[kind], t(KIND_WORDS[kind].label));
  setText(parts.kindName, t('settings.racks.kind.label'));
  parts.kind.setAttribute('aria-label', t('settings.racks.kind.named', { rack: name }));
  for (const option of parts.kind.options) setText(option, kindWords(option.value));
  for (const which of ['name', 'symbol']) {
    const { caption, input } = parts.labelFields[which];
    setText(caption, t(`racks.settings.${which}`));
    input.setAttribute('aria-label', t(`racks.settings.${which}Named`, { rack: t('settings.racks.name', { n: formatNumber(n) }) }));
    input.setAttribute('placeholder', t(`racks.settings.${which}Placeholder`));
  }
  setText(parts.nameHint, t('racks.settings.nameHint'));
  setText(parts.loopTitle, t('racks.settings.loop'));
  setText(parts.loopSub, t('racks.settings.loopSub'));
  parts.loop.setAttribute('aria-label', t('racks.settings.loopNamed', { rack: name }));
  parts.secret.setAttribute('placeholder', t('settings.racks.secret.placeholder'));
  parts.secret.setAttribute('aria-label', t('settings.racks.secret.label', { rack: name }));
  setText(parts.seal, t('settings.racks.seal.button'));
  parts.seal.setAttribute('aria-label', t('settings.racks.seal.named', { rack: name }));
}

/** The badge shows what is saved — unless it is the one being recorded. */
function showRackKeys(n, kind) {
  const parts = rackCards.get(n);
  if (!parts) return;
  const badge = parts.badges[kind];
  const recordingThis = state.rackRecording?.badge === badge;
  const accel = rackShortcutList(racksOf(state.settings).shortcuts)[n - 1][kind];
  const shown = recordingThis ? t('settings.hotkey.recording') : hotkeyDisplay(accel);
  if (badge.textContent !== shown) badge.textContent = shown;
  badge.setAttribute('aria-label', `${kindAction(kind, n)}: ${shown}`);
  badge.classList.toggle('is-refused', !recordingThis && rackShortcutsOff.has(`${kind}:${n}`));
}

function showRackStatus(n, text, tone = null) {
  const status = rackCards.get(n)?.status;
  if (!status) return;
  status.classList.toggle('error', tone === 'error');
  status.classList.toggle('warning', tone === 'warning');
  if (status.textContent !== text) status.textContent = text;
}

function drawRackCard(n) {
  const parts = rackCard(n);
  labelRackCard(n, parts);
  showRackKeys(n, 'paste');
  showRackKeys(n, 'copy');

  const rack = rackItems?.get(n) ?? null;
  const item = rack?.item ?? null;
  const kind = rackKindOf(n);
  if (!rackItems) {
    parts.preview.replaceChildren(t('settings.racks.unreadableContent'));
  } else if (!item) {
    parts.preview.replaceChildren(t('settings.racks.emptyRack'));
  } else if (kind === 'locked') {
    // «••••» and a lock to the eye, «رفّ مقفل» to VoiceOver: never a
    // character of what it holds, nor where it came from.
    const dots = document.createElement('span');
    dots.className = 'rack-text';
    dots.setAttribute('aria-hidden', 'true');
    dots.textContent = '••••';
    const said = document.createElement('span');
    said.className = 'sr-only';
    said.textContent = t('settings.racks.lockedSaid');
    const away = LOCKED_AWAY[rack.sealState] ?? null;
    const meta = document.createElement('span');
    meta.className = away ? 'rack-meta rack-away' : 'rack-meta';
    meta.textContent = away ? t(away) : metaLine({ createdAt: item.placedAt, sourceApp: '' });
    parts.preview.replaceChildren(createIcon(LOCK, 'rack-lock'), dots, said, ' ', meta);
  } else {
    // «وضع العرض» (5.1): while the screen is shared, the kind in place of the
    // content and no source app; otherwise the content, marked for the
    // stylesheet so it hides the moment the mode turns on.
    const hide = masked();
    const text = document.createElement('span');
    text.className = hide ? 'rack-text is-masked' : 'rack-text';
    text.dir = 'auto';
    if (hide) {
      text.textContent = maskedWords(item.hasImage || item.kind === 'image' ? 'image' : 'text');
    } else {
      text.textContent = String(item.text ?? '').replace(/\s+/gu, ' ').trim(); // clip content → textContent
      sensitive(text);
    }
    const meta = document.createElement('span');
    meta.className = 'rack-meta';
    meta.textContent = metaLine({ createdAt: item.placedAt, sourceApp: hide ? '' : item.sourceApp ?? '' });
    if (!hide) sensitive(meta);
    parts.preview.replaceChildren(text, ' ', meta);
    // A queue's first, and how many follow it (المرحلة ١٣).
    if ((kind === 'queue' || kind === 'temporaryQueue') && rack.queued > 1) {
      const more = document.createElement('span');
      more.className = 'rack-meta';
      more.textContent = t('settings.racks.queued', { count: formatNumber(rack.queued) });
      parts.preview.append(' ', more);
    }
  }
  // «مقفل» only where this Mac can hold one — or where a rack already is.
  const lockedOption = parts.kind.querySelector('option[value="locked"]');
  if ((rackLockedAvailable || kind === 'locked') && !lockedOption) {
    const option = document.createElement('option');
    option.value = 'locked';
    option.textContent = t('settings.racks.kind.locked');
    parts.kind.append(option);
  } else if (!rackLockedAvailable && kind !== 'locked' && lockedOption) {
    lockedOption.remove();
  }
  if (parts.kind.value !== kind) parts.kind.value = kind;
  parts.secretRow.hidden = kind !== 'locked';
  if (kind !== 'locked' && parts.secret.value) {
    parts.secret.value = '';
    parts.seal.disabled = true;
  }
  const kindNote = kind === 'normal' ? '' : kindNoteWords(kind);
  // The name and symbol as saved, unless one is being typed.
  for (const which of ['name', 'symbol']) {
    const { input } = parts.labelFields[which];
    const value = rackLabelPart(state.settings?.racks?.[`${which}s`], n);
    if (input.ownerDocument.activeElement !== input && input.value !== value) input.value = value;
  }
  parts.loopRow.hidden = kind !== 'queue';
  parts.loop.setAttribute('aria-checked', String(state.settings?.racks?.loops?.[n - 1] === true));
  parts.kindNote.hidden = !kindNote;
  setText(parts.kindNote, kindNote);
  parts.clear.disabled = !item;

  const off = ['paste', 'copy'].filter((which) => rackShortcutsOff.has(`${which}:${n}`));
  parts.note.hidden = off.length === 0;
  let note = '';
  if (off.length === 2) {
    note = t('settings.racks.off.both');
  } else if (off.length === 1) {
    note = t('settings.racks.off.one', { kind: t(KIND_WORDS[off[0]].label) });
  }
  // Emptied when hidden: a description is read even from a hidden node.
  setText(parts.note, note);
  return parts;
}

/** Whether a rack in use is on ⌃⌥, VoiceOver's modifier (ت٩٤). */
function racksUseControlOption(racks) {
  const both = (accel) => {
    const mods = String(accel).split('+');
    return mods.includes('ctrl') && mods.includes('alt');
  };
  return rackShortcutList(racks.shortcuts)
    .slice(0, racks.count)
    .some((keys) => both(keys.copy) || both(keys.paste));
}

function renderRacksPermission(trusted) {
  setText(el('racks-permission-sub'), t(trusted ? 'settings.racks.ax.granted' : 'settings.racks.ax.missing'));
  el('racks-permission-action').hidden = trusted;
}

/**
 * What is on the racks, asked of Rust only while their page is the one shown:
 * every capture reloads this window, and a capture should cost one small read
 * (`settings-light-refresh`). Opening the page asks again.
 */
async function refreshRackItems(racks) {
  if (!racks.enabled || el('settings-panel-racks').hidden) return;
  try {
    const answer = await api.getRacks();
    rackItems = new Map((answer?.racks ?? []).map((rack) => [rack.n, rack]));
    rackLockedAvailable = answer?.lockedAvailable === true;
  } catch (err) {
    console.error('raff: reading the racks failed', err);
    rackItems = null;
  }
}

/** The count's choices are numbers the app makes: drawn in the language,
 *  again only when it changes. */
function drawCountChoices() {
  if (racksCount.dataset.lang === getLanguage()) return;
  racksCount.dataset.lang = getLanguage();
  racksCount.replaceChildren(
    ...Array.from({ length: MAX_RACKS }, (_, i) => {
      const option = document.createElement('option');
      option.value = String(i + 1);
      option.textContent = plural('core.count.racks', i + 1);
      return option;
    })
  );
}

/** Redraws «الرفوف» from the settings just read. */
export async function render(answer) {
  const racks = racksOf(state.settings);
  drawCountChoices();
  setChecked('racks-toggle', racks.enabled);
  racksCount.value = String(racks.count);
  // Off, the racks are only their switch and their count.
  for (const id of ['racks-permission', 'racks-cards', 'racks-clipboard', 'racks-note']) {
    el(id).hidden = !racks.enabled;
  }
  // Racks settings that did not read this launch (review of RA-002): said
  // whatever the racks' switch, since the defaults are what it shows.
  el('racks-unreadable').hidden = answer.unreadableRacks !== true;
  // ⌃⌥ is VoiceOver's modifier: the racks' own keys on it, and the chord and
  // the switcher (⌃⌥C, ⌃⌥V) while they are on (ت١٤٣(١)).
  const keysOnControlOption = racksUseControlOption(racks);
  const chordOn = racks.chord !== false;
  el('voiceover-warning').hidden = !(racks.enabled && answer.voiceOver === true && (keysOnControlOption || chordOn));
  el('voiceover-keys-text').hidden = !keysOnControlOption;
  el('voiceover-apply').hidden = !keysOnControlOption;
  el('voiceover-chord-text').hidden = !chordOn;
  renderRacksPermission(answer.axTrusted === true);
  setChecked('restore-toggle', racks.restoreClipboard);
  setChecked('announce-toggle', racks.announceNameOnly);
  setChecked('chord-toggle', racks.chord);
  setChecked('clear-on-restart-toggle', racks.clearOnRestart);
  renderTemporaryMinutes(racks);
  renderLockedConfirm(racks);
  noRestoreApps.render();

  const off = Array.isArray(answer.rackShortcutsOff) ? answer.rackShortcutsOff : [];
  rackShortcutsOff = new Set(off.map(({ kind, n }) => `${kind}:${n}`));
  renderChordOff(off);
  await refreshRackItems(racks);
  drawRackCards(racks);
}

/** ⌃⌥V or ⌃⌥C taken by a rack's own shortcut: the chord for that cannot work. */
function renderChordOff(off) {
  const lines = [];
  if (off.some((entry) => entry?.kind === 'chordPaste')) lines.push(['⌃⌥V', 'settings.racks.chordOff.paste']);
  if (off.some((entry) => entry?.kind === 'chordCopy')) lines.push(['⌃⌥C', 'settings.racks.chordOff.copy']);
  const note = el('chord-off');
  note.hidden = lines.length === 0;
  note.replaceChildren(
    ...lines.flatMap(([keys, rest], index) => {
      const bdi = document.createElement('bdi');
      bdi.textContent = keys;
      return [...(index ? [' '] : []), bdi, ` ${t(rest)}`];
    })
  );
}

/** The temporary racks' time: its row shows while a rack in use is one. */
function renderTemporaryMinutes(racks) {
  const row = el('racks-temp-row');
  const kinds = Array.from({ length: racks.count }, (_, i) => racks.kinds[i]);
  row.hidden = !kinds.includes('temporary') && !kinds.includes('temporaryQueue');
  const select = el('racks-temp-minutes');
  const known = TEMPORARY_CHOICES.map(([minutes, key]) => [minutes, t(key)]);
  const choices = TEMPORARY_CHOICES.some(([minutes]) => minutes === racks.temporaryMinutes)
    ? known
    : [...known, [racks.temporaryMinutes, plural('core.count.minutes', racks.temporaryMinutes)]];
  const wanted = choices.map(([minutes, label]) => `${minutes}|${label}`).join(',');
  if (select.dataset.choices !== wanted) {
    select.dataset.choices = wanted;
    select.replaceChildren(
      ...choices.map(([minutes, label]) => {
        const option = document.createElement('option');
        option.value = String(minutes);
        option.textContent = label;
        return option;
      })
    );
  }
  select.value = String(racks.temporaryMinutes);
}

/** «اطلب التأكيد قبل الفتح»: its row shows while a rack in use is locked. */
function renderLockedConfirm(racks) {
  el('locked-confirm-row').hidden = !Array.from({ length: racks.count }, (_, i) => racks.kinds[i]).includes(
    'locked'
  );
  if (!switchingLockedConfirm) setChecked('locked-confirm-toggle', racks.lockedConfirm);
}

/** Rack `n`'s name or symbol, from its field (3.2): trimmed, held to what
 *  Rust keeps, and saved; an empty one gives the number back. */
async function saveRackLabel(n, which) {
  const parts = rackCards.get(n);
  if (!parts) return;
  const input = parts.labelFields[which].input;
  const value = input.value.trim();
  const max = which === 'name' ? RACK_NAME_MAX : RACK_SYMBOL_MAX;
  if (chars(value) > max) {
    showRackStatus(n, t(which === 'name' ? 'racks.settings.nameTooLong' : 'racks.settings.symbolTooLong', { max }), 'error');
    return;
  }
  const field = `${which}s`;
  if (rackLabelPart(state.settings?.racks?.[field], n) === value) return;
  showRackStatus(n, '');
  await save((current) => ({ racks: { [field]: labelsWith(current?.racks?.[field], n, value) } }));
}

/** The secret field's text, sealed onto rack `n`. Out of the field before
 *  anything is asked, refused or not: the page keeps none of it. */
async function sealSecret(n) {
  const parts = rackCards.get(n);
  if (!parts || !parts.secret.value) return;
  const text = parts.secret.value;
  parts.secret.value = '';
  parts.seal.disabled = true;
  try {
    await api.sealOntoRack(n, text);
  } catch (err) {
    console.error('raff: sealing onto a rack failed');
    const refusal = SEAL_REFUSALS[String(err)];
    showRackStatus(n, refusal ? t(refusal) : t('settings.racks.seal.failed', { rack: rackName(n) }), 'error');
    return;
  }
  showRackStatus(n, t('settings.racks.seal.done', { rack: rackName(n) }));
}

/** «اطلب التأكيد قبل الفتح» changes through its own command: turning it off
 *  asks the owner, and a decline leaves it on. */
let switchingLockedConfirm = false;

async function switchLockedConfirm() {
  if (switchingLockedConfirm) return;
  const on = racksOf(state.settings).lockedConfirm;
  const status = el('locked-confirm-status');
  switchingLockedConfirm = true;
  status.classList.remove('error');
  status.textContent = on ? t('settings.racks.lockedConfirm.waiting') : '';
  try {
    await api.setLockedConfirm(!on);
    state.settings = withPatch(state.settings, { racks: { lockedConfirm: !on } });
    setChecked('locked-confirm-toggle', !on);
    status.textContent = '';
  } catch (err) {
    const code = String(err);
    status.classList.toggle('error', code !== 'raff/locked-cancelled');
    status.textContent =
      code === 'raff/locked-cancelled'
        ? t('settings.racks.lockedConfirm.cancelled')
        : code === 'raff/locked-not-confirmed'
          ? t('settings.racks.lockedConfirm.notConfirmed')
          : t('settings.racks.lockedConfirm.failed');
    setChecked('locked-confirm-toggle', on);
  } finally {
    switchingLockedConfirm = false;
  }
}

/** «الرفوف» opened: what is on them now. */
async function showRackContents() {
  const racks = racksOf(state.settings);
  await refreshRackItems(racks);
  drawRackCards(racks);
}

/** Presentation mode turned: every card again, masked or not. */
export function redrawRackCards() {
  drawRackCards();
}

function drawRackCards(racks = racksOf(state.settings)) {
  for (const [n, parts] of rackCards) {
    if (n > racks.count) {
      if (state.rackRecording?.n === n) hooks.stopRecording();
      parts.card.remove();
      rackCards.delete(n);
    }
  }
  for (let n = 1; n <= racks.count; n += 1) {
    const parts = drawRackCard(n);
    if (parts.card.parentElement !== rackList || rackList.children[n - 1] !== parts.card) {
      rackList.insertBefore(parts.card, rackList.children[n - 1] ?? null);
    }
  }
}

// ─── Recording a rack's shortcut ──────────────────────────────────────────

function startRackRecording(n, kind) {
  const badge = rackCards.get(n)?.badges[kind];
  if (!badge) return;
  hooks.stopRecording();
  state.rackRecording = { badge, n, kind };
  badge.classList.add('recording');
  showRackKeys(n, kind);
  showRackStatus(n, ''); // a reason from the last try no longer applies
  badge.focus({ preventScroll: true });
}

/** Where a duplicate's other half lives, as the refusal names it. */
function takenBy(target) {
  if (target?.kind === 'panel') return t('settings.racks.taken.panel');
  if (target?.kind === 'chordPaste') return t('settings.racks.taken.chordPaste');
  if (target?.kind === 'chordCopy') return t('settings.racks.taken.chordCopy');
  if (target?.kind === 'copy' || target?.kind === 'paste') {
    return t('settings.racks.taken.rack', { action: kindAction(target.kind, target.n) });
  }
  return t('settings.racks.taken.other');
}

const REFUSALS = new Set(['duplicate', 'noModifier', 'reserved', 'system']);

/** A refusal `check_hotkey` returned, in words: why, then the step. */
function refusalWords(issue, accel) {
  const keys = isolate(accel);
  switch (issue.kind) {
    case 'duplicate':
      return t('settings.racks.refused.duplicate', { keys, where: takenBy(issue.with) });
    case 'noModifier':
      return t(HOTKEY_ERRORS['raff/hotkey-needs-modifier']);
    case 'reserved':
      return sharedRefusal(accel);
    default:
      return t('settings.racks.refused.system', { keys });
  }
}

/** What a common app or macOS does with a shortcut (`hotkeys::known_app`).
 *  `system`: macOS may take it first; `one`: one app has it. */
const KNOWN_APPS = {
  'safari-history': { one: true },
  underline: {},
  bold: {},
  italic: {},
  'tab-switching': {},
  screenshot: { system: true },
  'screenshot-to-clipboard': { system: true },
};

/** A warning `check_hotkey` returned, as a sentence; the shortcut is saved. */
function warningWords(issue, accel) {
  const keys = isolate(accel);
  if (issue.kind === 'optionOnly') return t('settings.racks.warning.optionOnly', { keys });
  if (issue.kind === 'voiceOver') return t('settings.racks.warning.voiceOver');
  if (issue.kind === 'knownApp') {
    const known = KNOWN_APPS[issue.app];
    if (!known) return t('settings.racks.warning.commonApp', { keys });
    const use = t(`settings.racks.known.${issue.app}`);
    if (known.system) return t('settings.racks.warning.system', { keys, use });
    return t(known.one ? 'settings.racks.warning.oneApp' : 'settings.racks.warning.manyApps', { keys, use });
  }
  return null;
}

/** What `update_settings` said when it refused a rack's shortcut. */
function rackSaveError(err, accel) {
  const keys = isolate(accel);
  switch (String(err)) {
    case 'raff/hotkey-taken':
      return t('settings.racks.saveError.taken', { keys });
    case 'raff/hotkey-needs-modifier':
      return t(HOTKEY_ERRORS['raff/hotkey-needs-modifier']);
    case 'raff/hotkey-shared':
      return sharedRefusal(accel);
    case 'raff/hotkey-unavailable':
      return t('settings.racks.saveError.unavailable', { keys });
    case 'raff/racks-off':
      return t('settings.racks.saveError.racksOff');
    case 'raff/no-such-rack':
      return t('settings.racks.saveError.noSuchRack');
    default:
      return t('settings.hotkey.error.saveFailed');
  }
}

/**
 * A rack's new shortcut: refused here as the panel's would be, then asked of
 * Rust (`check_hotkey`), which knows the other shortcuts, the system's and
 * the common apps'. A refusal is said and nothing saved; a warning is said
 * and the shortcut saved with it, as all nine — Rust takes the whole list.
 */
async function recordRackShortcut({ n, kind }, accel) {
  const saved = rackShortcutList(racksOf(state.settings).shortcuts)[n - 1][kind];
  if (accel === saved) return;
  const refusal = hotkeyRefusal(accel);
  if (refusal === 'needs-modifier') {
    showRackStatus(n, t(HOTKEY_ERRORS['raff/hotkey-needs-modifier']), 'error');
    return;
  }
  if (refusal === 'shared') {
    showRackStatus(n, sharedRefusal(accel), 'error');
    return;
  }

  let issues;
  try {
    issues = await api.checkHotkey(accel, { kind, n });
  } catch (err) {
    console.error('raff: checking a rack shortcut failed', err);
    showRackStatus(n, rackSaveError(err, accel), 'error');
    return;
  }
  issues = Array.isArray(issues) ? issues : [];
  const refused = issues.find((issue) => REFUSALS.has(issue.kind));
  if (refused) {
    showRackStatus(n, refusalWords(refused, accel), 'error');
    return;
  }

  let failure = null;
  const ok = await save(
    (current) => ({ racks: { shortcuts: withRackKeys(current, n, { [kind]: accel }) } }),
    (err) => {
      failure = err;
      return true;
    }
  );
  if (!ok) {
    showRackStatus(n, rackSaveError(failure, accel), 'error');
    return;
  }
  const warnings = issues.map((issue) => warningWords(issue, accel)).filter(Boolean);
  if (warnings.length > 0) showRackStatus(n, t('settings.racks.savedWith', { warnings: warnings.join(' ') }), 'warning');
  else showRackStatus(n, '');
}

async function emptyRack(n) {
  const parts = rackCards.get(n);
  if (!parts) return;
  const hadFocus = document.activeElement === parts.clear;
  parts.clear.disabled = true;
  try {
    await api.clearRack(n);
  } catch (err) {
    console.error('raff: emptying a rack failed', err);
    showRackStatus(n, t('settings.racks.emptyFailed', { rack: rackName(n) }), 'error');
    parts.clear.disabled = false;
    return;
  }
  // `raff://changed` follows; the card says it now rather than wait for it.
  rackItems?.delete(n);
  drawRackCards();
  showRackStatus(n, t('settings.racks.emptied', { rack: rackName(n) }));
  // The button is disabled with nothing left on the rack: the keyboard stays
  // on the card instead of falling to the page.
  if (hadFocus) parts.badges.paste.focus();
}

let noRestoreApps = null;
let applyingVoiceOverKeys = false;

/** Wires «الرفوف» in a new window: nothing kept from one before it. */
export function mount() {
  // 3.2: the card's name, symbol and repeat rows are styled with the racks'
  // own sheet.
  if (!document.getElementById('racks-css')) {
    const link = document.createElement('link');
    link.id = 'racks-css';
    link.rel = 'stylesheet';
    link.href = 'css/racks.css';
    document.head.append(link);
  }
  rackList = el('rack-list');
  racksCount = el('racks-count');
  rackCards.clear();
  rackItems = new Map();
  rackLockedAvailable = false;
  rackShortcutsOff = new Set();
  switchingLockedConfirm = false;
  applyingVoiceOverKeys = false;
  hooks.showRackKeys = showRackKeys;
  hooks.showRacks = showRackContents;
  hooks.recordRack = recordRackShortcut;


  el('locked-confirm-toggle').addEventListener('click', () => void switchLockedConfirm());
  el('racks-toggle').addEventListener('click', () =>
    save((current) => ({ racks: { enabled: !racksOf(current).enabled } }))
  );
  racksCount.addEventListener('change', (e) => save({ racks: { count: Number(e.target.value) } }));
  el('restore-toggle').addEventListener('click', () =>
    save((current) => ({ racks: { restoreClipboard: !racksOf(current).restoreClipboard } }))
  );
  el('announce-toggle').addEventListener('click', () =>
    save((current) => ({ racks: { announceNameOnly: !racksOf(current).announceNameOnly } }))
  );
  el('chord-toggle').addEventListener('click', () =>
    save((current) => ({ racks: { chord: !racksOf(current).chord } }))
  );
  el('clear-on-restart-toggle').addEventListener('click', () =>
    save((current) => ({ racks: { clearOnRestart: !racksOf(current).clearOnRestart } }))
  );
  el('racks-temp-minutes').addEventListener('change', (e) =>
    save({ racks: { temporaryMinutes: Number(e.target.value) } })
  );
  el('racks-permission-action').addEventListener('click', askForAccessibility);
  el('voiceover-warning-icon').replaceChildren(createIcon(ACCESSIBILITY));
  el('racks-unreadable-icon').replaceChildren(createIcon(ALERT));

  // In these the rack's content stays on the clipboard after a paste (ت١١٠).
  noRestoreApps = appListManager({
    ids: {
      toggle: 'manage-no-restore',
      manager: 'no-restore-manager',
      list: 'no-restore-list',
      picker: 'no-restore-running',
      addRow: 'no-restore-add',
      add: 'add-no-restore',
      runningError: 'no-restore-running-error',
      retry: 'retry-no-restore-running',
      manual: 'no-restore-bundle',
      manualAdd: 'add-no-restore-manual',
      manualError: 'no-restore-manual-error',
      manualErrorText: 'no-restore-manual-error-text',
    },
    read: (from) => racksOf(from).noRestoreApps,
    patch: (next) => ({ racks: { noRestoreApps: next } }),
    words: {
      show: 'settings.racks.noRestore.show',
      hide: 'settings.racks.noRestore.hide',
      already: 'settings.racks.noRestore.already',
      example: 'com.microsoft.Excel',
    },
  });

  // «استعمل ⌥⌘»: ⌥⌘N pastes and ⌥⇧⌘N copies, for the racks in use (ت٩٩); the
  // others keep theirs. One save: all of them change, or none.
  el('voiceover-apply').addEventListener('click', async () => {
    if (applyingVoiceOverKeys) return;
    applyingVoiceOverKeys = true;
    const status = el('voiceover-status');
    let failure = null;
    try {
      const ok = await save(
        (current) => {
          const racks = racksOf(current);
          const shortcuts = rackShortcutList(racks.shortcuts);
          for (let n = 1; n <= racks.count; n += 1) {
            shortcuts[n - 1] = { copy: `alt+shift+super+${n}`, paste: `alt+super+${n}` };
          }
          return { racks: { shortcuts } };
        },
        (err) => {
          failure = err;
          return true;
        }
      );
      if (!ok) {
        status.classList.add('error');
        status.textContent =
          String(failure) === 'raff/hotkey-taken'
            ? t('settings.racks.voiceOver.taken')
            : String(failure) === 'raff/hotkey-unavailable'
              ? t('settings.racks.voiceOver.unavailable')
              : t('settings.racks.voiceOver.failed');
        return;
      }
      status.classList.remove('error');
      status.textContent = '';
      showDataStatus(t('settings.racks.voiceOver.done'), { duration: 6000 });
      // The warning goes with the keys it warned about; the keyboard moves to
      // the first card, which shows the new ones.
      rackCards.get(1)?.badges.paste.focus();
    } finally {
      applyingVoiceOverKeys = false;
    }
  });
}
