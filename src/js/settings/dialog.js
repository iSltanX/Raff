// The window's modal dialogs: «مسح سجل الحافظة؟» and the import's own two
// (`import.js`). While one is open the window behind it is inert, Escape and
// a click on the backdrop cancel, and Tab stays inside it.
//
// A dialog's buttons say what they answer with `data-dialog="<answer>"`;
// cancelling answers `cancel`.

import { el } from './core.js';

let settle = null;
let openOverlay = null;

const focusables = (overlay) =>
  [...overlay.querySelectorAll('button, input, select, [tabindex="0"]')].filter(
    (node) => !node.disabled && !node.hidden && !node.closest('[hidden]')
  );

function onKeydown(e) {
  if (!settle) return;
  if (e.key === 'Escape') {
    e.preventDefault();
    settle('cancel');
    return;
  }
  if (e.key !== 'Tab') return;
  e.preventDefault();
  const nodes = focusables(openOverlay);
  if (nodes.length === 0) return;
  const at = nodes.indexOf(document.activeElement);
  const step = e.shiftKey ? -1 : 1;
  nodes[(at + step + nodes.length) % nodes.length].focus();
}

/**
 * Opens `overlay` and resolves with the answer of the button pressed, or
 * `cancel`. `focus` is what takes the keyboard first: never the destructive
 * button, which a stray Return must not reach.
 */
export function openDialog(overlay, { focus } = {}) {
  if (settle) return Promise.resolve('cancel'); // one at a time
  const settingsWindow = el('settings-window');
  return new Promise((resolve) => {
    const restoreFocus = document.activeElement;
    const onClick = (e) => {
      const button = e.target.closest?.('[data-dialog]');
      // A disabled button answers nothing («استيراد» with nothing chosen).
      if (button && !button.disabled && overlay.contains(button)) settle(button.dataset.dialog);
    };
    const onMousedown = (e) => {
      if (e.target === overlay) settle('cancel');
    };
    settle = (answer) => {
      settle = null;
      openOverlay = null;
      overlay.hidden = true;
      overlay.removeEventListener('click', onClick);
      overlay.removeEventListener('mousedown', onMousedown);
      document.removeEventListener('keydown', onKeydown, true);
      settingsWindow.removeAttribute('inert');
      settingsWindow.removeAttribute('aria-hidden');
      restoreFocus?.focus?.();
      resolve(answer);
    };
    openOverlay = overlay;
    overlay.addEventListener('click', onClick);
    overlay.addEventListener('mousedown', onMousedown);
    document.addEventListener('keydown', onKeydown, true);
    settingsWindow.setAttribute('inert', '');
    settingsWindow.setAttribute('aria-hidden', 'true');
    overlay.hidden = false;
    (focus ?? overlay.querySelector('[data-dialog="cancel"]'))?.focus();
  });
}

/** Cancels the open dialog if it is one of `ids` (presentation mode closes
 *  the import's own two: what a file holds is not drawn while sharing). */
export function cancelDialog(ids) {
  if (settle && openOverlay && ids.includes(openOverlay.id)) settle('cancel');
}

/** Opens a two-button confirmation; true only when the user confirms. */
export async function askConfirm(overlay) {
  return (await openDialog(overlay)) === 'accept';
}
