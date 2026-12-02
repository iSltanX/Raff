// Settings window: reads the store, writes back only the fields that change.
//
// Figma «07 — Product UI · Settings» (268:8, 269:343): a compact macOS
// preferences toolbar, one page at a time, grouped cards.

import { api, on } from './store.js';
import {
  MAX_RACKS,
  arabicCount,
  arabicDigits,
  metaLine,
  hotkeyDisplay,
  hotkeyFromEvent,
  hotkeyRefusal,
  rackShortcutList,
  racksEmptiedLine,
  settingsFromBackup,
} from './logic.js';
import { ACCESSIBILITY, ALERT, CAPTURE_OFF, CLEAR, KEYBOARD, LOCK, PAUSE, createIcon } from './icons.js';

// The native WKWebView menu is English ("Reload") — never shown in Raff.
window.addEventListener('contextmenu', (e) => e.preventDefault());

let settings = null;
/** The hotkey badge is waiting for a combination (see the recorder below). */
let recording = false;
/** A rack's badge waiting for a combination: `{ badge, n, kind }`, or null.
 *  One recorder at a time, the panel's or a rack's. */
let rackRecording = null;

/** «الرفوف» as Settings holds them, with Rust's defaults for anything a
 *  store from before them does not have (`RackSettings::default`). */
function racksOf(from) {
  const racks = from?.racks ?? {};
  return {
    enabled: racks.enabled ?? true,
    count: racks.count ?? 3,
    shortcuts: racks.shortcuts ?? [],
    restoreClipboard: racks.restoreClipboard ?? true,
    noRestoreApps: racks.noRestoreApps ?? [],
    announceNameOnly: racks.announceNameOnly ?? false,
    chord: racks.chord ?? true,
    clearOnRestart: racks.clearOnRestart ?? false,
    kinds: Array.isArray(racks.kinds) ? racks.kinds : [],
    temporaryMinutes: racks.temporaryMinutes ?? 10,
    lockedConfirm: racks.lockedConfirm ?? true,
  };
}

/** Settings with a saved patch laid over them. `racks` is patched field by
 *  field, as Rust does (`RackPatch`). */
function withPatch(current, patch) {
  const next = { ...current, ...patch };
  if (patch.racks) next.racks = { ...racksOf(current), ...patch.racks };
  return next;
}

/** All nine racks' shortcuts as they stand, rack `n`'s replaced by `keys`
 *  (`{ copy }`, `{ paste }` or both). Rust takes the whole list. */
function withRackKeys(from, n, keys) {
  const list = rackShortcutList(racksOf(from).shortcuts);
  list[n - 1] = { ...list[n - 1], ...keys };
  return list;
}

/** Keys for a line of Arabic: isolated, so ⌘ and the digits keep their order. */
const isolate = (accel) => `\u2066${hotkeyDisplay(accel)}\u2069`;

const el = (id) => document.getElementById(id);
const hotkeyChip = el('hotkey-chip');
const hotkeySub = el('hotkey-sub');
const settingsWindow = el('settings-window');
const settingsBody = el('settings-body');
const settingsLoadState = el('settings-load-state');
const settingsLoadMessage = el('settings-load-message');
const settingsLoadRetry = el('settings-load-retry');
const clearHistoryBtn = el('clear-history');
const dataStatus = el('data-status');

/** The resting sub-line under the hotkey row; also what a flashed error
 *  reverts to once it clears. */
const HOTKEY_HINT = 'انقر على الاختصار ثم اضغط التركيبة الجديدة';

// ─── Preferences toolbar ─────────────────────────────────────────────────

const tablist = el('settings-tabs');
const settingsTabs = [...tablist.querySelectorAll('[role="tab"]')];
const settingsPanels = settingsTabs.map((tab) => el(tab.getAttribute('aria-controls')));
const ACTIVE_TAB_KEY = 'raff.settings.active-tab';

function rememberedTabId() {
  try {
    return window.localStorage.getItem(ACTIVE_TAB_KEY);
  } catch {
    return null;
  }
}

function rememberTabId(id) {
  try {
    window.localStorage.setItem(ACTIVE_TAB_KEY, id);
  } catch {
    // A private WKWebView may deny storage. Tab navigation still works.
  }
}

function activateSettingsTab(tab, { focus = false } = {}) {
  if (!settingsTabs.includes(tab)) return;

  for (let index = 0; index < settingsTabs.length; index += 1) {
    const candidate = settingsTabs[index];
    const active = candidate === tab;
    candidate.classList.toggle('is-active', active);
    candidate.setAttribute('aria-selected', String(active));
    candidate.tabIndex = active ? 0 : -1;
    settingsPanels[index].hidden = !active;
  }

  rememberTabId(tab.id);
  stopRecording();
  if (focus) tab.focus();
  // Before the first load there is nothing to draw the racks from.
  if (tab.id === 'settings-tab-racks' && settings) {
    void showRackContents().catch((err) => console.error('raff: showing the racks failed', err));
  }
}

for (const tab of settingsTabs) {
  tab.addEventListener('click', () => activateSettingsTab(tab));
}

tablist.addEventListener('keydown', (event) => {
  const current = event.target.closest?.('[role="tab"]');
  const index = settingsTabs.indexOf(current);
  if (index < 0) return;

  let nextIndex = null;
  // The toolbar is RTL: ArrowLeft follows the visible sequence from عام toward
  // حول, while ArrowRight moves back toward the right edge.
  if (event.key === 'ArrowLeft') nextIndex = (index + 1) % settingsTabs.length;
  else if (event.key === 'ArrowRight') nextIndex = (index - 1 + settingsTabs.length) % settingsTabs.length;
  else if (event.key === 'Home') nextIndex = 0;
  else if (event.key === 'End') nextIndex = settingsTabs.length - 1;

  if (nextIndex === null) return;
  event.preventDefault();
  activateSettingsTab(settingsTabs[nextIndex], { focus: true });
});

// A tab that is gone, and the one that holds what it held: «التعلّم»'s rows
// are at the end of «الالتقاط» since «الرفوف» took its place (ت١٠٨).
const MOVED_TABS = { 'settings-tab-learning': 'settings-tab-capture' };
const lastTabId = rememberedTabId();
const initialTab =
  settingsTabs.find((tab) => tab.id === (MOVED_TABS[lastTabId] ?? lastTabId)) ?? settingsTabs[0];
activateSettingsTab(initialTab);

// ─── Window actions ───────────────────────────────────────────────────────
// The red traffic light and «تم» both close the window. Settings are saved as
// they change, so closing is never a commit point — there is nothing to lose.

function closeWindow() {
  const nativeWindow = window.__TAURI__?.window;
  if (!nativeWindow) return; // outside Tauri (design review) there is no window
  nativeWindow
    .getCurrentWindow()
    .close()
    .catch((err) => console.error('raff: closing the settings window failed', err));
}

el('window-close').addEventListener('click', closeWindow);
el('done-btn').addEventListener('click', closeWindow);
el('open-about').addEventListener('click', () => api.openAbout());
el('settings-repo').addEventListener('click', () => api.openRepository().catch(() => {}));
el('settings-privacy-policy').addEventListener('click', () => api.openPrivacyPolicy().catch(() => {}));
el('settings-report').addEventListener('click', () => api.openReport().catch(() => {}));

// «نسخ» puts the diagnostics JSON on the clipboard through Rust (which skips
// its own write, so رفّ does not capture it). Nothing is sent. The row's own
// line says what happened, then goes back to saying what is included.
const diagnosticsBtn = el('settings-diagnostics');
const diagnosticsSub = el('settings-diagnostics-sub');
const diagnosticsStatus = el('settings-diagnostics-status');
let diagnosticsTimer = null;

let copyingDiagnostics = false;

// The status line stays rendered (a live region unhidden and filled in one
// tick is often missed); the description steps aside while it speaks.
function showDiagnosticsStatus(text, { error = false } = {}) {
  window.clearTimeout(diagnosticsTimer);
  diagnosticsSub.hidden = Boolean(text);
  diagnosticsStatus.textContent = text;
  diagnosticsStatus.classList.toggle('error', error);
}

diagnosticsBtn.addEventListener('click', async () => {
  // A guard, not `disabled`: disabling the focused button would drop focus.
  if (copyingDiagnostics) return;
  copyingDiagnostics = true;
  try {
    await api.diagnosticsCopy();
    showDiagnosticsStatus('نُسخت معلومات التشخيص — الصقها حيث تشاء.');
  } catch (err) {
    console.error('raff: copying diagnostics failed', err);
    showDiagnosticsStatus('تعذّر النسخ. حاول مرة أخرى.', { error: true });
  } finally {
    copyingDiagnostics = false;
    diagnosticsTimer = window.setTimeout(() => showDiagnosticsStatus(''), 4000);
  }
});

