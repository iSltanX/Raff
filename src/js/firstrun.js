// The welcome (Figma «01 · الترحيب» 42:4060): a splash, then the one question
// — may رفّ save what you copy — with a trial on made-up rows beside it, the
// way in, the optional paste permission, and first use.
//
// Two answers, never confused: whether رفّ may save, and whether it may paste
// for you. A granted permission is not a consent, a failed consent is not a
// finished setup, and nothing here closes on a timer.

import { api } from './store.js';
import { getLanguage, onLanguageChange, setLanguage, syncLanguage, t } from './i18n.js';
import { ACCESSIBILITY, ALERT, CHECK, CLEAR, createIcon } from './icons.js';

// The native WKWebView menu is English ("Reload") — never shown in Raff.
window.addEventListener('contextmenu', (e) => e.preventDefault());

const doc = document;
const el = (id) => doc.getElementById(id);

el('capture-error-icon').replaceChildren(createIcon(ALERT));
el('permission-glyph').replaceChildren(createIcon(ACCESSIBILITY));
el('permission-granted-icon').replaceChildren(createIcon(CHECK));

const steps = [...doc.querySelectorAll('.step')];
const progressDots = [...el('progress').children];
const backBtn = el('back');
const nextBtn = el('next');
const laterBtn = el('later');
const openSettingsBtn = el('open-settings');
const finishBtn = el('finish');
const openRaffBtn = el('open-raff');
const captureAccept = el('capture-accept');
const captureDecline = el('capture-decline');
const captureError = el('capture-error');
const trialAccept = el('trial-accept');
const permissionStatus = el('permission-status');
const permissionStatusText = el('permission-status-text');
const permissionRetry = el('permission-retry');
const permissionGranted = el('permission-granted');
const permissionSteps = el('permission-steps');

const STEP_CONSENT = 1;
const STEP_PERMISSION = 3;
const STEP_READY = 4;
const TRIAL = 'trial';
const POLL_DELAY_MS = 1500;
const MAX_CONSECUTIVE_FAILURES = 3;

let current = STEP_CONSENT;
// What the store holds. Off on a new install; read below, since Settings or
// the menu bar may have changed it while the welcome was open.
let savedCapture = false;
let captureFailed = false; // while the error shows
let permissionMessage = null; // the key shown under the permission steps
let granted = false;
let grantedBeforeAsking = null; // first answer, to say «ممنوح مسبقًا»
let watcher = null;
let checking = false;
let consecutiveFailures = 0;

// ─── Words ────────────────────────────────────────────────────────────────

/** Every static word of the page, in the interface language. */
function translate() {
  for (const node of doc.querySelectorAll('[data-i18n]')) node.textContent = t(node.dataset.i18n);
  for (const node of doc.querySelectorAll('[data-i18n-label]')) node.setAttribute('aria-label', t(node.dataset.i18nLabel));
  for (const node of doc.querySelectorAll('[data-i18n-placeholder]')) node.setAttribute('placeholder', t(node.dataset.i18nPlaceholder));
  doc.title = t('windows.firstrun.title');
}

/** The words that depend on what has happened so far. */
function renderState() {
  captureDecline.textContent = t(savedCapture ? 'windows.firstrun.stop' : 'windows.firstrun.later');
  el('saving-line').hidden = !savedCapture;
  if (captureFailed) {
    el('capture-error-title').textContent = t('windows.firstrun.failed.title');
    // What رفّ is doing meanwhile is what it was doing before the press.
    el('capture-error-text').textContent = t(`windows.firstrun.failed.${savedCapture ? 'saving' : 'idle'}`);
  }
  if (permissionMessage) permissionStatusText.textContent = t(permissionMessage);
  if (granted) {
    el('permission-granted-title').textContent = t(
      grantedBeforeAsking ? 'windows.firstrun.permission.granted_before' : 'windows.firstrun.permission.granted'
    );
  }
  for (const option of doc.querySelectorAll('.language-option')) {
    const on = option.dataset.lang === getLanguage();
    option.setAttribute('aria-checked', String(on));
    option.tabIndex = on ? 0 : -1;
  }
  if (current === STEP_READY) renderSummary();
}

