// The panel's «presentation» area (5.1): revealing one item while the rest
// stays hidden, in the actions menu too. `src/js/actions/areas.js` calls this
// once when the panel starts. The switch itself is the menu bar's.

import { t } from '../i18n.js';
import { conceal, presenting, reveal, revealedId } from './state.js';

/** Shows `id`, or hides it again when it is the one shown. */
export function toggleReveal(id) {
  if (revealedId() === id) conceal();
  else reveal(id);
}

export function register(registry) {
  registry.registerAction({
    id: 'presentation:reveal',
    group: 'item',
    label: (ctx) => t(revealedId() === ctx?.item?.id ? 'presentation.hide' : 'presentation.reveal'),
    keys: { label: '⌥R', aria: 'Alt+R' },
    applies: (ctx) => presenting() && Boolean(ctx?.item),
    run: (ctx) => toggleReveal(ctx.item.id),
  });
}
