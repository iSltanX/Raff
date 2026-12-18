// The racks' HUD page (REPORT §٧.٢, hud.rs). Rust sends one message at a
// time to this window alone — `raff://hud`, never to the others — and shows
// and hides the window itself; the page only draws what it is told. It calls
// no command.
//
// Presentation mode (5.1): Rust redacts what it sends (presentation.rs); the
// page only follows the switch, so a message already on it is hidden too.

import { t } from './i18n.js';
import { followPresentation, presenting, sensitive } from './presentation/state.js';

/** A message's look: its tone, its rack's tooth, its words. */
export function render(root, message) {
  const { tone = 'ok', rack = 0, title = '', detail = '' } = message ?? {};
  root.dataset.tone = ['ok', 'warning', 'danger'].includes(tone) ? tone : 'danger';
  // Three teeth: past the third, a success lights them all and a failure
  // none; the rack's number is in the title either way.
  root.dataset.tooth = rack >= 1 && rack <= 3 ? String(rack) : tone === 'ok' ? 'all' : 'none';
  root.querySelector('#hud-title').textContent = String(title);
  const line = root.querySelector('#hud-detail');
  line.textContent = String(detail);
  // What came while the screen was not shared may be content.
  if (presenting()) line.removeAttribute('data-sensitive');
  else sensitive(line);
}

const root = typeof document === 'undefined' ? null : document.getElementById('hud');
if (root) {
  const bridge = window.__TAURI__;
  if (bridge) {
    bridge.event.listen('raff://hud', (event) => render(root, event.payload));
    void followPresentation({ listen: (event, handler) => bridge.event.listen(event, handler) });
  } else {
    // A browser preview: `?tone=…&rack=…&title=…&detail=…` draws one.
    const q = new URLSearchParams(location.search);
    render(root, {
      tone: q.get('tone') ?? 'ok',
      rack: Number(q.get('rack') ?? 2),
      title: q.get('title') ?? t('windows.hud.title'),
      detail: q.get('detail') ?? t('windows.hud.detail'),
    });
  }
}