function renderAll() {
  translate();
  renderState();
  renderTrial();
}

// ─── Steps ────────────────────────────────────────────────────────────────

function show(step) {
  current = step;
  for (const section of steps) section.hidden = section.dataset.step !== String(step);
  const dot = step === TRIAL ? STEP_CONSENT : step;
  progressDots.forEach((node, index) => node.classList.toggle('is-current', index + 1 === dot));

  const first = step === STEP_CONSENT || step === TRIAL;
  backBtn.hidden = first || step === STEP_READY;
  // The first step has no «التالي»: choosing is how it moves on.
  nextBtn.hidden = first || step === STEP_READY || (step === STEP_PERMISSION && !granted);
  laterBtn.hidden = step !== STEP_PERMISSION || granted;
  openSettingsBtn.hidden = step !== STEP_PERMISSION || granted;
  finishBtn.hidden = step !== STEP_READY;
  openRaffBtn.hidden = step !== STEP_READY;
  if (step === STEP_READY) renderSummary();

  const heading = steps.find((section) => section.dataset.step === String(step)).querySelector('.title');
  heading?.setAttribute('tabindex', '-1');
  heading?.focus({ preventScroll: true });
}

nextBtn.addEventListener('click', () => show(Math.min(current + 1, STEP_READY)));
backBtn.addEventListener('click', () => show(Math.max(current - 1, STEP_CONSENT)));
laterBtn.addEventListener('click', () => show(STEP_READY));
el('try-samples').addEventListener('click', () => show(TRIAL));
el('trial-back').addEventListener('click', () => show(STEP_CONSENT));

// ─── The question ─────────────────────────────────────────────────────────

/**
 * «ابدأ الحفظ» or «لاحقًا». If the answer cannot be saved the question stays
 * answerable and says plainly what رفّ is doing meanwhile.
 */
async function answerCaptureConsent(start) {
  const buttons = [captureAccept, captureDecline, trialAccept];
  for (const button of buttons) button.disabled = true;
  captureError.hidden = true;
  captureFailed = false;
  el('figure').classList.remove('is-hidden');
  try {
    await api.answerCaptureConsent(start);
    savedCapture = start;
    renderState();
    show(STEP_CONSENT + 1);
  } catch (err) {
    console.error('raff: the answer about saving was not kept', err);
    captureFailed = true;
    captureError.hidden = false;
    el('figure').classList.add('is-hidden'); // the room the message needs
    renderState();
    show(STEP_CONSENT);
  } finally {
    for (const button of buttons) button.disabled = false;
  }
}

captureAccept.addEventListener('click', () => void answerCaptureConsent(true));
trialAccept.addEventListener('click', () => void answerCaptureConsent(true));
captureDecline.addEventListener('click', () => void answerCaptureConsent(false));

// ─── Language ─────────────────────────────────────────────────────────────

async function chooseLanguage(lang) {
  if (lang === getLanguage()) return;
  el('language-error').hidden = true;
  try {
    await api.updateSettings({ language: lang });
    setLanguage(lang);
  } catch (err) {
    console.error('raff: the language was not saved', err);
    el('language-error').hidden = false;
  }
}

el('language-options').addEventListener('click', (e) => {
  const option = e.target.closest('.language-option');
  if (option) void chooseLanguage(option.dataset.lang);
});

// A radio group: the arrows move to the other language and choose it.
el('language-options').addEventListener('keydown', (e) => {
  if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) return;
  e.preventDefault();
  const options = [...doc.querySelectorAll('.language-option')];
  const other = options.find((option) => option !== doc.activeElement) ?? options[0];
  other.focus();
  void chooseLanguage(other.dataset.lang);
});

// ─── The trial ────────────────────────────────────────────────────────────
// Made-up rows drawn by this page: nothing is read, written or copied.

const SAMPLES = [
  { key: 'address', section: 'pinned' },
  { key: 'meeting', section: 'recent' },
  { key: 'link', section: 'recent' },
  { key: 'thanks', section: 'recent' },
];
let pasted = null; // the key of the sample on the page

