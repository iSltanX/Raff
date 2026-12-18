// App lists: «التطبيقات المستبعَدة» (`privacy.js`) and «بلا استعادة»
// (`racks.js`). One editor for both: the apps running now in a picker, any
// other by its bundle id, and a remove button on each row. Each saves its own
// list. App names and bundle ids are the apps' own: written as text, never
// translated.

import { api } from '../store.js';
import { t } from '../i18n.js';
import { CLEAR, createIcon } from '../icons.js';
import { el, save, state } from './core.js';

/**
 * `words` are keys: `show` and `hide` (the toggle's names), `already` (the
 * id is listed), and `example`, an id shown as it is.
 */
export function appListManager({ ids, read, patch, words }) {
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
  const listed = () => read(state.settings) ?? [];

  /** The toggle's words follow whether the list is open, in the language. */
  function drawToggle() {
    const text = t(manager.hidden ? 'settings.apps.manage' : 'settings.apps.hide');
    if (toggle.textContent !== text) toggle.textContent = text;
    toggle.setAttribute('aria-label', t(manager.hidden ? words.show : words.hide));
  }

  toggle.addEventListener('click', async () => {
    manager.hidden = !manager.hidden;
    toggle.setAttribute('aria-expanded', String(!manager.hidden));
    drawToggle();
    if (!manager.hidden) await populate();
  });

  function render() {
    drawToggle();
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
      remove.title = t('settings.apps.remove');
      remove.setAttribute('aria-label', t('settings.apps.removeNamed', { id: bundleId }));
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
        empty.textContent = t('settings.apps.noneRunning');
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
      showManualError(t(words.already));
      return;
    }

    const saved = await save(added(bundleId));

    if (!saved) {
      // `validate_settings` refused it, and the reload has already put the
      // list back the way it was. Said in Raff's own words rather than
      // passing the backend's string through.
      showManualError(t('settings.apps.invalidId', { example: words.example }));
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