// ─── Load / sync ──────────────────────────────────────────────────────────

let unreadableSettingsShown = false;
let staleHotkeyShown = false;

async function load() {
  const state = await api.getSettings();
  settings = state.settings;

  const version = state?.version;
  el('settings-version').textContent = version
    ? `الإصدار \u2066${version}\u2069` // as the About window (Figma 269:593)
    : '';

  // Every capture reloads these: a badge still recording and a reason still
  // being shown keep what they say.
  if (!recording) hotkeyChip.textContent = hotkeyDisplay(settings.hotkey);
  if (!hotkeySub.classList.contains('error')) showHotkeyHint();
  // A hotkey saved before its kind was refused: said once, opened to, and
  // left for the user to change (ت٣١).
  const stale = renderHotkeyWarning(settings.hotkey);
  if (stale && !staleHotkeyShown && !state.unreadableSettings) {
    staleHotkeyShown = true;
    activateSettingsTab(el('settings-tab-general'));
  }
  setChecked('launch-toggle', settings.launchAtLogin);
  setChecked('capture-toggle', settings.captureEnabled);
  // The switch is the request; this row is the outcome — the same status, in
  // the same words, as the panel strip and the menu bar.
  renderCaptureStatus(state);
  // That explanation sits under the capture switch, so the window opens there
  // once instead of on whichever page was last used.
  if (state.unreadableSettings && !unreadableSettingsShown) {
    unreadableSettingsShown = true;
    activateSettingsTab(el('settings-tab-capture'));
  }
  el('paste-permission').hidden = state.pastePermissionNeeded !== true;
  renderAccessibility(state.axTrusted === true);
  setChecked('concealed-toggle', settings.respectConcealed);
  setChecked('secrets-toggle', settings.skipSecrets === true);
  setChecked('ocr-toggle', settings.ocrEnabled === true);
  setChecked('learning-toggle', settings.learningEnabled);
  el('history-limit').value = String(settings.historyLimit);
  el('retention').value = String(settings.retentionDays ?? 0);
  renderAppearance();
  excludedApps.render();
  await renderRacks(state);
}

/**
 * What capture is actually doing, worst first: stopped by a fault, turned
 * off, or paused. Hidden while رفّ is saving. One action where one helps.
 */
function renderCaptureStatus(state) {
  const row = el('capture-status');
  const action = el('capture-status-action');
  const pause = state.capturePause ?? { kind: 'off' };
  let status = null;
  if (state.captureAlive === false) {
    status = { tone: 'danger', icon: ALERT, text: 'توقّف الالتقاط بسبب خلل — لا يُحفظ ما تنسخه.', label: 'إعادة تشغيل رفّ', run: () => api.restartApp() };
  } else if (state.unreadableSettings) {
    // No action of its own: the capture switch just above is the confirmation.
    status = {
      tone: 'danger',
      icon: ALERT,
      text: 'تعذّرت قراءة إعداداتك فعادت إلى الافتراضي، ومنها قائمة الاستبعاد. الالتقاط معطّل حتى تراجعها وتفعّله.',
    };
  } else if (state.settings?.captureEnabled === false) {
    status = { tone: 'info', icon: CAPTURE_OFF, text: 'معطّل — لا يحفظ رفّ ما تنسخه حتى تفعّله.' };
  } else if (pause.kind && pause.kind !== 'off') {
    const text =
      pause.kind === 'skipNext'
        ? 'سيتجاهل رفّ النسخة التالية.'
        : pause.kind === 'timed' && pause.minutesLeft
          ? `موقوف مؤقتًا — يُستأنف بعد ${arabicDigits(pause.minutesLeft)} د.`
          : 'موقوف مؤقتًا حتى إعادة التشغيل.';
    status = { tone: 'warning', icon: PAUSE, text, label: 'استئناف الآن', run: () => api.resumeCapture() };
  }
  row.hidden = !status;
  if (!status) return;
  row.dataset.tone = status.tone;
  el('capture-status-text').textContent = status.text;
  el('capture-status-icon').replaceChildren(createIcon(status.icon));
  action.hidden = !status.run;
  action.textContent = status.label ?? '';
  action.onclick = status.run
    ? () => {
        action.disabled = true;
        Promise.resolve(status.run())
          .then(() => load())
          .catch(() => showDataStatus('تعذّر تنفيذ الطلب. حاول مرة أخرى.', { error: true, duration: 6000 }))
          .finally(() => {
            action.disabled = false;
          });
      }
    : null;
}

/** The permission is a state worth showing either way: granted is the answer
 *  to "is auto-paste going to work?", and missing is the answer to "why did it
 *  stop?". Only the action disappears once there is nothing left to do. */
function renderAccessibility(trusted) {
  const row = el('accessibility-status');
  const action = el('accessibility-action');
  el('accessibility-sub').textContent = trusted
    ? 'ممنوح. يلصق رفّ في التطبيق الذي كنت فيه مباشرة.'
    : 'اللصق التلقائي معطّل: يُنسخ العنصر لتلصقه أنت. ما تنسخه يُحفظ كالمعتاد.';
  action.hidden = trusted;
  row.hidden = false;
}

async function askForAccessibility() {
  // Asking first is what makes macOS list رفّ in the pane at all; opening the
  // pane is what the user still has to do by hand.
  await api.requestAccessibility().catch(() => {});
  await api.openAccessibilitySettings().catch(() => {});
}

el('accessibility-action').addEventListener('click', askForAccessibility);
el('paste-permission-icon').replaceChildren(createIcon(ALERT));

function setSettingsInteractive(ready) {
  tablist.toggleAttribute('inert', !ready);
  settingsBody.toggleAttribute('inert', !ready);
  clearHistoryBtn.disabled = !ready;
  settingsWindow.setAttribute('aria-busy', String(!ready));
}

function showSettingsLoadState({ error = false } = {}) {
  settingsLoadState.hidden = false;
  settingsLoadState.classList.toggle('is-error', error);
  settingsLoadState.setAttribute('role', error ? 'alert' : 'status');
  settingsLoadState.setAttribute('aria-live', error ? 'assertive' : 'polite');
  settingsLoadMessage.textContent = error
    ? 'تعذّر تحميل الإعدادات. لم تُطبّق أي قيم افتراضية.'
    : 'جارٍ تحميل الإعدادات…';
  settingsLoadRetry.hidden = !error;
  settingsLoadRetry.disabled = !error;
}

let settingsLoadInFlight = false;
async function loadWithRetries() {
  if (settingsLoadInFlight) return false;
  settingsLoadInFlight = true;
  setSettingsInteractive(false);
  showSettingsLoadState();

  let lastError = null;
  try {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        await load();
        settingsLoadState.hidden = true;
        setSettingsInteractive(true);
        return true;
      } catch (err) {
        lastError = err;
        if (attempt < 2) {
          await new Promise((resolve) => setTimeout(resolve, 150 * (attempt + 1)));
        }
      }
    }
  } finally {
    settingsLoadInFlight = false;
  }

  console.error('raff: settings load failed', lastError);
  showSettingsLoadState({ error: true });
  settingsLoadRetry.focus();
  return false;
}

settingsLoadRetry.addEventListener('click', () => {
  void loadWithRetries();
});

// ─── About page update check ─────────────────────────────────────────────

const settingsUpdateBtn = el('settings-update');
const settingsUpdateStatus = el('settings-update-status');
let checkingForUpdate = false;

settingsUpdateBtn.addEventListener('click', async () => {
  if (checkingForUpdate) return;
  checkingForUpdate = true;
  settingsUpdateBtn.disabled = true;
  settingsUpdateStatus.textContent = 'جارٍ التحقق…';
  try {
    const result = await api.checkForUpdate();
    if (result?.status === 'available' && result.version) {
      settingsUpdateStatus.textContent = `يتوفّر إصدار جديد: ${arabicDigits(result.version)}`;
      // The install flow lives in the update window; take the user there.
      api.openUpdates?.().catch(() => {});
    } else if (result?.status === 'upToDate') {
      settingsUpdateStatus.textContent = 'أنت على أحدث إصدار من رفّ.';
    } else {
      settingsUpdateStatus.textContent = 'تعذّر التحقق من التحديث.';
    }
  } catch {
    settingsUpdateStatus.textContent = 'تعذّر التحقق من التحديث.';
  } finally {
    checkingForUpdate = false;
    settingsUpdateBtn.disabled = false;
  }
});

/** Switches and the checkbox are ARIA-driven: aria-checked is the state, and
 *  the stylesheet draws from it. */
function setChecked(id, value) {
  el(id).setAttribute('aria-checked', String(Boolean(value)));
}

// Each save sends only the fields it changes (H6). Keep mutations strictly in
// order so a slower earlier write can never overwrite a newer control, and
// resolve functional patches only when their turn begins so rapid double
// toggles are based on the last committed state rather than a stale snapshot.
let saveTail = Promise.resolve();

