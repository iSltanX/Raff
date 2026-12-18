// «عام»: opening at login, the panel's hotkey, the appearance, and the
// language (`language.js` draws that row).

import { t } from '../i18n.js';
import { hotkeyDisplay, hotkeyFromEvent, hotkeyRefusal } from '../logic.js';
import { KEYBOARD, createIcon } from '../icons.js';
import {
  HOTKEY_ERRORS,
  arrowIndex,
  el,
  hooks,
  isolate,
  save,
  setChecked,
  sharedRefusal,
  showDataStatus,
  state,
} from './core.js';
import { openTab } from './tabs.js';

let hotkeyChip = null;
let hotkeySub = null;
let appearanceTabs = [];

// ─── The hotkey — Hotkey-Badge (2:8030) ───────────────────────────────────

let hotkeyErrorTimer = null;
let staleHotkeyShown = false;

/** The line under the badge back to its hint — written only if it changed,
 *  since it is a live region and the same words would be read again. */
function showHotkeyHint() {
  clearTimeout(hotkeyErrorTimer);
  hotkeySub.classList.remove('error');
  const hint = t('settings.hotkey.hint');
  if (hotkeySub.textContent !== hint) hotkeySub.textContent = hint;
}

/** Says why a hotkey was refused instead of silently reverting the badge. */
function flashHotkeyError(message) {
  hotkeySub.textContent = message;
  hotkeySub.classList.add('error');
  clearTimeout(hotkeyErrorTimer);
  hotkeyErrorTimer = setTimeout(() => {
    showHotkeyHint();
    void hooks.load().catch((err) => {
      console.error('raff: hotkey error re-sync failed', err);
      showDataStatus(t('settings.status.syncFailed'), { error: true, duration: 7000 });
    });
  }, 4000);
}

/**
 * Says when the saved hotkey is one رفّ now refuses, and returns whether it
 * is. It still works, and still takes that command from every app; it is not
 * changed here, and the backend only checks a hotkey that changes, so every
 * other setting keeps saving (ت٢٢، ت٣١).
 */
function renderHotkeyWarning(accel) {
  const box = el('hotkey-warning');
  const refusal = hotkeyRefusal(accel);
  box.hidden = !refusal;
  hotkeyChip.classList.toggle('is-refused', Boolean(refusal));
  if (!refusal) return false;
  const keys = isolate(accel);
  const use = hooks.sharedUse(accel);
  let why = t('settings.hotkey.stale.noModifier', { keys });
  if (refusal === 'shared') {
    why = use
      ? t('settings.hotkey.stale.sharedUse', { keys, use })
      : t('settings.hotkey.stale.everyApp', { keys });
  }
  const text = t('settings.hotkey.stale.line', { why });
  const line = el('hotkey-warning-text');
  if (line.textContent !== text) line.textContent = text;
  return true;
}

export function stopRecording() {
  if (state.recording) {
    state.recording = false;
    hotkeyChip.classList.remove('recording');
    hotkeyChip.textContent = hotkeyDisplay(state.settings.hotkey);
  }
  if (state.rackRecording) {
    const { badge, n, kind } = state.rackRecording;
    state.rackRecording = null;
    badge.classList.remove('recording');
    hooks.showRackKeys(n, kind);
  }
}

// ─── المظهر — Segments-Container (2:8018) ─────────────────────────────────
// Three tabs over two settings: «تلقائي» is followSystem, the other two are an
// explicit appearance with followSystem off.

function renderAppearance(settings) {
  const active = settings.followSystem ? 'auto' : settings.appearance;
  for (const tab of appearanceTabs) {
    const on = tab.dataset.appearance === active;
    tab.classList.toggle('is-active', on);
    tab.setAttribute('aria-checked', String(on));
    tab.tabIndex = on ? 0 : -1;
  }
}

