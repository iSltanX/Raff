// The preferences toolbar: one page at a time, the last one remembered.

import { arrowIndex, el, hooks, state } from './core.js';

const tablist = () => el('settings-tabs');
const ACTIVE_TAB_KEY = 'raff.settings.active-tab';

/** The tabs shown, in order: a registered tab still hidden (`transforms.js`)
 *  is not one of them. */
const visibleTabs = () => [...tablist().querySelectorAll('[role="tab"]')].filter((tab) => !tab.hidden);
const panelOf = (tab) => el(tab.getAttribute('aria-controls'));

function rememberedTabId() {
  try {
    return window.localStorage.getItem(ACTIVE_TAB_KEY);
  } catch {
    return null;
  }
}

function rememberTabId(id) {
  try {
    window.localStorage.setItem(ACTIVE_TAB_KEY, id);
  } catch {
    // A private WKWebView may deny storage. Tab navigation still works.
  }
}

export function activateSettingsTab(tab, { focus = false } = {}) {
  const tabs = visibleTabs();
  if (!tabs.includes(tab)) return;

  for (const candidate of tabs) {
    const active = candidate === tab;
    candidate.classList.toggle('is-active', active);
    candidate.setAttribute('aria-selected', String(active));
    candidate.tabIndex = active ? 0 : -1;
    panelOf(candidate).hidden = !active;
  }

  rememberTabId(tab.id);
  hooks.stopRecording();
  if (focus) tab.focus();
  // Before the first load there is nothing to draw the racks from.
  if (tab.id === 'settings-tab-racks' && state.settings) {
    void hooks.showRacks().catch((err) => console.error('raff: showing the racks failed', err));
  }
}

/** Opens the tab whose id ends in `name` (`general`, `capture`…). */
export function openTab(name) {
  activateSettingsTab(el(`settings-tab-${name}`));
}

export function mount() {
  tablist().addEventListener('click', (event) => {
    const tab = event.target.closest?.('[role="tab"]');
    if (tab) activateSettingsTab(tab);
  });

  tablist().addEventListener('keydown', (event) => {
    const tabs = visibleTabs();
    const index = tabs.indexOf(event.target.closest?.('[role="tab"]'));
    if (index < 0) return;
    // The toolbar follows the interface: in Arabic ArrowLeft goes on from
    // «عام» toward «حول», in English ArrowRight does.
    const nextIndex = arrowIndex(event.key, index, tabs.length);
    if (nextIndex === null) return;
    event.preventDefault();
    activateSettingsTab(tabs[nextIndex], { focus: true });
  });
}

// A tab that is gone, and the one that holds what it held: «التعلّم»'s rows
// are at the end of «الالتقاط» since «الرفوف» took its place (ت١٠٨).
const MOVED_TABS = { 'settings-tab-learning': 'settings-tab-capture' };

/** The page the window opens on: the last one used, or «عام». */
export function openInitialTab() {
  const lastTabId = rememberedTabId();
  const tabs = visibleTabs();
  const initial = tabs.find((tab) => tab.id === (MOVED_TABS[lastTabId] ?? lastTabId)) ?? tabs[0];
  activateSettingsTab(initial);
}
