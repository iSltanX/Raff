// The panel's actions, in one registry (2.1; the base of feature 24).
//
// An action is what can be done to the items in hand: paste, copy, pin, a
// transform, and whatever a later area adds (`src/js/<area>/index.js`). The
// menu (`menu.js`), the keys and the preview ask the registry what applies
// to the current context instead of knowing every action themselves.
//
//   registerAction({ id, group, label, applies(ctx), run(ctx), keys })
//
// - `id`     unique, stable: `paste`, `transform:tashkeel`, `tools:count`…
// - `group`  the menu's section: `paste`, `item`, `transform`, or an area's.
// - `label`  an i18n key, or `(ctx) => text` when it depends on the item
//            («تثبيت» / «إلغاء التثبيت»).
// - `applies(ctx)`  whether it can run on `ctx` (default: always).
// - `run(ctx)`      does it; may return a promise.
// - `keys`   optional `{ label: '⌘C', aria: 'Meta+C' }`, shown beside it.
// - `meta`   optional, for the action's own row (a transform's example).
//
// `ctx` (`actionContext`) carries the items selected, as an array, their
// types, the preview's selected text if there is one, and what was decided
// about them (`asText`, `textsOnly`; 5.2). `run` may answer `{ reopen: ctx }`
// and the menu opens again on it.

import { t } from '../i18n.js';

const actions = new Map();

/** Groups in the order the menu shows them; an unknown group comes last. */
export const GROUP_ORDER = Object.freeze([
  'choose',
  'paste',
  'tools',
  'item',
  'transform',
  'compose',
  'transforms',
  'templates',
  'read',
  'privacy',
  'usage',
]);

function check(def) {
  if (!def || typeof def !== 'object') throw new TypeError('registerAction: an action is an object');
  if (typeof def.id !== 'string' || !def.id) throw new TypeError('registerAction: id is required');
  if (typeof def.group !== 'string' || !def.group) throw new TypeError(`registerAction(${def.id}): group is required`);
  if (typeof def.label !== 'string' && typeof def.label !== 'function') {
    throw new TypeError(`registerAction(${def.id}): label is an i18n key or a function`);
  }
  if (typeof def.run !== 'function') throw new TypeError(`registerAction(${def.id}): run is required`);
  if (def.applies !== undefined && typeof def.applies !== 'function') {
    throw new TypeError(`registerAction(${def.id}): applies is a function`);
  }
}

/** Adds an action. Its id must be new. Returns a function that removes it. */
export function registerAction(def) {
  check(def);
  if (actions.has(def.id)) throw new Error(`registerAction: "${def.id}" is already registered`);
  const action = Object.freeze({
    id: def.id,
    group: def.group,
    label: def.label,
    applies: def.applies ?? (() => true),
    run: def.run,
    keys: def.keys ? Object.freeze({ ...def.keys }) : null,
    // What the action's own menu row needs and the registry does not read
    // (a transform's id and example).
    meta: def.meta ?? null,
  });
  actions.set(action.id, action);
  return () => {
    if (actions.get(action.id) === action) actions.delete(action.id);
  };
}

export function getAction(id) {
  return actions.get(id) ?? null;
}

/** Every action, in the order they were registered; `group` narrows it. */
export function listActions({ group = null } = {}) {
  const all = [...actions.values()];
  return group ? all.filter((action) => action.group === group) : all;
}

/** Whether `action` can run on `ctx`. One that throws does not apply. */
export function appliesTo(action, ctx) {
  try {
    return Boolean(action.applies(ctx));
  } catch (err) {
    console.warn(`raff: action ${action.id} could not say whether it applies`, err);
    return false;
  }
}

/** The actions that apply to `ctx`, by group (GROUP_ORDER), then as
 *  registered. `group` keeps one group only. */
export function applicableActions(ctx, { group = null } = {}) {
  const rank = (g) => {
    const at = GROUP_ORDER.indexOf(g);
    return at < 0 ? GROUP_ORDER.length : at;
  };
  return listActions({ group })
    .map((action, index) => ({ action, index }))
    .filter(({ action }) => appliesTo(action, ctx))
    .sort((a, b) => rank(a.action.group) - rank(b.action.group) || a.index - b.index)
    .map(({ action }) => action);
}

/** What the action is called for `ctx`, in the interface language. */
export function labelOf(action, ctx) {
  return typeof action.label === 'function' ? String(action.label(ctx)) : t(action.label);
}

/** Runs `action` on `ctx`, if it applies. Resolves to whether it ran. */
export async function runAction(action, ctx) {
  if (!action || !appliesTo(action, ctx)) return false;
  await action.run(ctx);
  return true;
}

/**
 * The context an action runs on: the items selected (an array), their
 * types, and the text selected in the preview, if any.
 */
export function actionContext({ items = [], selection = null, asText = false, textsOnly = false } = {}) {
  const list = items.filter(Boolean);
  return Object.freeze({
    items: Object.freeze([...list]),
    types: Object.freeze(list.map((item) => item.type)),
    item: list.length === 1 ? list[0] : null,
    selection: typeof selection === 'string' && selection.length > 0 ? selection : null,
    asText,
    textsOnly,
  });
}

/** What an area's `register(registry)` is handed. */
export const registry = Object.freeze({
  registerAction,
  getAction,
  listActions,
  applicableActions,
  actionContext,
  labelOf,
});

/** Tests only: an empty registry. */
export function resetRegistryForTests() {
  actions.clear();
}