/**
 * `onError`, when given, is handed a refusal first and returns true when it
 * has said it itself (a rack's card, the import's own line); the window's
 * general words are for the rest.
 */
async function commitSettingsPatch(patch, onError) {
  // Only the changed fields go to update_settings, which lays them over what
  // the store holds now. A whole object built from this window's last view
  // would put back anything changed elsewhere since — the menu bar's «إيقاف
  // الالتقاط» undone by the next unrelated switch here (H6).
  const resolvedPatch = typeof patch === 'function' ? patch(settings) : patch;
  let failure = null;
  try {
    await api.updateSettings(resolvedPatch);
    settings = withPatch(settings, resolvedPatch);
  } catch (err) {
    console.error('raff: settings save failed', err);
    failure = err;
  }

  try {
    await load(); // re-sync (reverts the UI when the backend refused the change)
  } catch (err) {
    console.error('raff: settings re-sync failed', err);
    showDataStatus('تعذّرت مزامنة الإعدادات. أعد فتح النافذة للمحاولة مرة أخرى.', {
      error: true,
      duration: 7000,
    });
    return false;
  }

  if (!failure) return true;
  if (onError?.(failure)) return false;
  if ('hotkey' in resolvedPatch) {
    flashHotkeyError(HOTKEY_ERRORS[String(failure)] ?? 'تعذّر حفظ الاختصار. حاول مرة أخرى.');
  } else if ('launchAtLogin' in resolvedPatch && LOGIN_ITEM_ERRORS[String(failure)]) {
    showDataStatus(LOGIN_ITEM_ERRORS[String(failure)], { error: true, duration: 9000 });
  } else {
    showDataStatus('تعذّر حفظ التغيير. حاول مرة أخرى.', { error: true, duration: 6000 });
  }
  return false;
}

function save(patch, onError) {
  const queued = saveTail.then(() => commitSettingsPatch(patch, onError));
  // A transient reload failure must not poison every later settings change.
  // The caller still receives its own rejection while the internal tail is
  // recovered for the next queued mutation.
  saveTail = queued.catch(() => {});
  return queued;
}

// What the backend can say about a hotkey, and what رفّ says about it. Its
// own text never reaches the window: a failed write carries a local path and
// an English system error (live UI audit, issue 2).
const HOTKEY_ERRORS = {
  'raff/hotkey-needs-modifier': 'أضف ⌘ أو ⌥ أو ⌃ إلى الاختصار.',
  // ⌘C and its kin are every app's; ⌘Space and ⌘Tab are macOS's (ت١١٧).
  'raff/hotkey-shared': 'هذا الاختصار يستعمله macOS أو كل التطبيقات. اختر غيره.',
  'raff/hotkey-unavailable': 'تعذّر تسجيل هذا الاختصار. اختر غيره.',
};

/** What macOS does with a shared shortcut that is not an edit command:
 *  Spotlight and the app switcher (ت١١٧). Null for ⌘C and its kin. */
function sharedUse(accel) {
  if (accel === 'super+space') return 'يفتح Spotlight';
  if (accel === 'super+tab') return 'ينقل بين التطبيقات';
  return null;
}

/** Why a shared shortcut is refused, as the recorder says it. Arabic
 *  first: the line is dir=auto, and a leading ⌘V would make it LTR. */
function sharedRefusal(accel) {
  const use = sharedUse(accel);
  return use
    ? `الاختصار ${isolate(accel)} ${use} في macOS. اختر غيره.`
    : `كل التطبيقات تستعمل ${isolate(accel)}. اختر غيره.`;
}

// «افتح رفّ عند تسجيل الدخول» is macOS's login item: macOS may hold it for
// the user's approval, or refuse it (login_item.rs). The switch then shows
// what macOS will do, and this says why.
const LOGIN_ITEM_ERRORS = {
  'raff/login-item-needs-approval':
    'رفّ موقوف في إعدادات النظام. فعّله من عام ← عناصر تسجيل الدخول، ثم أعد المحاولة.',
  'raff/login-item-failed': 'لم يقبل macOS فتح رفّ عند تسجيل الدخول. حاول مرة أخرى.',
};

// Says why a hotkey was refused instead of silently reverting the badge.
let hotkeyErrorTimer = null;
function flashHotkeyError(message) {
  hotkeySub.textContent = message;
  hotkeySub.classList.add('error');
  clearTimeout(hotkeyErrorTimer);
  hotkeyErrorTimer = setTimeout(() => {
    showHotkeyHint();
    void load().catch((err) => {
      console.error('raff: hotkey error re-sync failed', err);
      showDataStatus('تعذّرت مزامنة الإعدادات. أعد فتح النافذة للمحاولة مرة أخرى.', {
        error: true,
        duration: 7000,
      });
    });
  }, 4000);
}

el('hotkey-warning-icon').replaceChildren(createIcon(KEYBOARD));
el('hotkey-warning-action').addEventListener('click', () => hotkeyChip.click());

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
  const use = sharedUse(accel);
  let why = `الاختصار ${keys} بلا ⌘ أو ⌥ أو ⌃، فيأخذ حرفًا من كل كتابة.`;
  if (refusal === 'shared') {
    why = use
      ? `الاختصار ${keys} ${use} في macOS، ورفّ يأخذه منه ما دام يعمل.`
      : `كل التطبيقات تستعمل ${keys}، ورفّ يأخذه منها ما دام يعمل.`;
  }
  const text = `${why} لم يُغيَّر تلقائيًا، وبقية إعداداتك تُحفظ كالمعتاد.`;
  const line = el('hotkey-warning-text');
  if (line.textContent !== text) line.textContent = text;
  return true;
}

/** The line under the badge back to its hint — written only if it changed,
 *  since it is a live region and the same words would be read again. */
function showHotkeyHint() {
  clearTimeout(hotkeyErrorTimer);
  hotkeySub.classList.remove('error');
  if (hotkeySub.textContent !== HOTKEY_HINT) hotkeySub.textContent = HOTKEY_HINT;
}

// ─── Switches, checkbox, pop-up button ────────────────────────────────────

el('launch-toggle').addEventListener('click', () =>
  save((current) => ({ launchAtLogin: !current.launchAtLogin }))
);
el('capture-toggle').addEventListener('click', () =>
  save((current) => ({ captureEnabled: !current.captureEnabled }))
);
el('concealed-toggle').addEventListener('click', () =>
  save((current) => ({ respectConcealed: !current.respectConcealed }))
);
el('secrets-toggle').addEventListener('click', () =>
  save((current) => ({ skipSecrets: !current.skipSecrets }))
);
el('ocr-toggle').addEventListener('click', () =>
  save((current) => ({ ocrEnabled: !current.ocrEnabled }))
);
el('learning-toggle').addEventListener('click', () =>
  save((current) => ({ learningEnabled: !current.learningEnabled }))
);
el('history-limit').addEventListener('change', (e) => save({ historyLimit: Number(e.target.value) }));
el('retention').addEventListener('change', (e) => save({ retentionDays: Number(e.target.value) }));

// ─── المظهر — Segments-Container (2:8018) ─────────────────────────────────
// Three tabs over two settings: «تلقائي» is followSystem, the other two are an
// explicit appearance with followSystem off.

const appearanceGroup = el('appearance-segments');
const appearanceTabs = [...appearanceGroup.querySelectorAll('.seg-tab')];

function renderAppearance() {
  const active = settings.followSystem ? 'auto' : settings.appearance;
  for (const tab of appearanceTabs) {
    const on = tab.dataset.appearance === active;
    tab.classList.toggle('is-active', on);
    tab.setAttribute('aria-checked', String(on));
    tab.tabIndex = on ? 0 : -1;
  }
}

function chooseAppearance(tab) {
  const choice = tab.dataset.appearance;
  return save(choice === 'auto' ? { followSystem: true } : { followSystem: false, appearance: choice });
}

for (const tab of appearanceTabs) {
  tab.addEventListener('click', () => chooseAppearance(tab));
}

appearanceGroup.addEventListener('keydown', (event) => {
  const current = event.target.closest?.('[role="radio"]');
  const index = appearanceTabs.indexOf(current);
  if (index < 0) return;

  let nextIndex = null;
  // DOM and visual order are RTL: ArrowLeft advances visually left.
  if (event.key === 'ArrowLeft') nextIndex = (index + 1) % appearanceTabs.length;
  else if (event.key === 'ArrowRight') {
    nextIndex = (index - 1 + appearanceTabs.length) % appearanceTabs.length;
  } else if (event.key === 'Home') nextIndex = 0;
  else if (event.key === 'End') nextIndex = appearanceTabs.length - 1;

  if (nextIndex === null) return;
  event.preventDefault();
  const next = appearanceTabs[nextIndex];
  next.focus();
  next.click();
});

