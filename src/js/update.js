// Standalone update window: no tabs, no settings — just the update cycle.
// All state/API logic lives in the shared `update-flow.js` module (also used
// by the Settings «حول» tab); this file only owns this window's rendering
// and the tray menu's consume-once intent.

import { api, on } from './store.js';
import { formatNumber, onLanguageChange, t } from './i18n.js';
import { releaseDate } from './logic.js';
import { createUpdateFlow } from './update-flow.js';

// The native WKWebView menu is English ("Reload") — never shown in Raff.
window.addEventListener('contextmenu', (e) => e.preventDefault());

const doc = document;
const el = (id) => doc.getElementById(id);
const updateWindowEl = el('update-window');
const statusEl = el('u-status');
const subEl = el('u-sub');
const availableEl = el('u-available');
const newVersionEl = el('u-new-version');
const dateEl = el('u-date');
const notesEl = el('u-notes');
const progressEl = el('u-progress');
const barEl = el('u-bar');
const barFillEl = el('u-bar-fill');
const okBtn = el('u-ok');
const laterBtn = el('u-later');
const downloadBtn = el('u-download');
const restartBtn = el('u-restart');
const retryBtn = el('u-retry');

let lastErrorFrom = 'check';
let shown = null; // [state, data] on screen, to say again in another language

// ─── Window sizing ─────────────────────────────────────────────────────────
// Two fixed heights, never a continuous per-pixel resize: the "compact" tier
// (checking/uptodate/installed — no version box) fits Rust's initial
// 280px build size exactly, so opening the window never jumps. "Expanded"
// kicks in whenever the version/notes region is present. This includes a
// download/install error: that state deliberately keeps the release context
// visible above its error and retry action, so shrinking it back to 280px
// would clip the bottom controls. A failed check or restart has no version
// box — one line and a button — and stays compact. A resize only fires when
// the tier actually changes, so available→downloading→error remains one
// single grow.
const COMPACT_HEIGHT = 280;
const EXPANDED_HEIGHT = 430;
const EXPANDED_STATES = new Set(['available', 'downloading', 'installing']);
let currentTier = 'compact'; // matches the window's built size — see commands.rs

function resizeForState(state, data) {
  const showsRelease = EXPANDED_STATES.has(state) || (state === 'error' && data.from === 'download');
  const tier = showsRelease ? 'expanded' : 'compact';
  if (tier === currentTier) return;
  currentTier = tier;
  const tauriWindow = window.__TAURI__?.window;
  const dpi = window.__TAURI__?.dpi;
  if (!tauriWindow || !dpi) return; // browser mock — no native window to resize
  const height = tier === 'expanded' ? EXPANDED_HEIGHT : COMPACT_HEIGHT;
  tauriWindow
    .getCurrentWindow()
    .setSize(new dpi.LogicalSize(360, height))
    .catch((err) => console.error('raff: update window resize failed', err));
}

function setProgress(percent) {
  if (percent == null) {
    barEl.classList.add('indeterminate');
    barFillEl.style.width = '';
    barEl.removeAttribute('aria-valuenow');
    barEl.setAttribute('aria-valuetext', t('windows.update.progress.unknown'));
  } else {
    const numeric = Number(percent);
    if (!Number.isFinite(numeric)) {
      setProgress(null);
      return;
    }
    const normalized = Math.max(0, Math.min(100, numeric));
    barEl.classList.remove('indeterminate');
    barFillEl.style.width = `${normalized}%`;
    barEl.setAttribute('aria-valuenow', String(normalized));
    barEl.setAttribute('aria-valuetext', formatNumber(normalized / 100, { style: 'percent' }));
  }
}

function render(state, data = {}) {
  shown = [state, data];
  const hadFocus = updateWindowEl.contains(document.activeElement);
  paint(state, data);
  keepFocus(hadFocus);
}

/** Each state hides the last one's buttons, the pressed one among them: focus
 * moves to what this state offers, or to the status line saying what is
 * happening — never to <body> (IMP-08). Parked on the status line, it moves
 * on as soon as there is something to press. */
function keepFocus(hadFocus) {
  const active = document.activeElement;
  const lost = !active || active === document.body || active.closest('[hidden]') || active === statusEl;
  if (!hadFocus || !lost) return;
  const next = [restartBtn, downloadBtn, retryBtn, okBtn, laterBtn].find((button) => !button.hidden);
  if (next) {
    next.focus();
  } else if (active !== statusEl) {
    statusEl.tabIndex = -1;
    statusEl.focus();
  }
}

/** The status line is a live region, and now also where focus may rest:
 * rewriting it with the same words on every progress event would have it
 * announced again each time. */
function say(text) {
  if (statusEl.textContent !== text) statusEl.textContent = text;
}

