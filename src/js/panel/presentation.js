// «وضع العرض» in the panel (5.1): follows the menu bar's switch and draws
// again everything that shows content — each part asks
// `presentation/state.js` what it may write.

import { t } from '../i18n.js';
import { api, on } from '../store.js';
import {
  conceal,
  followPresentation,
  onPresentationChange,
  presenting,
  revealedId,
} from '../presentation/state.js';
import { redrawCompose } from './compose.js';
import { announce, showToast } from './feedback.js';
import { render } from './list.js';
import { setOverlayBlockedHandler } from './overlay.js';
import { redrawQueue } from './queue.js';
import { redrawSplit } from './split.js';
import { ACCESS_TOAST_MS } from './state.js';

let shown = null; // the revealed item last drawn

function redraw() {
  const strip = document.getElementById('presentation-strip');
  if (strip) strip.hidden = !presenting();
  // The list redraws the preview and the racks with it.
  render();
  redrawCompose();
  redrawQueue();
  redrawSplit();
  const now = revealedId();
  if (now !== null && now !== shown) announce(t('presentation.revealed'));
  shown = now;
}

/** Called once, with the filters. */
export function installPresentation() {
  const strip = document.getElementById('presentation-strip');
  if (strip) strip.hidden = !presenting();
  setOverlayBlockedHandler(() => showToast(t('presentation.blocked'), ACCESS_TOAST_MS, 'error'));
  onPresentationChange(redraw);
  void followPresentation({ listen: on, query: api.presentationState });
  // A closed panel keeps nothing revealed; opening it anew is covered by
  // `resetPreview`, on the shelf's own subscription.
  Promise.resolve(on('panel://hidden', () => conceal())).catch((err) =>
    console.warn('raff: presentation not listening', err)
  );
}
