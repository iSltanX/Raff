// The actions رفّ has always had, in the registry (2.1): paste, paste as
// plain text, copy, pin, name, delete, and the seven transforms of «لصق
// محوَّلًا». Each one does what its key or the preview's button already
// did — through `host`, the panel, which owns the item operations:
//
//   paste(id, plain, transform)  copy(id)  togglePin(id)  openLabel(id)
//   remove(id)  changingTransforms(id) → the transform ids that change it

import { t } from '../i18n.js';
import { TRANSFORMS } from '../logic.js';

const one = (ctx) => ctx?.item ?? null;

export function registerBuiltins(registry, host) {
  const add = (def) => registry.registerAction(def);

  add({
    id: 'paste',
    group: 'paste',
    label: 'actions.paste',
    keys: { label: '↵', aria: 'Enter' },
    applies: (ctx) => Boolean(one(ctx)),
    run: (ctx) => host.paste(one(ctx).id, false),
  });
  add({
    id: 'paste-plain',
    group: 'paste',
    label: 'actions.pastePlain',
    keys: { label: '⌥↵', aria: 'Alt+Enter' },
    // A picture has no text to paste plain.
    applies: (ctx) => Boolean(one(ctx)) && one(ctx).type !== 'image',
    run: (ctx) => host.paste(one(ctx).id, true),
  });
  add({
    id: 'copy',
    group: 'item',
    label: 'actions.copy',
    keys: { label: '⌘C', aria: 'Meta+C' },
    applies: (ctx) => Boolean(one(ctx)),
    run: (ctx) => host.copy(one(ctx).id),
  });
  add({
    id: 'pin',
    group: 'item',
    label: (ctx) => (one(ctx)?.isPinned ? t('actions.unpin') : t('actions.pin')),
    keys: { label: '⌥P', aria: 'Alt+P' },
    applies: (ctx) => Boolean(one(ctx)),
    run: (ctx) => host.togglePin(one(ctx).id),
  });
  add({
    id: 'name',
    group: 'item',
    label: (ctx) => (one(ctx)?.label ? t('actions.rename') : t('actions.name')),
    keys: { label: '⌥L', aria: 'Alt+L' },
    // A name is the shelf's (IMP-07): pinned items only.
    applies: (ctx) => Boolean(one(ctx)?.isPinned),
    run: (ctx) => host.openLabel(one(ctx).id),
  });
  add({
    id: 'delete',
    group: 'item',
    label: 'actions.delete',
    keys: { label: '⌘⌫', aria: 'Meta+Backspace' },
    applies: (ctx) => Boolean(one(ctx)),
    run: (ctx) => host.remove(one(ctx).id),
  });
  // The seven, in Sultan's order (phase 10). Only where one would change the
  // item: never a picture, never «بتصحيح التخطيط» on a link.
  for (const transform of TRANSFORMS) {
    add({
      id: `transform:${transform.id}`,
      group: 'transform',
      label: () => transform.label,
      meta: { transform: transform.id, example: () => transform.example },
      applies: (ctx) => Boolean(one(ctx)) && host.changingTransforms(one(ctx).id).includes(transform.id),
      run: (ctx) => host.paste(one(ctx).id, false, transform.id),
    });
  }
}
