// What the compose suites share (3.1): keys, typing, the preview held open.
import { flush } from '../helpers/panel-harness.mjs';

export function keys(dom) {
  const win = dom.window;
  const doc = win.document;
  /** A keydown on `target` (the window by default), as the panel hears it. */
  const press = (init, target = win) => {
    const event = new win.KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init });
    target.dispatchEvent(event);
    return event;
  };
  const type = async (value) => {
    const search = doc.getElementById('search');
    search.value = value;
    search.dispatchEvent(new win.Event('input', { bubbles: true }));
    await flush(10);
  };
  /** ⌘Y: the preview of the selection, held open, its text fetched. */
  const togglePreview = async () => {
    press({ key: 'y', code: 'KeyY', metaKey: true });
    await flush(12);
  };
  const rowIdsShown = () => [...doc.querySelectorAll('.row[data-id]')].map((row) => row.dataset.id);
  const badge = (id) => doc.querySelector(`.row[data-id="${id}"] .pick-badge`)?.textContent ?? null;
  return { press, type, togglePreview, rowIdsShown, badge };
}

/** The commands that change what رفّ keeps — none may run to compose. */
export const WRITES = [
  'toggle_pin',
  'delete_item',
  'set_label',
  'update_settings',
  'put_on_rack',
  'reorder_pinned',
  'import_backup',
  'clear_history',
  'seal_onto_rack',
  'clear_rack',
  'paste_item',
  'copy_item',
];