// ─── Hotkey recorder — Hotkey-Badge (2:8030) ──────────────────────────────

// While it records, the window takes every key press. So recording lasts
// only while the badge is what the user is working with: focus moving on,
// a click anywhere else, another tab, or the window going behind another all
// end it — left running, it took the keys from every field, and ⌘V pressed
// to paste became the global shortcut (live UI audit, issue 1). The racks'
// badges record the same way, one badge at a time.
hotkeyChip.addEventListener('click', () => {
  stopRecording();
  recording = true;
  hotkeyChip.classList.add('recording');
  hotkeyChip.textContent = 'اضغط الاختصار…';
  showHotkeyHint(); // a reason from the last try no longer applies
  hotkeyChip.focus({ preventScroll: true });
});
hotkeyChip.addEventListener('blur', () => stopRecording());
document.addEventListener(
  'mousedown',
  (e) => {
    if (recording && !hotkeyChip.contains(e.target)) stopRecording();
    if (rackRecording && !rackRecording.badge.contains(e.target)) stopRecording();
  },
  true
);
window.addEventListener('blur', () => stopRecording());

window.addEventListener(
  'keydown',
  (e) => {
    if (!recording && !rackRecording) return;
    e.preventDefault();
    e.stopPropagation();
    if (e.key === 'Escape') {
      stopRecording();
      return;
    }
    const accel = hotkeyFromEvent(e);
    if (!accel) return; // modifier-only press — keep waiting
    const rack = rackRecording;
    stopRecording();
    if (rack) {
      void recordRackShortcut(rack, accel);
      return;
    }
    const refusal = hotkeyRefusal(accel);
    if (refusal === 'needs-modifier') {
      flashHotkeyError(HOTKEY_ERRORS['raff/hotkey-needs-modifier']);
    } else if (refusal === 'shared') {
      flashHotkeyError(sharedRefusal(accel));
    } else {
      save({ hotkey: accel });
    }
  },
  true
);

function stopRecording() {
  if (recording) {
    recording = false;
    hotkeyChip.classList.remove('recording');
    hotkeyChip.textContent = hotkeyDisplay(settings.hotkey);
  }
  if (rackRecording) {
    const { badge, n, kind } = rackRecording;
    rackRecording = null;
    badge.classList.remove('recording');
    showRackKeys(n, kind);
  }
}

// ─── App lists: «التطبيقات المستبعَدة» and «بلا استعادة» ─────────────────
// One editor for both: the apps running now in a picker, any other by its
// bundle id, and a remove button on each row. Each saves its own list.

function appListManager({ ids, read, patch, words }) {
  const toggle = el(ids.toggle);
  const manager = el(ids.manager);
  const list = el(ids.list);
  const picker = el(ids.picker);
  const addRow = el(ids.addRow);
  const addBtn = el(ids.add);
  const runningError = el(ids.runningError);
  const retry = el(ids.retry);
  const manual = el(ids.manual);
  const manualAdd = el(ids.manualAdd);
  const manualError = el(ids.manualError);
  const manualErrorText = el(ids.manualErrorText);
  const manualHint = manual.getAttribute('aria-describedby');
  const listed = () => read(settings) ?? [];

  toggle.addEventListener('click', async () => {
    manager.hidden = !manager.hidden;
    toggle.setAttribute('aria-expanded', String(!manager.hidden));
    toggle.textContent = manager.hidden ? 'إدارة…' : 'إخفاء';
    toggle.setAttribute('aria-label', manager.hidden ? words.show : words.hide);
    if (!manager.hidden) await populate();
  });

  function render() {
    list.replaceChildren();
    for (const bundleId of listed()) {
      const li = document.createElement('li');
      li.className = 'excluded-item';
      const bundle = document.createElement('span');
      bundle.className = 'bundle';
      bundle.textContent = bundleId; // app-supplied string → textContent
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'remove-excluded';
      remove.replaceChildren(createIcon(CLEAR));
      remove.title = 'إزالة';
      remove.setAttribute('aria-label', `إزالة ${bundleId}`);
      remove.addEventListener('click', async () => {
        const at = listed().indexOf(bundleId);
        const saved = await save((current) =>
          patch((read(current) ?? []).filter((candidate) => candidate !== bundleId))
        );
        if (!saved) return;
        // The row went with the focused button: focus the row that took its
        // place, or the one before, or the field when the list is empty.
        const buttons = [...list.querySelectorAll('.remove-excluded')];
        (buttons[at] ?? buttons[at - 1] ?? manual).focus();
        // And the app may be offered again (audit 020 ج3).
        if (!manager.hidden) await populate();
      });
      li.append(bundle, remove);
      list.append(li);
    }
  }

  async function populate() {
    picker.replaceChildren();
    picker.disabled = true;
    addBtn.disabled = true;
    retry.disabled = true;
    runningError.hidden = true;
    addRow.hidden = false;

    try {
      const apps = await api.listRunningApps();
      for (const app of apps) {
        if (listed().includes(app.bundleId)) continue;
        const option = document.createElement('option');
        option.value = app.bundleId;
        option.textContent = app.name; // app-supplied string → textContent
        picker.append(option);
      }

      if (!picker.options.length) {
        const empty = document.createElement('option');
        empty.textContent = 'لا توجد تطبيقات متاحة';
        empty.disabled = true;
        picker.append(empty);
        return true;
      }

      picker.disabled = false;
      addBtn.disabled = false;
      return true;
    } catch (err) {
      console.error('raff: running apps load failed', err);
      addRow.hidden = true;
      runningError.hidden = false;
      retry.disabled = false;
      retry.focus();
      return false;
    }
  }

  retry.addEventListener('click', () => {
    void populate();
  });

  function showManualError(message) {
    manualErrorText.textContent = message;
    manualError.hidden = false;
    manual.setAttribute('aria-invalid', 'true');
    manual.setAttribute('aria-describedby', `${manualHint} ${ids.manualError}`);
  }

  function clearManualError() {
    manualError.hidden = true;
    manual.removeAttribute('aria-invalid');
    manual.setAttribute('aria-describedby', manualHint);
  }

  manual.addEventListener('input', clearManualError);

  // Enter in the field is its button, as in any one-field form (audit 020 ج3).
  manual.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || e.isComposing) return;
    e.preventDefault();
    manualAdd.click();
  });

  const added = (bundleId) => (current) => {
    const have = read(current) ?? [];
    return patch(have.includes(bundleId) ? have : [...have, bundleId]);
  };

  manualAdd.addEventListener('click', async () => {
    const bundleId = manual.value.trim();
    if (!bundleId) return;
    if (listed().includes(bundleId)) {
      showManualError(words.already);
      return;
    }

    const saved = await save(added(bundleId));

    if (!saved) {
      // `validate_settings` refused it, and `load()` has already put the list
      // back the way it was. Said in Raff's own words rather than passing the
      // backend's string through.
      showManualError(`معرّف الحزمة غير صالح. اكتبه بلا مسافات، مثل ${words.example}`);
      return;
    }
    manual.value = '';
    clearManualError();
    await populate();
  });

  addBtn.addEventListener('click', async () => {
    const bundleId = picker.value;
    if (!bundleId || listed().includes(bundleId)) return;
    const saved = await save(added(bundleId));
    if (saved) await populate();
  });

  return { render };
}

// «الخصوصية»: what is copied from these, while in front, is not saved.
const excludedApps = appListManager({
  ids: {
    toggle: 'manage-excluded',
    manager: 'excluded-manager',
    list: 'excluded-list',
    picker: 'running-apps',
    addRow: 'excluded-add',
    add: 'add-excluded',
    runningError: 'running-apps-error',
    retry: 'retry-running-apps',
    manual: 'excluded-bundle',
    manualAdd: 'add-excluded-manual',
    manualError: 'excluded-manual-error',
    manualErrorText: 'excluded-manual-error-text',
  },
  read: (from) => from?.excludedApps,
  patch: (next) => ({ excludedApps: next }),
  words: {
    show: 'إدارة التطبيقات المستبعَدة',
    hide: 'إخفاء التطبيقات المستبعَدة',
    already: 'هذا التطبيق مستبعَد بالفعل.',
    example: 'com.apple.Notes',
  },
});

// «الرفوف»: in these the rack's content stays on the clipboard after a paste
// (ت١١٠). Empty until real apps are measured (المرحلة ١٤).
const noRestoreApps = appListManager({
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
    show: 'إدارة تطبيقات «بلا استعادة»',
    hide: 'إخفاء تطبيقات «بلا استعادة»',
    already: 'هذا التطبيق في القائمة بالفعل.',
    example: 'com.microsoft.Excel',
  },
});

// ─── «الرفوف» (المرحلة ١١، م-ر٢) ──────────────────────────────────────────
// REPORT §٧.٣: the switch and the count, the permission they need, a card per
// rack, and what happens to the system clipboard around a rack.