function renderTrial() {
  const query = el('trial-search').value.trim().toLowerCase();
  const list = el('trial-list');
  const found = SAMPLES.filter((s) => t(`windows.firstrun.trial.sample.${s.key}`).toLowerCase().includes(query));
  const rows = [];
  for (const section of ['pinned', 'recent']) {
    const inSection = found.filter((s) => s.section === section);
    if (!inSection.length) continue;
    const head = doc.createElement('p');
    head.className = 'trial-section';
    head.textContent = t(`windows.firstrun.trial.${section}`);
    rows.push(head);
    for (const sample of inSection) {
      const row = doc.createElement('button');
      row.type = 'button';
      row.className = 'trial-item';
      row.dataset.sample = sample.key;
      const text = doc.createElement('span');
      text.setAttribute('dir', 'auto');
      text.textContent = t(`windows.firstrun.trial.sample.${sample.key}`);
      row.append(text);
      rows.push(row);
    }
  }
  list.replaceChildren(...rows);
  list.hidden = !found.length;
  el('trial-none').hidden = found.length > 0;
  el('trial-hint').hidden = pasted !== null;
  el('trial-pasted').textContent = pasted ? t(`windows.firstrun.trial.sample.${pasted}`) : '';
}

el('trial-search').addEventListener('input', renderTrial);
el('trial-list').addEventListener('click', (e) => {
  const row = e.target.closest('.trial-item');
  if (!row) return;
  pasted = row.dataset.sample;
  renderTrial();
});

// ─── Optional permission ──────────────────────────────────────────────────

function showPermissionStatus(key, { error = false, retry = false } = {}) {
  permissionStatus.hidden = false;
  permissionStatus.classList.toggle('is-error', error);
  permissionStatus.setAttribute('role', error ? 'alert' : 'status');
  permissionStatus.setAttribute('aria-live', error ? 'assertive' : 'polite');
  permissionMessage = key;
  permissionStatusText.textContent = t(key);
  permissionRetry.hidden = !retry;
  permissionRetry.disabled = false;
}

function hidePermissionStatus() {
  permissionMessage = null;
  permissionStatus.hidden = true;
  permissionRetry.hidden = true;
}

function stopWatcher() {
  if (watcher !== null) window.clearTimeout(watcher);
  watcher = null;
}

function scheduleCheck(delay = POLL_DELAY_MS) {
  stopWatcher();
  watcher = window.setTimeout(() => {
    watcher = null;
    void checkGranted();
  }, delay);
}

function markGranted() {
  granted = true;
  stopWatcher();
  openSettingsBtn.disabled = true;
  laterBtn.disabled = true;
  permissionSteps.hidden = true;
  permissionGranted.hidden = false;
  showPermissionStatus('windows.firstrun.permission.status.granted');
  renderState();
  // The user moves on when ready — a permission is not an answer to anything
  // else, and the window never closes itself.
  if (current === STEP_PERMISSION) show(STEP_PERMISSION);
}

async function checkGranted({ manual = false } = {}) {
  if (checking) return false;
  checking = true;
  permissionRetry.disabled = true;
  if (manual) showPermissionStatus('windows.firstrun.permission.status.checking');

  try {
    const isGranted = await api.axStatus();
    consecutiveFailures = 0;
    if (grantedBeforeAsking === null) grantedBeforeAsking = isGranted;

    if (isGranted) {
      markGranted();
      return true;
    }

    if (manual) {
      showPermissionStatus('windows.firstrun.permission.status.not_yet');
    } else {
      hidePermissionStatus();
    }
    scheduleCheck();
    return false;
  } catch (err) {
    console.error('raff: accessibility status check failed', err);
    consecutiveFailures += 1;
    if (consecutiveFailures >= MAX_CONSECUTIVE_FAILURES) {
      stopWatcher();
      // Optional permission: a failed check is information, never a failure
      // of رفّ, and the step says so.
      showPermissionStatus('windows.firstrun.permission.status.failed', {
        error: true,
        retry: true,
      });
    } else {
      // Back off after transient bridge failures and never overlap requests.
      scheduleCheck(POLL_DELAY_MS * 2 ** (consecutiveFailures - 1));
    }
    return false;
  } finally {
    checking = false;
    if (!permissionRetry.hidden) permissionRetry.disabled = false;
  }
}

