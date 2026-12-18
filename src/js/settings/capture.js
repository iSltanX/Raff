// «الالتقاط»: whether رفّ saves what is copied, how much, for how long, and
// clearing the history. The backup and learning groups on this page are
// `backup.js` and `learning.js`.

import { api } from '../store.js';
import { formatNumber, plural, t } from '../i18n.js';
import { ALERT, CAPTURE_OFF, PAUSE, createIcon } from '../icons.js';
import { askConfirm } from './dialog.js';
import { el, hooks, save, setChecked, setText, showDataStatus } from './core.js';
import { refreshLearning } from './learning.js';

let clearHistoryBtn = null;

/**
 * What capture is actually doing, worst first: stopped by a fault, turned
 * off, or paused. Hidden while رفّ is saving. One action where one helps.
 */
function renderCaptureStatus(answer) {
  const row = el('capture-status');
  const action = el('capture-status-action');
  const pause = answer.capturePause ?? { kind: 'off' };
  let status = null;
  if (answer.captureAlive === false) {
    status = {
      tone: 'danger',
      icon: ALERT,
      text: t('settings.capture.status.stopped'),
      label: t('settings.capture.status.restart'),
      run: () => api.restartApp(),
    };
  } else if (answer.unreadableSettings) {
    // No action of its own: the capture switch just above is the confirmation.
    status = { tone: 'danger', icon: ALERT, text: t('settings.capture.status.unreadable') };
  } else if (answer.settings?.captureEnabled === false) {
    status = { tone: 'info', icon: CAPTURE_OFF, text: t('settings.capture.status.off') };
  } else if (pause.kind && pause.kind !== 'off') {
    const text =
      pause.kind === 'skipNext'
        ? t('settings.capture.status.skipNext')
        : pause.kind === 'timed' && pause.minutesLeft
          ? t('settings.capture.status.pausedFor', { minutes: formatNumber(pause.minutesLeft) })
          : t('settings.capture.status.paused');
    status = { tone: 'warning', icon: PAUSE, text, label: t('settings.capture.status.resume'), run: () => api.resumeCapture() };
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
          .then(() => hooks.load())
          .catch(() => showDataStatus(t('settings.status.requestFailed'), { error: true, duration: 6000 }))
          .finally(() => {
            action.disabled = false;
          });
      }
    : null;
}

/** Wires «الالتقاط» in a new window. */
export function mount() {
  clearHistoryBtn = el('clear-history');
  el('capture-toggle').addEventListener('click', () =>
    save((current) => ({ captureEnabled: !current.captureEnabled }))
  );
  el('history-limit').addEventListener('change', (e) => save({ historyLimit: Number(e.target.value) }));
  el('retention').addEventListener('change', (e) => save({ retentionDays: Number(e.target.value) }));
  el('paste-permission-icon').replaceChildren(createIcon(ALERT));


  // Wiped clipboard content is unrecoverable, so «مسح سجل الحافظة» gets an
  // explicit dialog that names the consequence.
  clearHistoryBtn.addEventListener('click', async () => {
    if (!(await askConfirm(el('confirm-overlay')))) return;
    clearHistoryBtn.disabled = true;
    try {
      await api.clearHistory();
    } catch (err) {
      console.error('raff: clearing history failed', err);
      showDataStatus(t('settings.capture.clear.failed'), { error: true, duration: 6000 });
      clearHistoryBtn.disabled = false;
      return;
    }
    // The learning summary is drawn from the same items, so a visible one would
    // otherwise keep showing rows that no longer exist.
    await refreshLearning().catch((err) => console.error('raff: learning summary refresh failed', err));
    showDataStatus(t('settings.capture.clear.done'));
    clearHistoryBtn.disabled = false;
  });
}

/** The history can be cleared only once the settings are read. */
export function setInteractive(ready) {
  clearHistoryBtn.disabled = !ready;
}

/** Redraws «الالتقاط» from the settings just read. */
export function render(answer) {
  const { settings } = answer;
  setChecked('capture-toggle', settings.captureEnabled);
  // The switch is the request; this row is the outcome — the same status, in
  // the same words, as the panel strip and the menu bar.
  renderCaptureStatus(answer);
  el('paste-permission').hidden = answer.pastePermissionNeeded !== true;
  // The counts are numbers the app makes: 123 digits, the noun the
  // language gives them.
  const limit = el('history-limit');
  for (const option of limit.options) setText(option, plural('core.count.items', Number(option.value)));
  limit.value = String(settings.historyLimit);
  el('retention').value = String(settings.retentionDays ?? 0);
}