const rackList = el('rack-list');
const racksCount = el('racks-count');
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

for (let n = 1; n <= MAX_RACKS; n += 1) {
  const option = document.createElement('option');
  option.value = String(n);
  option.textContent = arabicCount(n, ['رفّ واحد', 'رفّان', 'رفوف', 'رفًّا']);
  racksCount.append(option);
}

const rackName = (n) => `الرفّ ${arabicDigits(n)}`;
/** Rack `n`'s kind as saved: normal where none is. */
const rackKindOf = (n) => {
  const kind = racksOf(settings).kinds[n - 1];
  return kind === 'queue' || kind === 'temporary' || kind === 'locked' ? kind : 'normal';
};
const RACK_KIND_LABELS = { normal: 'عادي', queue: 'طابور', temporary: 'مؤقت' };
const LOCKED_LABEL = 'مقفل';
const RACK_KIND_NOTES = {
  queue: 'يُضاف إليه كل ما تنسخه إليه، ويُلصق أوله ثم يُزال.',
  temporary: 'يفرغ عند قفل الشاشة، وبعد المدة المختارة. ولا يُحفظ على القرص.',
  locked: 'يُحفظ مشفّرًا، ولا يُفتح إلا على هذا الجهاز. ويفرغ إن غيّرت نوعه.',
};
/** A locked rack that cannot open here: why, as Rust decides it (`sealState`). */
const LOCKED_AWAY = {
  otherDevice: 'قُفل هذا الرفّ على جهاز آخر، فلا يُفتح هنا. أفرغه لتقفل عليه من جديد.',
  damaged: 'تلف ما على هذا الرفّ المقفل، فلا يُفتح. أفرغه لتقفل عليه من جديد.',
};
/** What the secret field's «اقفل» meets, in words. */
const SEAL_REFUSALS = {
  'raff/not-locked': 'لم يعد هذا الرفّ مقفلًا، فلم يُحفظ شيء.',
  'raff/secret-invalid': 'السرّ فارغ، أو أطول مما يُحفظ.',
  'raff/locked-unavailable': 'لا يدعم هذا الجهاز الرفّ المقفل، فلم يُحفظ شيء.',
};
const TEMPORARY_CHOICES = [
  [2, 'دقيقتان'],
  [10, '١٠ دقائق'],
  [30, '٣٠ دقيقة'],
  [60, 'ساعة'],
];
const KIND_WORDS = {
  paste: { label: 'الصق', action: (n) => `الصق من ${rackName(n)}` },
  copy: { label: 'انسخ', action: (n) => `انسخ إلى ${rackName(n)}` },
};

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
  clear.textContent = 'أفرغ';
  clear.setAttribute('aria-label', `أفرغ ${rackName(n)}`);
  clear.disabled = true;
  clear.addEventListener('click', () => void emptyRack(n));
  const label = document.createElement('div');
  label.className = 'row-label';
  const title = document.createElement('span');
  title.className = 'label-title rack-title';
  title.id = id('title');
  title.textContent = rackName(n);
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
  for (const kind of ['paste', 'copy']) {
    const group = document.createElement('div');
    group.className = 'rack-key';
    const name = document.createElement('span');
    name.className = 'rack-key-label';
    name.textContent = KIND_WORDS[kind].label;
    name.setAttribute('aria-hidden', 'true'); // the badge's own name says it
    const badge = document.createElement('button');
    badge.type = 'button';
    badge.className = 'hotkey-badge';
    badge.id = id(kind);
    badge.dataset.kind = kind;
    badge.setAttribute('aria-describedby', `${id('note')} ${id('status')}`);
    badge.addEventListener('click', () => startRackRecording(n, kind));
    badge.addEventListener('blur', () => {
      if (rackRecording?.badge === badge) stopRecording();
    });
    group.append(name, badge);
    keys.append(group);
    badges[kind] = badge;
  }
  // The rack's kind, and a line about what it does (المرحلة ١٣).
  const kindGroup = document.createElement('div');
  kindGroup.className = 'rack-key rack-kind-field';
  const kindName = document.createElement('span');
  kindName.className = 'rack-key-label';
  kindName.textContent = 'نوعه';
  kindName.setAttribute('aria-hidden', 'true'); // the list's own name says it
  const kindWrap = document.createElement('div');
  kindWrap.className = 'select-wrap';
  const kindSelect = document.createElement('select');
  kindSelect.className = 'select';
  kindSelect.id = id('kind');
  kindSelect.setAttribute('aria-label', `نوع ${rackName(n)}`);
  kindSelect.setAttribute('aria-describedby', id('kind-note'));
  for (const [value, text] of Object.entries(RACK_KIND_LABELS)) {
    const option = document.createElement('option');
    option.value = value;
    option.textContent = text;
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
  secret.setAttribute('placeholder', 'اكتب سرًّا أو الصقه');
  secret.setAttribute('aria-label', `سرّ يُقفل على ${rackName(n)}`);
  secret.setAttribute('aria-describedby', id('status'));
  const seal = document.createElement('button');
  seal.type = 'button';
  seal.className = 'push-btn';
  seal.id = id('seal');
  seal.textContent = 'اقفل';
  seal.setAttribute('aria-label', `اقفل على ${rackName(n)}`);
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
  body.append(keys, kindNote, secretRow, note, status);

  card.append(head, body);
  const parts = {
    card,
    clear,
    preview,
    note,
    status,
    badges,
    kind: kindSelect,
    kindNote,
    secretRow,
    secret,
    seal,
  };
  rackCards.set(n, parts);
  return parts;
}