openSettingsBtn.addEventListener('click', async () => {
  openSettingsBtn.disabled = true;
  try {
    await api.requestAccessibility(); // registers Raff in the list + system prompt
    await api.openAccessibilitySettings();
    consecutiveFailures = 0;
    hidePermissionStatus();
    scheduleCheck();
  } catch (err) {
    console.error('raff: opening Accessibility settings failed', err);
    showPermissionStatus('windows.firstrun.permission.status.open_failed', { error: true });
  } finally {
    if (!granted) openSettingsBtn.disabled = false;
  }
});

permissionRetry.addEventListener('click', () => {
  consecutiveFailures = 0;
  void checkGranted({ manual: true });
});

// ─── Splash ───────────────────────────────────────────────────────────────

// The mark and its line, over step 1 (already shown and focused beneath it).
// It lifts by itself, or at once on the first key or press — which does
// nothing else: the key is consumed (⌘ shortcuts excepted), and the click
// that completes the press is swallowed, since the splash is click-through by
// then and it would land on whatever lies beneath.
const splash = el('splash');
function swallowClick(e) {
  e.preventDefault();
  e.stopPropagation();
}
function liftSplash(e) {
  if (splash.classList.contains('is-done')) return;
  splash.classList.add('is-done');
  window.removeEventListener('keydown', liftSplash, true);
  window.removeEventListener('pointerdown', liftSplash, true);
  if (e?.type === 'pointerdown') {
    window.addEventListener('click', swallowClick, { capture: true, once: true });
    // A press that ends in no click (dragged off) must not eat the next one.
    window.addEventListener(
      'pointerup',
      () => setTimeout(() => window.removeEventListener('click', swallowClick, true), 0),
      { capture: true, once: true }
    );
  }
  if (e?.type === 'keydown' && !e.metaKey && !e.ctrlKey) {
    e.preventDefault();
    e.stopPropagation();
  }
}
window.addEventListener('keydown', liftSplash, true);
window.addEventListener('pointerdown', liftSplash, true);
window.setTimeout(liftSplash, Number(splash.dataset.duration) || 0);

// ─── Ready ────────────────────────────────────────────────────────────────

function renderSummary() {
  const state = savedCapture ? 'on' : 'off';
  el('completion-before').textContent = t(`windows.firstrun.ready.${state}.before`);
  el('completion-after').textContent = t(`windows.firstrun.ready.${state}.after`);
  const lines = [
    [savedCapture, t(`windows.firstrun.ready.capture.${state}`)],
    [granted, t(`windows.firstrun.ready.paste.${granted ? 'on' : 'off'}`)],
  ];
  el('completion-summary').replaceChildren(
    ...lines.map(([on, text]) => {
      const li = doc.createElement('li');
      li.classList.toggle('is-on', on);
      li.append(createIcon(on ? CHECK : CLEAR), doc.createTextNode(text));
      return li;
    })
  );
}

async function finishFirstRun({ openPanel = false } = {}) {
  finishBtn.disabled = true;
  openRaffBtn.disabled = true;
  el('finish-error').hidden = true;
  try {
    await api.firstrunDone(openPanel);
  } catch (err) {
    console.error('raff: finishing first run failed', err);
    el('finish-error').hidden = false;
    finishBtn.disabled = false;
    openRaffBtn.disabled = false;
  }
}

finishBtn.addEventListener('click', () => void finishFirstRun());
// The panel opens from Rust, after the welcome is marked done and before it
// closes: never over a welcome showing that it could not be finished, and
// not from a page that closing is about to take away (026 ج3).
openRaffBtn.addEventListener('click', () => void finishFirstRun({ openPanel: true }));

// Watch from the start: the user may grant the permission directly in System
// Settings without ever pressing the button. Self-scheduling after each
// settled request prevents overlapping IPC calls.
onLanguageChange(renderAll);
renderAll();
show(STEP_CONSENT);
scheduleCheck(0);
api
  .getSettings()
  .then(({ settings }) => {
    syncLanguage(settings);
    if (typeof settings?.captureEnabled === 'boolean') savedCapture = settings.captureEnabled;
    renderState();
  })
  .catch(() => {}); // unreadable: assume off, as a new install is
