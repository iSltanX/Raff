// «التحويلات» in Settings: a tab registered here, hidden, for phase 3.5 to
// fill (conventions §3). While hidden it is not drawn, not in the tab order,
// and the arrow keys pass it by (`tabs.js` skips a hidden tab).
//
// 3.5 sets `TAB.hidden` to false, gives the tab its text
// (`settings.tabs.transforms`) and fills `render(answer)`; the markup is made
// here: `#settings-tab-transforms` before «حول», `#settings-panel-transforms`.

import { el } from './core.js';

export const TAB = Object.freeze({ name: 'transforms', hidden: true });

/** Adds the hidden tab and its page to a new window. */
export function mount() {
  const tablist = el('settings-tabs');
  const before = el('settings-tab-about');
  const tab = document.createElement('button');
  tab.type = 'button';
  tab.className = 'settings-tab';
  tab.id = `settings-tab-${TAB.name}`;
  tab.setAttribute('role', 'tab');
  tab.setAttribute('aria-selected', 'false');
  tab.setAttribute('aria-controls', `settings-panel-${TAB.name}`);
  tab.tabIndex = -1;
  tab.hidden = TAB.hidden;
  tablist.insertBefore(tab, before);

  const panel = document.createElement('section');
  panel.className = 'settings-page';
  panel.id = `settings-panel-${TAB.name}`;
  panel.setAttribute('role', 'tabpanel');
  panel.setAttribute('aria-labelledby', tab.id);
  panel.tabIndex = 0;
  panel.hidden = true;
  el('settings-panel-about').before(panel);
  return { tab, panel };
}

/** Nothing to draw yet. */
export function render() {}