/** Wires «عام» in a new window. */
export function mount() {
  hotkeyChip = el('hotkey-chip');
  hotkeySub = el('hotkey-sub');
  staleHotkeyShown = false;
  clearTimeout(hotkeyErrorTimer);
  hooks.hotkeyError = flashHotkeyError;
  hooks.stopRecording = stopRecording;

  el('launch-toggle').addEventListener('click', () =>
    save((current) => ({ launchAtLogin: !current.launchAtLogin }))
  );
  el('hotkey-warning-icon').replaceChildren(createIcon(KEYBOARD));
  el('hotkey-warning-action').addEventListener('click', () => hotkeyChip.click());

  // While it records, the window takes every key press. So recording lasts
  // only while the badge is what the user is working with: focus moving on,
  // a click anywhere else, another tab, or the window going behind another all
  // end it — left running, it took the keys from every field, and ⌘V pressed
  // to paste became the global shortcut (live UI audit, issue 1). The racks'
  // badges record the same way, one badge at a time.
  hotkeyChip.addEventListener('click', () => {
    stopRecording();
    state.recording = true;
    hotkeyChip.classList.add('recording');
    hotkeyChip.textContent = t('settings.hotkey.recording');
    showHotkeyHint(); // a reason from the last try no longer applies
    hotkeyChip.focus({ preventScroll: true });
  });
  hotkeyChip.addEventListener('blur', () => stopRecording());
  document.addEventListener(
    'mousedown',
    (e) => {
      if (state.recording && !hotkeyChip.contains(e.target)) stopRecording();
      if (state.rackRecording && !state.rackRecording.badge.contains(e.target)) stopRecording();
    },
    true
  );
  window.addEventListener('blur', () => stopRecording());

  window.addEventListener(
    'keydown',
    (e) => {
      if (!state.recording && !state.rackRecording) return;
      e.preventDefault();
      e.stopPropagation();
      if (e.key === 'Escape') {
        stopRecording();
        return;
      }
      const accel = hotkeyFromEvent(e);
      if (!accel) return; // modifier-only press — keep waiting
      const rack = state.rackRecording;
      stopRecording();
      if (rack) {
        void hooks.recordRack(rack, accel);
        return;
      }
      const refusal = hotkeyRefusal(accel);
      if (refusal === 'needs-modifier') {
        flashHotkeyError(t(HOTKEY_ERRORS['raff/hotkey-needs-modifier']));
      } else if (refusal === 'shared') {
        flashHotkeyError(sharedRefusal(accel));
      } else {
        save({ hotkey: accel });
      }
    },
    true
  );

  // Three tabs over two settings: «تلقائي» is followSystem, the other two
  // are an explicit appearance with followSystem off.
  const appearanceGroup = el('appearance-segments');
  appearanceTabs = [...appearanceGroup.querySelectorAll('.seg-tab')];
  for (const tab of appearanceTabs) {
    tab.addEventListener('click', () => {
      const choice = tab.dataset.appearance;
      void save(choice === 'auto' ? { followSystem: true } : { followSystem: false, appearance: choice });
    });
  }

  appearanceGroup.addEventListener('keydown', (event) => {
    const index = appearanceTabs.indexOf(event.target.closest?.('[role="radio"]'));
    if (index < 0) return;
    const nextIndex = arrowIndex(event.key, index, appearanceTabs.length);
    if (nextIndex === null) return;
    event.preventDefault();
    const next = appearanceTabs[nextIndex];
    next.focus();
    next.click();
  });
}

/** Redraws «عام» from the settings just read. */
export function render(state_) {
  const { settings } = state;
  // Every capture reloads these: a badge still recording and a reason still
  // being shown keep what they say.
  if (!state.recording) hotkeyChip.textContent = hotkeyDisplay(settings.hotkey);
  if (!hotkeySub.classList.contains('error')) showHotkeyHint();
  // A hotkey saved before its kind was refused: said once, opened to, and
  // left for the user to change (ت٣١).
  const stale = renderHotkeyWarning(settings.hotkey);
  if (stale && !staleHotkeyShown && !state_.unreadableSettings) {
    staleHotkeyShown = true;
    openTab('general');
  }
  setChecked('launch-toggle', settings.launchAtLogin);
  renderAppearance(settings);
}
