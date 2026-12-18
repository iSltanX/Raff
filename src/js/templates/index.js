// The panel's «templates» area (4.2, feature 12): three actions in the
// registry, on pinned texts alone.
//
//   templates:fill    «املأ القالب…»: the fields, the message, paste
//   templates:create  «حوّله إلى قالب…»
//   templates:edit    «حرّر القالب…», and removing it there
//
// The plain paste of the pinned item stays what it was. The definitions are
// kept by Rust (`templates.json`), read here when the panel starts and after
// each change, so the menu can say at once what applies.

import { t } from '../i18n.js';
import { api, on } from '../store.js';
import { closeDialog } from './dialog.js';
import { openEditor } from './editor.js';
import { openFill } from './fill.js';

/** Item id → its template. */
let templates = new Map();

export async function reloadTemplates() {
  try {
    const list = await api.listTemplates();
    templates = new Map((Array.isArray(list) ? list : []).map((template) => [template.itemId, template]));
  } catch (err) {
    console.warn('raff: templates not read', err);
  }
  return templates;
}

const defaultDeps = {
  api,
  now: () => new Date(),
  doc: () => globalThis.document,
  parent: () => globalThis.document?.getElementById('panel'),
  fallbackFocus: () => globalThis.document?.getElementById('search'),
  async toast(message, kind = 'success') {
    const { showToast } = await import('../panel/feedback.js');
    showToast(message, undefined, kind);
  },
};

const pinnedText = (ctx) => Boolean(ctx?.item?.isPinned) && ctx.item.type !== 'image';
const templated = (ctx) => pinnedText(ctx) && templates.has(ctx.item.id);

/** Adds this area's actions to `registry` (`registerAction` and friends). */
export function register(registry, deps = defaultDeps) {
  registry.registerAction({
    id: 'templates:fill',
    group: 'templates',
    label: () => t('templates.action.fill'),
    applies: templated,
    run: (ctx) => openFill(templates.get(ctx.item.id), deps),
  });
  registry.registerAction({
    id: 'templates:create',
    group: 'templates',
    label: () => t('templates.action.create'),
    applies: (ctx) => pinnedText(ctx) && !templates.has(ctx.item.id),
    run: (ctx) => openEditor(ctx.item, null, deps),
  });
  registry.registerAction({
    id: 'templates:edit',
    group: 'templates',
    label: () => t('templates.action.edit'),
    applies: templated,
    run: (ctx) => openEditor(ctx.item, templates.get(ctx.item.id), deps),
  });
  if (!globalThis.window) return;
  void reloadTemplates();
  const ignore = (err) => console.warn('raff: templates not listening', err);
  Promise.resolve(on('raff://templates-changed', () => void reloadTemplates())).catch(ignore);
  // A form left open goes with the panel, and its values with it.
  Promise.resolve(on('panel://hidden', () => closeDialog())).catch(ignore);
}