/** The badge shows what is saved — unless it is the one being recorded. */
function showRackKeys(n, kind) {
  const parts = rackCards.get(n);
  if (!parts) return;
  const badge = parts.badges[kind];
  const recordingThis = rackRecording?.badge === badge;
  const accel = rackShortcutList(racksOf(settings).shortcuts)[n - 1][kind];
  const shown = recordingThis ? 'اضغط الاختصار…' : hotkeyDisplay(accel);
  if (badge.textContent !== shown) badge.textContent = shown;
  badge.setAttribute('aria-label', `${KIND_WORDS[kind].action(n)}: ${shown}`);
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
  showRackKeys(n, 'paste');
  showRackKeys(n, 'copy');

  const rack = rackItems?.get(n) ?? null;
  const item = rack?.item ?? null;
  const kind = rackKindOf(n);
  if (!rackItems) {
    parts.preview.replaceChildren('تعذّر عرض ما عليه.');
  } else if (!item) {
    parts.preview.replaceChildren('فارغ');
  } else if (kind === 'locked') {
    // «••••» and a lock to the eye, «رفّ مقفل» to VoiceOver: never a
    // character of what it holds, nor where it came from.
    const dots = document.createElement('span');
    dots.className = 'rack-text';
    dots.setAttribute('aria-hidden', 'true');
    dots.textContent = '••••';
    const said = document.createElement('span');
    said.className = 'sr-only';
    said.textContent = 'رفّ مقفل';
    const away = LOCKED_AWAY[rack.sealState] ?? null;
    const meta = document.createElement('span');
    meta.className = away ? 'rack-meta rack-away' : 'rack-meta';
    meta.textContent = away ?? metaLine({ createdAt: item.placedAt, sourceApp: '' });
    parts.preview.replaceChildren(createIcon(LOCK, 'rack-lock'), dots, said, ' ', meta);
  } else {
    const text = document.createElement('span');
    text.className = 'rack-text';
    text.dir = 'auto';
    text.textContent = String(item.text ?? '').replace(/\s+/gu, ' ').trim(); // clip content → textContent
    const meta = document.createElement('span');
    meta.className = 'rack-meta';
    meta.textContent = metaLine({ createdAt: item.placedAt, sourceApp: item.sourceApp ?? '' });
    parts.preview.replaceChildren(text, ' ', meta);
    // A queue's first, and how many follow it (المرحلة ١٣).
    if (kind === 'queue' && rack.queued > 1) {
      const more = document.createElement('span');
      more.className = 'rack-meta';
      more.textContent = `وفيه ${arabicDigits(rack.queued)}`;
      parts.preview.append(' ', more);
    }
  }
  // «مقفل» only where this Mac can hold one — or where a rack already is.
  const lockedOption = parts.kind.querySelector('option[value="locked"]');
  if ((rackLockedAvailable || kind === 'locked') && !lockedOption) {
    const option = document.createElement('option');
    option.value = 'locked';
    option.textContent = LOCKED_LABEL;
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
  const kindNote = RACK_KIND_NOTES[kind] ?? '';
  parts.kindNote.hidden = !kindNote;
  if (parts.kindNote.textContent !== kindNote) parts.kindNote.textContent = kindNote;
  parts.clear.disabled = !item;

  const off = ['paste', 'copy'].filter((kind) => rackShortcutsOff.has(`${kind}:${n}`));
  parts.note.hidden = off.length === 0;
  let note = '';
  if (off.length === 2) {
    note = 'لم يُسجَّل اختصارا «الصق» و«انسخ» عند بدء رفّ: يكرّران اختصار فتح رفّ، أو رفضهما macOS. انقر على كلٍّ منهما واختر غيره.';
  } else if (off.length === 1) {
    note = `لم يُسجَّل اختصار «${KIND_WORDS[off[0]].label}» عند بدء رفّ: يكرّر اختصار فتح رفّ، أو رفضه macOS. انقر عليه واختر غيره.`;
  }
  // Emptied when hidden: a description is read even from a hidden node.
  if (parts.note.textContent !== note) parts.note.textContent = note;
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
  el('racks-permission-sub').textContent = trusted
    ? 'ممنوح. تنسخ الرفوف وتلصق في التطبيق الذي أنت فيه.'
    : 'غير ممنوح، فلا تنسخ الرفوف ولا تلصق.';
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

async function renderRacks(state) {
  const racks = racksOf(settings);
  setChecked('racks-toggle', racks.enabled);
  racksCount.value = String(racks.count);
  // Off, the racks are only their switch and their count.
  for (const id of ['racks-permission', 'racks-cards', 'racks-clipboard', 'racks-note']) {
    el(id).hidden = !racks.enabled;
  }
  // ⌃⌥ is VoiceOver's modifier: the racks' own keys on it, and the chord and
  // the switcher (⌃⌥C, ⌃⌥V) while they are on (ت١٤٣(١)).
  // Racks settings that did not read this launch (review of RA-002): said
  // whatever the racks' switch, since the defaults are what it shows.
  el('racks-unreadable').hidden = state.unreadableRacks !== true;
  const keysOnControlOption = racksUseControlOption(racks);
  const chordOn = racks.chord !== false;
  el('voiceover-warning').hidden = !(racks.enabled && state.voiceOver === true && (keysOnControlOption || chordOn));
  el('voiceover-keys-text').hidden = !keysOnControlOption;
  el('voiceover-apply').hidden = !keysOnControlOption;
  el('voiceover-chord-text').hidden = !chordOn;
  renderRacksPermission(state.axTrusted === true);
  setChecked('restore-toggle', racks.restoreClipboard);
  setChecked('announce-toggle', racks.announceNameOnly);
  setChecked('chord-toggle', racks.chord);
  setChecked('clear-on-restart-toggle', racks.clearOnRestart);
  renderTemporaryMinutes(racks);
  renderLockedConfirm(racks);
  noRestoreApps.render();

  const off = Array.isArray(state.rackShortcutsOff) ? state.rackShortcutsOff : [];
  rackShortcutsOff = new Set(off.map(({ kind, n }) => `${kind}:${n}`));
  renderChordOff(off);
  await refreshRackItems(racks);
  drawRackCards(racks);
}

/** ⌃⌥V or ⌃⌥C taken by a rack's own shortcut: the chord for that cannot work. */
function renderChordOff(off) {
  const lines = [];
  if (off.some((entry) => entry?.kind === 'chordPaste')) lines.push(['⌃⌥V', ' مأخوذ لاختصار رفّ، فلا يعمل الوتر للّصق.']);
  if (off.some((entry) => entry?.kind === 'chordCopy')) lines.push(['⌃⌥C', ' مأخوذ لاختصار رفّ، فلا يعمل الوتر للنسخ.']);
  const note = el('chord-off');
  note.hidden = lines.length === 0;
  note.replaceChildren(
    ...lines.flatMap(([keys, rest], index) => {
      const bdi = document.createElement('bdi');
      bdi.textContent = keys;
      return [...(index ? [' '] : []), bdi, rest];
    })
  );
}

/** The temporary racks' time: its row shows while a rack in use is one. */
function renderTemporaryMinutes(racks) {
  const row = el('racks-temp-row');
  row.hidden = !Array.from({ length: racks.count }, (_, i) => racks.kinds[i]).includes('temporary');
  const select = el('racks-temp-minutes');
  const choices = TEMPORARY_CHOICES.some(([minutes]) => minutes === racks.temporaryMinutes)
    ? TEMPORARY_CHOICES
    : [...TEMPORARY_CHOICES, [racks.temporaryMinutes, `${arabicDigits(racks.temporaryMinutes)} دقيقة`]];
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
    showRackStatus(n, SEAL_REFUSALS[String(err)] ?? `تعذّر القفل على ${rackName(n)}. حاول مرة أخرى.`, 'error');
    return;
  }
  showRackStatus(n, `قُفل على ${rackName(n)}.`);
}

/** «اطلب التأكيد قبل الفتح» changes through its own command: turning it off
 *  asks the owner, and a decline leaves it on. */
let switchingLockedConfirm = false;
el('locked-confirm-toggle').addEventListener('click', async () => {
  if (switchingLockedConfirm) return;
  const on = racksOf(settings).lockedConfirm;
  const status = el('locked-confirm-status');
  switchingLockedConfirm = true;
  status.classList.remove('error');
  status.textContent = on ? 'ينتظر تأكيدك…' : '';
  try {
    await api.setLockedConfirm(!on);
    settings = withPatch(settings, { racks: { lockedConfirm: !on } });
    setChecked('locked-confirm-toggle', !on);
    status.textContent = '';
  } catch (err) {
    const code = String(err);
    status.classList.toggle('error', code !== 'raff/locked-cancelled');
    status.textContent =
      code === 'raff/locked-cancelled'
        ? 'أُلغي التأكيد، فبقي الخيار كما كان.'
        : code === 'raff/locked-not-confirmed'
          ? 'لم يُتحقَّق منك، فبقي الخيار كما كان.'
          : 'تعذّر تغيير الخيار. حاول مرة أخرى.';
    setChecked('locked-confirm-toggle', on);
  } finally {
    switchingLockedConfirm = false;
  }
});

/** «الرفوف» opened: what is on them now. */
async function showRackContents() {
  const racks = racksOf(settings);
  await refreshRackItems(racks);
  drawRackCards(racks);
}

function drawRackCards(racks = racksOf(settings)) {
  for (const [n, parts] of rackCards) {
    if (n > racks.count) {
      if (rackRecording?.n === n) stopRecording();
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

function startRackRecording(n, kind) {
  const badge = rackCards.get(n)?.badges[kind];
  if (!badge) return;
  stopRecording();
  rackRecording = { badge, n, kind };
  badge.classList.add('recording');
  showRackKeys(n, kind);
  showRackStatus(n, ''); // a reason from the last try no longer applies
  badge.focus({ preventScroll: true });
}

/** Where a duplicate's other half lives, as the refusal names it. */
function takenBy(target) {
  if (target?.kind === 'panel') return 'لفتح رفّ';
  if (target?.kind === 'chordPaste') return 'للوتر والمبدّل (⌃⌥V)';
  if (target?.kind === 'chordCopy') return 'للوتر (⌃⌥C)';
  if (target?.kind === 'copy' || target?.kind === 'paste') return `لـ«${KIND_WORDS[target.kind].action(target.n)}»`;
  return 'لاختصار آخر في رفّ';
}

const REFUSALS = new Set(['duplicate', 'noModifier', 'reserved', 'system']);

/** A refusal `check_hotkey` returned, in words: why, then the step. */
function refusalWords(issue, accel) {
  const keys = isolate(accel);
  switch (issue.kind) {
    case 'duplicate':
      return `الاختصار ${keys} مأخوذ ${takenBy(issue.with)}. اختر غيره.`;
    case 'noModifier':
      return HOTKEY_ERRORS['raff/hotkey-needs-modifier'];
    case 'reserved':
      return sharedRefusal(accel);
    default:
      return `لا يقبل macOS الاختصار ${keys}: يستعمله النظام أو تطبيق آخر. اختر غيره.`;
  }
}

/** What a common app or macOS does with a shortcut (`hotkeys::known_app`). */
const KNOWN_APPS = {
  'safari-history': { use: 'يفتح السجل في Safari', from: 'منه' },
  underline: { use: 'يسطّر النص في كثير من التطبيقات' },
  bold: { use: 'يجعل النص عريضًا في كثير من التطبيقات' },
  italic: { use: 'يميل النص في كثير من التطبيقات' },
  'tab-switching': { use: 'ينقل بين علامات التبويب في المتصفحات وغيرها' },
  screenshot: { use: 'يلتقط صورة للشاشة في macOS', system: true },
  'screenshot-to-clipboard': { use: 'ينسخ صورة للشاشة إلى الحافظة في macOS', system: true },
};

/** A warning `check_hotkey` returned, as a sentence; the shortcut is saved. */
function warningWords(issue, accel) {
  const keys = isolate(accel);
  if (issue.kind === 'optionOnly') {
    return `الاختصار ${keys} يكتب حرفًا خاصًا في الحقول، ورفّ يأخذه منها ما دام يعمل.`;
  }
  if (issue.kind === 'voiceOver') {
    return 'يستعمل VoiceOver \u2066⌃⌥\u2069 وهو مفعّل، فقد يلتقط الاختصار قبل رفّ.';
  }
  if (issue.kind === 'knownApp') {
    const known = KNOWN_APPS[issue.app];
    if (!known) return `الاختصار ${keys} يستعمله تطبيق شائع، ورفّ يأخذه منه ما دام يعمل.`;
    return known.system
      ? `الاختصار ${keys} ${known.use}، وقد يأخذه macOS قبل رفّ.`
      : `الاختصار ${keys} ${known.use}، ورفّ يأخذه ${known.from ?? 'منها'} ما دام يعمل.`;
  }
  return null;
}

/** What `update_settings` said when it refused a rack's shortcut. */
function rackSaveError(err, accel) {
  const keys = isolate(accel);
  switch (String(err)) {
    case 'raff/hotkey-taken':
      return `الاختصار ${keys} مأخوذ لاختصار آخر في رفّ. اختر غيره.`;
    case 'raff/hotkey-needs-modifier':
      return HOTKEY_ERRORS['raff/hotkey-needs-modifier'];
    case 'raff/hotkey-shared':
      return sharedRefusal(accel);
    case 'raff/hotkey-unavailable':
      return `تعذّر تسجيل ${keys}. اختر غيره.`;
    case 'raff/racks-off':
      return 'الرفوف معطّلة. فعّلها ثم غيّر الاختصار.';
    case 'raff/no-such-rack':
      return 'لم يعد هذا الرفّ موجودًا. زِد عدد الرفوف أولًا.';
    default:
      return 'تعذّر حفظ الاختصار. حاول مرة أخرى.';
  }
}

/**
 * A rack's new shortcut: refused here as the panel's would be, then asked of
 * Rust (`check_hotkey`), which knows the other shortcuts, the system's and
 * the common apps'. A refusal is said and nothing saved; a warning is said
 * and the shortcut saved with it, as all nine — Rust takes the whole list.
 */
async function recordRackShortcut({ n, kind }, accel) {
  const saved = rackShortcutList(racksOf(settings).shortcuts)[n - 1][kind];
  if (accel === saved) return;
  const refusal = hotkeyRefusal(accel);
  if (refusal === 'needs-modifier') {
    showRackStatus(n, HOTKEY_ERRORS['raff/hotkey-needs-modifier'], 'error');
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
  if (warnings.length > 0) showRackStatus(n, `حُفظ. ${warnings.join(' ')}`, 'warning');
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
    showRackStatus(n, `تعذّر إفراغ ${rackName(n)}. حاول مرة أخرى.`, 'error');
    parts.clear.disabled = false;
    return;
  }
  // `raff://changed` follows; the card says it now rather than wait for it.
  rackItems?.delete(n);
  drawRackCards();
  showRackStatus(n, `أُفرغ ${rackName(n)}.`);
  // The button is disabled with nothing left on the rack: the keyboard stays
  // on the card instead of falling to the page.
  if (hadFocus) parts.badges.paste.focus();
}

// «استعمل ⌥⌘»: ⌥⌘N pastes and ⌥⇧⌘N copies, for the racks in use (ت٩٩); the
// others keep theirs. One save: all of them change, or none.
let applyingVoiceOverKeys = false;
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
          ? 'أحد هذه الاختصارات مأخوذ لاختصار آخر في رفّ، فلم يتغيّر شيء. غيّر ذلك الاختصار ثم أعد المحاولة.'
          : String(failure) === 'raff/hotkey-unavailable'
            ? 'لم يقبل macOS أحد هذه الاختصارات، فلم يتغيّر شيء. غيّرها من بطاقات الرفوف.'
            : 'تعذّر تغيير الاختصارات، فلم يتغيّر شيء. حاول مرة أخرى.';
      return;
    }
    status.classList.remove('error');
    status.textContent = '';
    showDataStatus('صار اللصق من الرفوف بـ\u2066⌥⌘\u2069 مع رقم الرفّ، والنسخ إليها بـ\u2066⌥⇧⌘\u2069.', {
      duration: 6000,
    });
    // The warning goes with the keys it warned about; the keyboard moves to
    // the first card, which shows the new ones.
    rackCards.get(1)?.badges.paste.focus();
  } finally {
    applyingVoiceOverKeys = false;
  }
});

