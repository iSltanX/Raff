// «التعلّم» (at the end of «الالتقاط» since «الرفوف» took its tab, ت١٠٨):
// the switch, what رفّ has counted so far, and clearing it. Says what it does
// — counts — and nothing more.

import { api } from '../store.js';
import { formatNumber, t } from '../i18n.js';
import { metaLine } from '../logic.js';
import { el, save, setChecked, setText, showDataStatus } from './core.js';

let showLearningBtn = null;
let view = null;

function drawToggle() {
  setText(showLearningBtn, t(view.hidden ? 'settings.learning.show' : 'settings.learning.hide'));
  showLearningBtn.setAttribute('aria-label', t(view.hidden ? 'settings.learning.showLabel' : 'settings.learning.hideLabel'));
}

/**
 * Draws the summary, or says why it could not be drawn: a refusal must not
 * leave a rejected promise and a blank box.
 */
async function showLearning() {
  try {
    await renderLearning();
  } catch (err) {
    console.error('raff: learning summary failed', err);
    const message = document.createElement('div');
    message.className = 'learning-empty';
    message.textContent = t('settings.learning.failed');
    const retry = document.createElement('button');
    retry.type = 'button';
    retry.className = 'inline-retry';
    retry.id = 'retry-learning';
    retry.textContent = t('settings.common.retry');
    retry.addEventListener('click', () => void showLearning());
    view.replaceChildren(message, retry);
  }
}

async function renderLearning() {
  const items = await api.learningSummary();
  view.replaceChildren();
  if (items.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'learning-empty';
    empty.textContent = t('settings.learning.empty');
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
    counts.textContent = t('settings.learning.counts', {
      copies: formatNumber(item.copyCount),
      pastes: formatNumber(item.pasteCount),
      when: metaLine({ createdAt: item.lastUsedAt, sourceApp: '' }),
    });
    // The space is not laid out between flex items, but it keeps the clip
    // and its counts two words for a screen reader and for copied text.
    row.append(text, ' ', counts);
    view.append(row);
  }
}

/** The summary again, when it is open: after the history is cleared. */
export async function refreshLearning() {
  if (view && !view.hidden) await renderLearning();
}

// ─── A two-step destructive button ────────────────────────────────────────
// Pressed once it asks, pressed again it acts; fine for the learning
// signals, which are reversible in practice.

function confirmButton(id, labelKey, confirmKey, action, errorKey) {
  const button = el(id);
  let armed = false;
  let timer = null;
  const show = (key) => {
    button.textContent = t(key);
    button.setAttribute('aria-label', t(key));
  };
  button.addEventListener('click', async () => {
    if (!armed) {
      armed = true;
      show(confirmKey);
      timer = setTimeout(() => {
        armed = false;
        show(labelKey);
      }, 3000);
      return;
    }
    clearTimeout(timer);
    armed = false;
    show(labelKey);
    button.disabled = true;
    try {
      await action();
    } catch (err) {
      console.error(`raff: ${id} failed`, err);
      showDataStatus(t(errorKey), { error: true, duration: 6000 });
    } finally {
      button.disabled = false;
    }
  });
}

/** Wires «التعلّم» in a new window. */
export function mount() {
  showLearningBtn = el('show-learning');
  view = el('learning-view');
  el('learning-toggle').addEventListener('click', () =>
    save((current) => ({ learningEnabled: !current.learningEnabled }))
  );
  showLearningBtn.addEventListener('click', async () => {
    view.hidden = !view.hidden;
    showLearningBtn.setAttribute('aria-expanded', String(!view.hidden));
    drawToggle();
    if (!view.hidden) await showLearning();
  });

  confirmButton(
    'clear-learning',
    'settings.learning.clear.button',
    'settings.learning.clear.confirm',
    async () => {
      await api.clearLearning();
      try {
        await refreshLearning();
      } catch (err) {
        console.error('raff: learning summary refresh failed', err);
        showDataStatus(t('settings.learning.clear.refreshFailed'), { error: true, duration: 6000 });
        return;
      }
      // Said either way: folded, the summary shows nothing that changed.
      showDataStatus(t('settings.learning.clear.done'));
    },
    'settings.learning.clear.failed'
  );
}

/** Redraws «التعلّم» from the settings just read. */
export function render(answer) {
  setChecked('learning-toggle', answer.settings.learningEnabled);
  drawToggle();
}
