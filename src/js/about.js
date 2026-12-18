// The «عن رفّ» window — Figma «07 — Product UI» About 270:596.
//
// Everything on this window is static except three things: the compact version
// label (read from the running app), the repository control (the URL
// lives in Rust — nothing but the command name crosses IPC), and the update
// check, which reports its outcome as one short line under the button. The
// full download/install/restart cycle is deliberately NOT reimplemented here;
// that lives in the update window (js/update-flow.js).

import { api } from './store.js';
import { onLanguageChange, syncLanguage, t } from './i18n.js';

// The native WKWebView menu is English ("Reload") — never shown in Raff.
window.addEventListener('contextmenu', (e) => e.preventDefault());

const doc = document;
const el = (id) => doc.getElementById(id);
const shellEl = el('about');
const versionEl = el('app-version');
const statusEl = el('update-status');
const updateBtn = el('update-btn');

// The outcome is always one of these short lines. A raw message from the
// updater is never rendered: it can be long enough to upset the designed
// vertical rhythm, and it is not the interface's wording. Same rule as the
// panel's failure view.
let version = '';
let status = null; // { key, params } of the line under the button

/** Every word of the page, in the interface language. */
function translate() {
  for (const node of doc.querySelectorAll('[data-i18n]')) node.textContent = t(node.dataset.i18n);
  for (const node of doc.querySelectorAll('[data-i18n-label]')) node.setAttribute('aria-label', t(node.dataset.i18nLabel));
  for (const node of doc.querySelectorAll('[data-i18n-title]')) node.setAttribute('title', t(node.dataset.i18nTitle));
  doc.title = t('windows.about.title');
  if (version) versionEl.textContent = t('windows.about.version', { version });
  if (status) statusEl.textContent = t(status.key, status.params);
}

// ─── Window chrome ────────────────────────────────────────────────────────

function closeWindow() {
  // Outside Tauri (design review in a browser) there is no native window.
  window.__TAURI__?.window.getCurrentWindow().close();
}

el('about-close').addEventListener('click', closeWindow);

window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') closeWindow();
});

// ─── Version (2:8070) ─────────────────────────────────────────────────────

async function loadVersion() {
  try {
    // The settings payload carries the version; the state would bring every
    // clip along with it.
    const payload = (await api.getSettings()) ?? {};
    syncLanguage(payload.settings);
    if (!payload.version) return; // no version, no line — never a fake number
    version = payload.version;
    translate();
  } catch {
    // A version we could not read is simply not shown.
  }
}

// ─── Repository (7:1610) ──────────────────────────────────────────────────

el('repo-link').addEventListener('click', (e) => {
  e.preventDefault();
  api.openRepository().catch(() => {});
});

el('privacy-link').addEventListener('click', () => {
  api.openPrivacyPolicy().catch(() => {});
});

el('report-btn').addEventListener('click', () => {
  api.openReport().catch(() => {});
});

// ─── Update check — Actions-Bottom (2:8072) ───────────────────────────────

// The line stays rendered (its room is reserved): a live region unhidden and
// filled in the same tick is often missed by VoiceOver.
// Its tone repeats what the words say (Figma 45:6180): success, danger, or
// none while checking.
function setStatus(key, tone = '', params) {
  status = { key, params };
  statusEl.textContent = t(key, params);
  if (tone) statusEl.dataset.tone = tone;
  else delete statusEl.dataset.tone;
  shellEl.classList.toggle('has-status', Boolean(key));
}

let checking = false;

updateBtn.addEventListener('click', async () => {
  if (checking) return;
  checking = true;
  updateBtn.disabled = true;
  setStatus('windows.about.update.checking');
  try {
    const result = await api.checkForUpdate();
    if (result?.status === 'available' && result.version) {
      setStatus('windows.about.update.available', 'accent', { version: result.version });
      api.openUpdates?.().catch(() => {});
    } else if (result?.status === 'upToDate') {
      setStatus('windows.about.update.uptodate', 'success');
    } else {
      setStatus('windows.about.update.failed', 'danger');
    }
  } catch {
    setStatus('windows.about.update.failed', 'danger');
  } finally {
    checking = false;
    updateBtn.disabled = false;
  }
});

onLanguageChange(translate);
translate();
loadVersion();
