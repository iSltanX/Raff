// «حول»: the version, checking for an update, reporting a problem, copying
// the diagnostics, and the links out.

import { api } from '../store.js';
import { t } from '../i18n.js';
import { el, setText } from './core.js';

// «نسخ» puts the diagnostics JSON on the clipboard through Rust (which skips
// its own write, so رفّ does not capture it). Nothing is sent. The row's own
// line says what happened, then goes back to saying what is included.
let diagnosticsSub = null;
let diagnosticsStatus = null;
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

let checkingForUpdate = false;

/** Wires «حول» in a new window. */
export function mount() {
  el('open-about').addEventListener('click', () => api.openAbout());
  el('settings-repo').addEventListener('click', () => api.openRepository().catch(() => {}));
  el('settings-privacy-policy').addEventListener('click', () => api.openPrivacyPolicy().catch(() => {}));
  el('settings-report').addEventListener('click', () => api.openReport().catch(() => {}));

  const diagnosticsBtn = el('settings-diagnostics');
  diagnosticsSub = el('settings-diagnostics-sub');
  diagnosticsStatus = el('settings-diagnostics-status');
  copyingDiagnostics = false;
  diagnosticsBtn.addEventListener('click', async () => {
    // A guard, not `disabled`: disabling the focused button would drop focus.
    if (copyingDiagnostics) return;
    copyingDiagnostics = true;
    try {
      await api.diagnosticsCopy();
      showDiagnosticsStatus(t('settings.about.diagnostics.copied'));
    } catch (err) {
      console.error('raff: copying diagnostics failed', err);
      showDiagnosticsStatus(t('settings.about.diagnostics.failed'), { error: true });
    } finally {
      copyingDiagnostics = false;
      diagnosticsTimer = window.setTimeout(() => showDiagnosticsStatus(''), 4000);
    }
  });

  const settingsUpdateBtn = el('settings-update');
  const settingsUpdateStatus = el('settings-update-status');
  checkingForUpdate = false;
  settingsUpdateBtn.addEventListener('click', async () => {
    if (checkingForUpdate) return;
    checkingForUpdate = true;
    settingsUpdateBtn.disabled = true;
    settingsUpdateStatus.textContent = t('settings.about.update.checking');
    try {
      const result = await api.checkForUpdate();
      if (result?.status === 'available' && result.version) {
        settingsUpdateStatus.textContent = t('settings.about.update.available', { version: `\u2066${result.version}\u2069` });
        // The install flow lives in the update window; take the user there.
        api.openUpdates?.().catch(() => {});
      } else if (result?.status === 'upToDate') {
        settingsUpdateStatus.textContent = t('settings.about.update.upToDate');
      } else {
        settingsUpdateStatus.textContent = t('settings.about.update.failed');
      }
    } catch {
      settingsUpdateStatus.textContent = t('settings.about.update.failed');
    } finally {
      checkingForUpdate = false;
      settingsUpdateBtn.disabled = false;
    }
  });
}

/** Redraws «حول»: the version, as the About window says it (Figma 269:593). */
export function render(answer) {
  const version = answer?.version;
  setText(el('settings-version'), version ? t('settings.about.version', { version: `\u2066${version}\u2069` }) : '');
}