function paint(state, data) {
  resizeForState(state, data);
  updateWindowEl.setAttribute(
    'aria-busy',
    String(state === 'checking' || state === 'downloading' || state === 'installing')
  );
  availableEl.hidden = true;
  progressEl.hidden = true;
  barEl.classList.remove('indeterminate');
  barEl.removeAttribute('aria-valuenow');
  barEl.removeAttribute('aria-valuetext');
  okBtn.hidden = true;
  laterBtn.hidden = true;
  subEl.textContent = '';
  downloadBtn.hidden = true;
  restartBtn.hidden = true;
  retryBtn.hidden = true;
  statusEl.classList.remove('error');
  statusEl.setAttribute('role', 'status');
  statusEl.setAttribute('aria-live', 'polite');

  switch (state) {
    case 'checking':
      say(t('windows.update.checking'));
      subEl.textContent = t('windows.update.checking.sub');
      break;

    case 'uptodate':
      say(data.currentVersion
        ? t('windows.update.uptodate.version', { version: String(data.currentVersion) })
        : t('windows.update.uptodate'));
      okBtn.hidden = false;
      break;

    case 'available':
      say(t('windows.update.available'));
      subEl.textContent = t('windows.update.available.sub');
      availableEl.hidden = false;
      newVersionEl.textContent = t('windows.update.version', { version: String(data.version) });
      {
        const published = releaseDate(data.date);
        dateEl.hidden = !published;
        if (published) dateEl.textContent = t('windows.update.date', { date: published });
      }
      notesEl.hidden = !data.notes;
      notesEl.textContent = data.notes || ''; // textContent → untrusted-safe
      downloadBtn.hidden = false;
      laterBtn.hidden = false;
      break;

    case 'downloading':
      availableEl.hidden = false; // keep the version context visible
      progressEl.hidden = false;
      setProgress(data.percent ?? null);
      say(t('windows.update.downloading'));
      break;

    case 'installing':
      availableEl.hidden = false;
      progressEl.hidden = false;
      setProgress(null); // install has no byte progress
      say(t('windows.update.installing'));
      break;

    case 'installed':
      say(t('windows.update.installed'));
      subEl.textContent = t('windows.update.installed.sub');
      restartBtn.hidden = false;
      laterBtn.hidden = false;
      break;

    case 'error':
      statusEl.classList.add('error');
      statusEl.setAttribute('role', 'alert');
      statusEl.setAttribute('aria-live', 'assertive');
      say(data.message || t('windows.update.error'));
      lastErrorFrom = data.from || 'check';
      if (lastErrorFrom === 'restart') {
        // The appropriate retry for a failed restart is the restart button
        // itself — the update is still staged, Rust just refused/failed it.
        restartBtn.hidden = false;
      } else {
        if (lastErrorFrom === 'download') availableEl.hidden = false; // keep version visible while retrying
        retryBtn.hidden = false;
      }
      break;

    default:
      say(t('windows.update.checking'));
      subEl.textContent = t('windows.update.checking.sub');
  }
}

// ─── Words ─────────────────────────────────────────────────────────────────

/** The page's fixed words, then what the current state says. */
function translate() {
  for (const node of doc.querySelectorAll('[data-i18n]')) node.textContent = t(node.dataset.i18n);
  for (const node of doc.querySelectorAll('[data-i18n-label]')) node.setAttribute('aria-label', t(node.dataset.i18nLabel));
  doc.title = t('windows.update.title');
  if (shown) paint(...shown);
}
onLanguageChange(translate);
translate();

const flow = createUpdateFlow({ onChange: render });

const closeWindow = () => window.__TAURI__?.window.getCurrentWindow().close();
okBtn.addEventListener('click', closeWindow);
laterBtn.addEventListener('click', closeWindow);
// Escape leaves as the buttons do. Closing only hides this window (main.rs),
// so a download or a staged restart is still there when it is reopened.
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
  e.preventDefault();
  closeWindow();
});
downloadBtn.addEventListener('click', () => flow.download());
restartBtn.addEventListener('click', () => flow.restart());
retryBtn.addEventListener('click', () => {
  if (lastErrorFrom === 'download') flow.download();
  else flow.check();
});

// ─── Menu entry point «التحقق من وجود تحديثات…» ─────────────────────────────
// The tray item opens/focuses this window (never Settings) and asks it to run
// the shared manual-check flow. The Rust intent flag is claimed by whichever
// path arrives first for a given menu click — this on-load poll (freshly
// created window) or the event below (already-open window) — so the request
// is never lost and the check never runs twice. If an operation is already
// running, or an update is staged awaiting restart, the current state is
// simply left on screen instead of starting a new check.
async function claimMenuIntent() {
  try {
    const intent = await api.consumeUpdateIntent();
    // `true`: check. An object: the version Settings or About just found,
    // shown as it is rather than asked for again (audit 022 ج2).
    if (intent === true) flow.checkIfIdle();
    else if (intent && typeof intent === 'object') flow.showFound(intent);
  } catch (err) {
    console.error('raff: update-intent claim failed', err);
  }
}
on('raff://open-updates', claimMenuIntent);
claimMenuIntent();
