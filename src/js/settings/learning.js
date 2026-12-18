// «التعلّم» (at the end of «الالتقاط» since «الرفوف» took its tab, ت١٠٨):
// the switch, what رفّ has counted so far, and clearing it. Says what it does
// — counts — and nothing more.

import { api } from '../store.js';
import { formatNumber, t } from '../i18n.js';
import { metaLine } from '../logic.js';
import { el, save, setChecked, setText, showDataStatus } from './core.js';

let showLearningBtn = null;
let view = null;
/** The switch of «الأكثر استخدامًا», which this module makes (4.2). */
let usageToggle = null;

function drawToggle() {
  setText(showLearningBtn, t(view.hidden ? 'settings.learning.show' : 'settings.learning.hide'));
  showLearningBtn.setAttribute('aria-label', t(view.hidden ? 'settings.learning.showLabel' : 'settings.learning.hideLabel'));
}

/** «الأكثر استخدامًا» (4.2): its switch, under «التعلّم», which it rests
 *  on. Kept by Rust with the ignored suggestions, not in the settings. */
function usageRow() {
  const make = (tag, className, key) => {
    const node = document.createElement(tag);
    node.className = className;
    if (key) {
      node.setAttribute('data-i18n', key);
      node.textContent = t(key);
    }
    return node;
  };
  const row = make('div', 'row');
  const toggle = make('button', 'switch');
  toggle.type = 'button';
  toggle.id = 'usage-toggle';
  toggle.setAttribute('role', 'switch');
  toggle.setAttribute('aria-checked', 'false');
  toggle.setAttribute('aria-labelledby', 'usage-label');
  toggle.setAttribute('aria-describedby', 'usage-sub');
  toggle.append(make('span', 'switch-knob'));
  const words = make('div', 'row-label');
  const title = make('span', 'label-title', 'usage.settings.toggle');
  title.id = 'usage-label';
  const sub = make('span', 'label-sub', 'usage.settings.sub');
  sub.id = 'usage-sub';
  title.dir = sub.dir = 'auto';
  words.append(title, sub);
  row.append(toggle, words);
  usageToggle = toggle;
  toggle.addEventListener('click', async () => {
    const next = toggle.getAttribute('aria-checked') !== 'true';
    toggle.disabled = true;
    try {
      await api.setUsageSection(next);
      toggle.setAttribute('aria-checked', String(next));
    } catch (err) {
      console.error('raff: usage section not saved', err);
      showDataStatus(t('usage.settings.failed'), { error: true, duration: 6000 });
    } finally {
      toggle.disabled = false;
    }
  });
  return row;
}

/** The switch as Rust holds it, read once: only this window changes it, and
 *  a capture must cost this window no more than its one read. */
async function readUsage(toggle) {
  try {
    const answer = await api.getUsage();
    toggle.setAttribute('aria-checked', String(Boolean(answer?.enabled)));
  } catch (err) {
    console.error('raff: usage not read', err);
  }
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
  el('learning-toggle').closest('.row').after(usageRow());
  void readUsage(usageToggle);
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
  // With learning off the section has nothing to show.
  usageToggle.disabled = !answer.settings.learningEnabled;
  drawToggle();
}