// ─── Backup (IMP-05) ──────────────────────────────────────────────────────

const backupStatus = el('backup-status');
const backupButtons = el('export-backup').parentElement;
const BACKUP_ERRORS = {
  'raff/backup-invalid': 'ليس ملف نسخة احتياطية من رفّ، أو أنه تالف. لم يُستورد شيء.',
  'raff/backup-newer': 'هذه النسخة من إصدار أحدث من رفّ. حدّث رفّ ثم استوردها.',
  'raff/backup-too-large': 'الملف أكبر من حدّ النسخة الاحتياطية. لم يُستورد شيء.',
  'raff/backup-write-failed': 'تعذّر حفظ الملف في المكان المختار.',
};
const backupError = (err) => BACKUP_ERRORS[String(err)] ?? 'تعذّر إتمام العملية. حاول مرة أخرى.';
const ITEMS = ['عنصر واحد', 'عنصران', 'عناصر', 'عنصرًا'];

// One at a time: the other button waits rather than opening a second panel.
// Neither is disabled, so the one pressed keeps the keyboard.
let backupBusy = false;
async function runBackup(work) {
  if (backupBusy) return;
  backupBusy = true;
  backupButtons.setAttribute('aria-busy', 'true');
  try {
    const said = await work();
    if (said) {
      backupStatus.textContent = said;
      backupStatus.classList.remove('error');
    }
  } catch (err) {
    backupStatus.textContent = backupError(err);
    backupStatus.classList.add('error');
  } finally {
    backupBusy = false;
    backupButtons.removeAttribute('aria-busy');
  }
}

el('export-backup').addEventListener('click', () =>
  runBackup(async () => {
    const result = await api.exportBackup();
    if (!result?.saved) return null; // cancelled: nothing to say
    const left = result.pictures > 0 ? ` ولم تُصدَّر الصور المثبّتة (${arabicDigits(result.pictures)}).` : '';
    if (result.items === 0) return `صُدّرت الإعدادات، ولا مثبّتات فيها.${left}`;
    return `صُدّر ${arabicCount(result.items, ITEMS)} من المثبّتات مع الإعدادات.${left}`;
  })
);

el('import-backup').addEventListener('click', () =>
  runBackup(async () => {
    const result = await api.importBackup();
    if (!result?.imported) return null;
    const { patch, hotkey, rackShortcuts } = settingsFromBackup(settings, result.settings ?? {}, {
      racksInFile: result.racksInFile !== false,
    });
    const racksBefore = racksOf(settings);
    const applied = Object.keys(patch).length > 0 ? await save(() => patch) : true;
    const hotkeyApplied = hotkey ? await save(() => ({ hotkey })) : true;
    // The racks' shortcuts last, after the panel's (ت١١٨).
    const refusedRacks = rackShortcuts ? await applyRackShortcuts(rackShortcuts) : [];
    const added = result.added > 0 ? `أُضيف ${arabicCount(result.added, ITEMS)}` : 'لم يُضف شيء';
    const skipped = result.skipped > 0 ? `، وتُخطّي ما كان موجودًا من قبل (${arabicDigits(result.skipped)})` : '';
    let settingsLine = applied
      ? 'وطُبّقت تفضيلاته، وبقي الالتقاط والخصوصية والاحتفاظ كما هنا.'
      : 'ولم تُطبَّق تفضيلاته.';
    // What its racks emptied here, the locked ones too (ت١٤٣(٤)).
    const emptied = applied ? racksEmptiedLine(racksBefore, patch.racks) : '';
    if (emptied) settingsLine += ` ${emptied}`;
    if (!hotkeyApplied) settingsLine += ' ولم يُطبَّق اختصاره.';
    if (refusedRacks.length === 1) {
      settingsLine += ` ولم يُطبَّق اختصارا ${rackName(refusedRacks[0])}.`;
    } else if (refusedRacks.length > 1) {
      settingsLine += ` ولم تُطبَّق اختصارات ${refusedRacks.map(rackName).join(' و')}.`;
    }
    return `${added}${skipped}. ${settingsLine}`;
  })
);

/**
 * A backup's rack shortcuts, a rack at a time: each save is the list as it
 * stands with one rack's two shortcuts changed, so one this Mac refuses —
 * taken here, or refused by macOS — leaves the others applied. Returns the
 * racks refused, by number.
 */
