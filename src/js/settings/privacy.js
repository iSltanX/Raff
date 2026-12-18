// «الخصوصية»: the optional paste permission, what is never saved, the
// excluded apps, each app's own policy (4.1, `privacy/policies-ui.js`), and
// reading the text in pictures (IMP-09/IMP-10, both experimental and off by
// default).

import { t } from '../i18n.js';
import { appListManager } from './apps.js';
import { mountPolicies, render as renderPolicies } from '../privacy/policies-ui.js';
import { askForAccessibility, el, save, setChecked, setText } from './core.js';

/** The permission is a state worth showing either way: granted is the answer
 *  to "is auto-paste going to work?", and missing is the answer to "why did
 *  it stop?". Only the action disappears once there is nothing left to do. */
function renderAccessibility(trusted) {
  setText(el('accessibility-sub'), t(trusted ? 'settings.privacy.ax.granted' : 'settings.privacy.ax.missing'));
  el('accessibility-action').hidden = trusted;
  el('accessibility-status').hidden = false;
}

let excludedApps = null;

/** Wires «الخصوصية» in a new window. */
export function mount() {
  el('accessibility-action').addEventListener('click', askForAccessibility);
  el('concealed-toggle').addEventListener('click', () =>
    save((current) => ({ respectConcealed: !current.respectConcealed }))
  );
  el('secrets-toggle').addEventListener('click', () =>
    save((current) => ({ skipSecrets: !current.skipSecrets }))
  );
  el('ocr-toggle').addEventListener('click', () => save((current) => ({ ocrEnabled: !current.ocrEnabled })));

  // What is copied from these, while in front, is not saved.
  excludedApps = appListManager({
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
      show: 'settings.privacy.excluded.show',
      hide: 'settings.privacy.excluded.hide',
      already: 'settings.privacy.excluded.already',
      example: 'com.apple.Notes',
    },
  });
  mountPolicies();
}

/** Redraws «الخصوصية» from the settings just read. */
export function render(answer) {
  const { settings } = answer;
  renderAccessibility(answer.axTrusted === true);
  setChecked('concealed-toggle', settings.respectConcealed);
  setChecked('secrets-toggle', settings.skipSecrets === true);
  setChecked('ocr-toggle', settings.ocrEnabled === true);
  excludedApps.render();
  renderPolicies();
}
