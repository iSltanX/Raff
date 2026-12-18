// The menu's context for what is in hand (5.2, feature 24): several picked
// items instead of one, the choice a selection with pictures asks for, «treat
// as text», and «send to a queue». The panel's own modules are handed in
// (`bindSelection`), so this stays free of the page.

import { plural, t } from '../i18n.js';
import { toolsFor } from '../tools/kinds.js';
import { actionContext } from './registry.js';

/** What a queue holds (`racks.rs`). */
export const QUEUE_LIMIT = 20;

/** Offered only once the pictures of a selection have been decided about:
 *  each would otherwise leave them out without the user choosing it. */
const WAITS_FOR_CHOICE = Object.freeze(new Set(['compose:together', 'compose:add', 'selection:send']));

/** Kinds read as something else than plain text. */
const TYPED_TOOLS = Object.freeze(['color', 'link', 'json', 'path']);

const unbound = {
  pickedItems: () => [],
  canSend: () => false,
  send: async () => {},
  ocrSelection: async () => {},
};
let host = { ...unbound };

export function bindSelection(bound) {
  host = { ...host, ...bound };
}

export function resetSelectionForTests() {
  host = { ...unbound };
}

/** `ctx` on the picked items when several are picked, else as it was. A
 *  context already decided (texts only, as text) stays as decided. */
export function expandSelection(ctx) {
  if (ctx.textsOnly || ctx.asText) return ctx;
  const picked = host.pickedItems();
  return picked.length > 1 ? actionContext({ items: picked }) : ctx;
}

const pictures = (ctx) => ctx.items.filter((item) => item.type === 'image');
const texts = (ctx) => ctx.items.filter((item) => item.type !== 'image');

/** Several items, some of them pictures: the menu asks before acting. */
export const needsChoice = (ctx) => ctx.items.length > 1 && pictures(ctx).length > 0;

/** Drops from `list` what waits for the pictures to be decided about. */
export const holdUntilChosen = (list, ctx) =>
  needsChoice(ctx) ? list.filter((action) => !WAITS_FOR_CHOICE.has(action.id)) : list;

/** The line under the menu's title, or null. */
export function selectionNote(ctx) {
  if (needsChoice(ctx)) {
    return t('actions.note.mixed', { pictures: String(pictures(ctx).length), texts: String(texts(ctx).length) });
  }
  if (ctx.items.length > 1) return plural('compose.pick.count', ctx.items.length);
  return ctx.asText ? t('actions.note.asText') : null;
}

export function registerSelectionActions(registry) {
  registry.registerAction({
    id: 'selection:ocr-first',
    group: 'choose',
    label: 'actions.ocrFirst',
    applies: needsChoice,
    run: (ctx) => host.ocrSelection(ctx.items),
  });
  registry.registerAction({
    id: 'selection:texts-only',
    group: 'choose',
    label: (ctx) => t('actions.textsOnly', { count: String(pictures(ctx).length) }),
    applies: (ctx) => needsChoice(ctx) && texts(ctx).length > 0,
    run: (ctx) => ({ reopen: actionContext({ items: texts(ctx), textsOnly: true }) }),
  });
  registry.registerAction({
    id: 'selection:as-text',
    // Low in the menu: ordinary paste keeps its place.
    group: 'read',
    label: 'actions.asText',
    applies: (ctx) =>
      Boolean(ctx.item) && !ctx.asText && TYPED_TOOLS.some((tool) => toolsFor(ctx.item).has(tool)),
    run: (ctx) => ({ reopen: actionContext({ items: [ctx.item], selection: ctx.selection, asText: true }) }),
  });
  registry.registerAction({
    id: 'selection:send',
    group: 'compose',
    label: 'actions.sendToQueue',
    applies: (ctx) => ctx.items.length > 1 && ctx.items.length <= QUEUE_LIMIT && host.canSend(),
    run: (ctx) => host.send(ctx.items),
  });
}