async function applyRackShortcuts(fromFile) {
  const refused = [];
  for (const [index, keys] of fromFile.entries()) {
    const n = index + 1;
    const here = rackShortcutList(racksOf(settings).shortcuts)[index];
    if (here.copy === keys.copy && here.paste === keys.paste) continue;
    // Said once, in the import's own line.
    const ok = await save((current) => ({ racks: { shortcuts: withRackKeys(current, n, keys) } }), () => true);
    if (!ok) refused.push(n);
  }
  return refused;
}

// ─── Two-step destructive buttons ─────────────────────────────────────────

function confirmButton(id, action, errorMessage) {
  const button = el(id);
  let armed = false;
  let timer = null;
  button.addEventListener('click', async () => {
    if (!armed) {
      armed = true;
      button.textContent = button.dataset.confirm;
      button.setAttribute('aria-label', button.dataset.confirm);
      timer = setTimeout(() => {
        armed = false;
        button.textContent = button.dataset.label;
        button.setAttribute('aria-label', button.dataset.label);
      }, 3000);
      return;
    }
    clearTimeout(timer);
    armed = false;
    button.textContent = button.dataset.label;
    button.setAttribute('aria-label', button.dataset.label);
    button.disabled = true;
    try {
      await action();
    } catch (err) {
      console.error(`raff: ${id} failed`, err);
      showDataStatus(errorMessage, { error: true, duration: 6000 });
    } finally {
      button.disabled = false;
    }
  });
}

confirmButton('clear-learning', async () => {
  await api.clearLearning();
  if (!el('learning-view').hidden) {
    try {
      await renderLearning();
    } catch (err) {
      console.error('raff: learning summary refresh failed', err);
      showDataStatus('تم مسح بيانات التعلّم، لكن تعذّر تحديث العرض.', {
        error: true,
        duration: 6000,
      });
      return;
    }
  }
  // Said either way: folded, the summary shows nothing that changed.
  showDataStatus('تم مسح بيانات التعلّم.');
}, 'تعذّر مسح بيانات التعلّم. لم تُحذف البيانات.');

// ─── Confirmation dialog ──────────────────────────────────────────────────
// Wiped clipboard content is unrecoverable, so «مسح سجل الحافظة» gets an
// explicit dialog that names the consequence — not the two-tap arming above,
// which is fine for the reversible-in-practice learning signals but too easy
// to trigger by accident for permanent deletion.

const confirmOverlay = el('confirm-overlay');
const confirmCancel = el('confirm-cancel');
const confirmAccept = el('confirm-accept');
let settleConfirm = null;

/** Opens the modal and resolves true only when the user confirms. */
function askConfirm() {
  if (settleConfirm) return Promise.resolve(false); // already open
  return new Promise((resolve) => {
    const restoreFocus = document.activeElement;
    settleConfirm = (result) => {
      settleConfirm = null;
      confirmOverlay.hidden = true;
      document.removeEventListener('keydown', onKeydown, true);
      settingsWindow.removeAttribute('inert');
      settingsWindow.removeAttribute('aria-hidden');
      restoreFocus?.focus?.();
      resolve(result);
    };
    document.addEventListener('keydown', onKeydown, true);
    settingsWindow.setAttribute('inert', '');
    settingsWindow.setAttribute('aria-hidden', 'true');
    confirmOverlay.hidden = false;
    // Cancel is focused first: the destructive button must never be the
    // default target of a stray Return.
    confirmCancel.focus();
  });
}

// Escape cancels; Tab cycles between the two buttons so focus cannot reach
// the settings behind the overlay while it is open.
function onKeydown(e) {
  if (!settleConfirm) return;
  if (e.key === 'Escape') {
    e.preventDefault();
    settleConfirm(false);
    return;
  }
  if (e.key !== 'Tab') return;
  e.preventDefault();
  const next = document.activeElement === confirmCancel ? confirmAccept : confirmCancel;
  next.focus();
}

confirmCancel.addEventListener('click', () => settleConfirm?.(false));
confirmAccept.addEventListener('click', () => settleConfirm?.(true));
// A click on the backdrop (never on the dialog itself) cancels.
confirmOverlay.addEventListener('mousedown', (e) => {
  if (e.target === confirmOverlay) settleConfirm?.(false);
});

// ─── «مسح سجل الحافظة» — Bottom-Row (2:8042), left ────────────────────────

let dataStatusTimer = null;

// The line stays rendered and empties instead of hiding: a live region
// unhidden and filled in one tick is often missed by VoiceOver (the rule the
// other status lines here already follow). Empty, it takes no room the «تم»
// button needs — that one sits at the end on its own margin.
function showDataStatus(message, { error = false, duration = 4000 } = {}) {
  dataStatus.classList.toggle('is-error', error);
  dataStatus.setAttribute('role', error ? 'alert' : 'status');
  dataStatus.setAttribute('aria-live', error ? 'assertive' : 'polite');
  dataStatus.textContent = message;
  clearTimeout(dataStatusTimer);
  dataStatusTimer = setTimeout(() => {
    dataStatus.textContent = '';
  }, duration);
}

clearHistoryBtn.addEventListener('click', async () => {
  if (!(await askConfirm())) return;
  clearHistoryBtn.disabled = true;
  try {
    await api.clearHistory();
  } catch (err) {
    console.error('raff: clearing history failed', err);
    showDataStatus('تعذّر مسح سجل الحافظة. لم يُحذف أي عنصر.', {
      error: true,
      duration: 6000,
    });
    clearHistoryBtn.disabled = false;
    return;
  }

  // The learning summary is drawn from the same items, so a visible one would
  // otherwise keep showing rows that no longer exist.
  if (!el('learning-view').hidden) {
    try {
      await renderLearning();
    } catch (err) {
      console.error('raff: learning summary refresh failed', err);
    }
  }
  showDataStatus('تم مسح سجل الحافظة.');
  clearHistoryBtn.disabled = false;
});

// ─── «ما تعلّمه رفّ حتى الآن» ─────────────────────────────────────────────

const showLearningBtn = el('show-learning');

showLearningBtn.addEventListener('click', async () => {
  const view = el('learning-view');
  view.hidden = !view.hidden;
  showLearningBtn.setAttribute('aria-expanded', String(!view.hidden));
  showLearningBtn.textContent = view.hidden ? 'عرض' : 'إخفاء';
  showLearningBtn.setAttribute('aria-label', view.hidden ? 'عرض ما تعلّمه رفّ' : 'إخفاء ما تعلّمه رفّ');
  if (!view.hidden) await showLearning();
});

/**
 * Draws the summary, or says why it could not be drawn.
 *
 * This is the one path that used to `await` the summary with nothing around
 * it: a refusal left a rejected promise and a blank box. Every other Settings
 * path already answers for its own failure, and so does this one now.
 */
async function showLearning() {
  try {
    await renderLearning();
  } catch (err) {
    console.error('raff: learning summary failed', err);
    const view = el('learning-view');
    const message = document.createElement('div');
    message.className = 'learning-empty';
    message.textContent = 'تعذّر عرض ما تعلّمه رفّ.';
    const retry = document.createElement('button');
    retry.type = 'button';
    retry.className = 'inline-retry';
    retry.id = 'retry-learning';
    retry.textContent = 'إعادة المحاولة';
    retry.addEventListener('click', () => void showLearning());
    view.replaceChildren(message, retry);
  }
}

async function renderLearning() {
  const view = el('learning-view');
  const items = await api.learningSummary();
  view.replaceChildren();
  if (items.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'learning-empty';
    empty.textContent = 'لا إشارات كافية بعد — استخدم رفّ لبضعة أيام';
    view.append(empty);
    return;
  }
  for (const item of items) {
    const row = document.createElement('div');
    row.className = 'learn-row';
    const text = document.createElement('span');
    text.className = 'learn-text';
    text.dir = 'auto';
    text.textContent = item.text; // clip content → textContent
    const counts = document.createElement('span');
    counts.className = 'learn-counts';
    counts.textContent = `نسخ ${arabicDigits(item.copyCount)} • لصق ${arabicDigits(item.pasteCount)} • ${metaLine({ createdAt: item.lastUsedAt, sourceApp: '' })}`;
    // The space is not laid out between flex items, but it keeps the clip
    // and its counts two words for a screen reader and for copied text.
    row.append(text, ' ', counts);
    view.append(row);
  }
}

on('raff://changed', () => {
  void load().catch((err) => {
    console.error('raff: settings refresh failed', err);
    showDataStatus('تعذّر تحديث الإعدادات المعروضة.', { error: true, duration: 6000 });
  });
});

// Back from System Settings, where opening at login can be turned on or off,
// the switch shows what macOS will do now.
window.addEventListener('focus', () => {
  void load().catch((err) => console.error('raff: settings refresh on focus failed', err));
});

// First load: retry briefly (IPC can lag right after window creation) so a
// transient failure never leaves the window showing default values.
void loadWithRetries();
