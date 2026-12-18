// Settings window: reads the store, writes back only the fields that change.
//
// Figma «07 — Product UI · Settings» (268:8, 269:343): a compact macOS
// preferences toolbar, one page at a time, grouped cards.
//
// This file is the entry: it loads and redraws. Each tab is a module of its
// own in `settings/` — `general` `language` `capture` `privacy` `racks`
// `learning` `backup` `import` `about`, and `transforms`, registered hidden
// for a later phase — over `settings/core.js`, which holds the settings, the
// save queue and the page's texts (`src/locales/{ar,en}/settings.json`).

import { api, on } from './store.js';
import { onLanguageChange, syncLanguage, t } from './i18n.js';
import { applyTexts, el, hooks, resetState, showDataStatus, state } from './settings/core.js';
import * as tabs from './settings/tabs.js';
import * as general from './settings/general.js';
import * as language from './settings/language.js';
import * as capture from './settings/capture.js';
import * as privacy from './settings/privacy.js';
import * as racks from './settings/racks.js';
import * as learning from './settings/learning.js';
import * as backup from './settings/backup.js';
import * as importer from './settings/import.js';
import * as about from './settings/about.js';
import * as transforms from './settings/transforms.js';
import { cancelDialog } from './settings/dialog.js';
import { followPresentation, onPresentationChange, presenting } from './presentation/state.js';

// The native WKWebView menu is English ("Reload") — never shown in Raff.
window.addEventListener('contextmenu', (e) => e.preventDefault());

/** What macOS does with a shared shortcut that is not an edit command:
 *  Spotlight and the app switcher (ت١١٧). Null for ⌘C and its kin. */
export function sharedUse(accel) {
  if (accel === 'super+space') return t('settings.hotkey.use.spotlight');
  if (accel === 'super+tab') return t('settings.hotkey.use.appSwitcher');
  return null;
}

// Each module wires its own controls in this window; then the page's texts,
// in the language the window opened in, and again on each change, with
// everything drawn from the settings.
resetState();
hooks.sharedUse = sharedUse;
transforms.mount();
tabs.mount();
general.mount();
language.mount();
capture.mount();
privacy.mount();
racks.mount();
learning.mount();
backup.mount();
importer.mount();
about.mount();
applyTexts();
hooks.languageOff();
hooks.languageOff = onLanguageChange(() => {
  applyTexts();
  void load().catch((err) => console.error('raff: redrawing in the new language failed', err));
});

tabs.openInitialTab();

// «وضع العرض» (5.1): Settings follows the switch as the panel does. The racks'
// cards redraw masked, and the import's review closes — cancelled, so the
// opened file is forgotten.
void followPresentation({ listen: on, query: api.presentationState });
onPresentationChange(() => {
  racks.redrawRackCards();
  if (presenting()) cancelDialog(['import-overlay', 'import-racks-overlay']);
});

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

// ─── Load / sync ──────────────────────────────────────────────────────────

let unreadableSettingsShown = false;

async function load() {
  const answer = await api.getSettings();
  state.settings = answer.settings;
  syncLanguage(state.settings);

  about.render(answer);
  general.render(answer);
  language.render(answer);
  capture.render(answer);
  // That explanation sits under the capture switch, so the window opens there
  // once instead of on whichever page was last used.
  if (answer.unreadableSettings && !unreadableSettingsShown) {
    unreadableSettingsShown = true;
    tabs.openTab('capture');
  }
  privacy.render(answer);
  learning.render(answer);
  transforms.render(answer);
  await racks.render(answer);
}
hooks.load = load;

const settingsWindow = el('settings-window');
const settingsLoadState = el('settings-load-state');
const settingsLoadMessage = el('settings-load-message');
const settingsLoadRetry = el('settings-load-retry');

function setSettingsInteractive(ready) {
  el('settings-tabs').toggleAttribute('inert', !ready);
  el('settings-body').toggleAttribute('inert', !ready);
  capture.setInteractive(ready);
  settingsWindow.setAttribute('aria-busy', String(!ready));
}

function showSettingsLoadState({ error = false } = {}) {
  settingsLoadState.hidden = false;
  settingsLoadState.classList.toggle('is-error', error);
  settingsLoadState.setAttribute('role', error ? 'alert' : 'status');
  settingsLoadState.setAttribute('aria-live', error ? 'assertive' : 'polite');
  settingsLoadMessage.textContent = t(error ? 'settings.load.failed' : 'settings.load.loading');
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

on('raff://changed', () => {
  void load().catch((err) => {
    console.error('raff: settings refresh failed', err);
    showDataStatus(t('settings.status.refreshFailed'), { error: true, duration: 6000 });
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
