// The actions menu (2.1; feature 24's context menu). It grew out of the
// «لصق محوَّلًا» menu (phase 10), and it is still that menu: ⌃⏎ opens it on
// the transform group, the seven in their fixed places, one that would not
// change the item dimmed where it stands. ⌘K, or «الإجراءات…» in the preview,
// opens it on everything that applies to the item, and nothing that does not.
//
// The keyboard is the menu's while it is open: ↑↓ Home End move over what can
// run, ↵ or a digit (by the key's place, so the Arabic layout works too) runs
// it, Esc and Tab close it — and the keyboard goes back where it was. A held
// key is one press. It opens through the panel's one overlay layer.

import { t } from '../i18n.js';
import { applicableActions, appliesTo, labelOf, listActions } from './registry.js';
import { expandSelection, holdUntilChosen, selectionNote } from './selection.js';
import { openOverlay, placeNear } from '../panel/overlay.js';

/** The transform group's own words, as phase 10 drew it. */
const MODES = Object.freeze({
  transform: { title: 'panel.transform.title', note: 'panel.transform.note', verb: 'panel.menu.toPaste' },
  all: { title: 'actions.menu.title', note: null, verb: 'panel.menu.toRun' },
});

function bdi(doc, text) {
  const el = doc.createElement('bdi');
  el.textContent = text;
  return el;
}

/**
 * The menu over `pop` (its title, note and footer inside it), its items in
 * `menu`. `host` is the panel:
 *   frame, boundary          what it is placed in (`placeNear`)
 *   anchorFor(ctx)           the row it opens by, if drawn
 *   fallbackFocus            where the keyboard goes when nothing else can
 *   busy()                   true while a paste is answering (DS-001)
 *   keepOpenOn()             elements a press on leaves it open (its toggles)
 *   onOpenChange(mode|null)  told when it opens or closes
 */
export function createActionMenu({ pop, menu, title, note, foot, host }) {
  const doc = menu.ownerDocument;
  let entries = [];
  let active = -1;
  let ctx = null;
  let mode = null;
  let overlay = null;

  const enabled = (index) => entries[index]?.enabled === true;

  function setActive(index) {
    active = index;
    entries.forEach((entry, i) => entry.el.classList.toggle('is-active', i === index));
    if (index >= 0) {
      menu.setAttribute('aria-activedescendant', entries[index].el.id);
      // A long menu scrolls: the active command stays in view.
      entries[index].el.scrollIntoView?.({ block: 'nearest' });
    }
  }

  function move(step) {
    const count = entries.length;
    for (let k = 1; k <= count; k += 1) {
      const index = (((active + step * k) % count) + count) % count;
      if (enabled(index)) return setActive(index);
    }
  }

  function buildItem(action, index, kind) {
    const el = doc.createElement('div');
    el.className = 'transform-item';
    el.id = kind === 'transform' ? `transform-item-${index + 1}` : `action-item-${index + 1}`;
    el.setAttribute('role', 'menuitem');
    if (index < 9) el.setAttribute('aria-keyshortcuts', String(index + 1));
    el.dataset.action = action.id;
    if (action.meta?.transform) el.dataset.transform = action.meta.transform;
    const key = doc.createElement('bdi');
    key.className = 'transform-key';
    key.setAttribute('aria-hidden', 'true');
    key.textContent = index < 9 ? String(index + 1) : '';
    const label = doc.createElement('span');
    label.className = 'transform-label';
    const example = doc.createElement('span');
    example.className = 'transform-example';
    example.setAttribute('aria-hidden', 'true');
    el.append(key, label, example);
    return el;
  }

  /** The label and the example (a transform's, or the action's own keys). */
  function fillItem(entry) {
    const { el, action } = entry;
    const text = labelOf(action, ctx ?? {});
    el.setAttribute('aria-label', text);
    el.querySelector('.transform-label').textContent = text;
    const example = el.querySelector('.transform-example');
    const shown = action.meta?.example?.();
    if (Array.isArray(shown)) {
      const [before, after] = shown.map((part) => bdi(doc, part));
      example.replaceChildren(before, ` ${t('panel.menu.becomes')} `, after);
    } else if (shown) {
      example.textContent = shown;
    } else if (action.keys?.label) {
      // Keys as printed on them, left to right in either language.
      const keys = bdi(doc, action.keys.label);
      keys.dir = 'ltr';
      example.replaceChildren(keys);
    } else {
      example.replaceChildren();
    }
  }

  function fillChrome(kind) {
    const words = MODES[kind];
    title.textContent = t(words.title);
    if (note) {
      const said = kind === 'all' && ctx ? selectionNote(ctx) : words.note && t(words.note);
      note.hidden = !said;
      note.textContent = said || '';
    }
    const last = Math.min(entries.length, 9);
    const range = last > 1 ? `1–${last}` : '1';
    foot.replaceChildren(
      bdi(doc, range),
      ` ${t('panel.menu.or')} `,
      bdi(doc, '↑↓'),
      ' ',
      bdi(doc, '↵'),
      ` ${t(words.verb)} · `,
      bdi(doc, 'Esc'),
      ` ${t('panel.menu.back')}`
    );
  }

  /** Draws `list` as the menu's items, each enabled or not, for `kind`. */
  function draw(list, kind) {
    entries = list.map(({ action, on }, index) => ({ action, enabled: on, el: buildItem(action, index, kind) }));
    for (const entry of entries) {
      fillItem(entry);
      entry.el.setAttribute('aria-disabled', String(!entry.enabled));
    }
    const nodes = [];
    entries.forEach((entry, i) => {
      // A line between one group and the next, where the menu shows several.
      if (kind === 'all' && i > 0 && entry.action.group !== entries[i - 1].action.group) {
        const line = doc.createElement('hr');
        line.className = 'transform-sep';
        line.setAttribute('role', 'separator');
        nodes.push(line);
      }
      nodes.push(entry.el);
    });
    menu.replaceChildren(...nodes);
    fillChrome(kind);
  }

  /** At rest the menu holds the transform group, as phase 10 drew it. */
  function drawResting() {
    draw(listActions({ group: 'transform' }).map((action) => ({ action, on: false })), 'transform');
    for (const entry of entries) entry.el.removeAttribute('aria-disabled');
  }

  const entriesFor = (context, kind) =>
    kind === 'transform'
      ? listActions({ group: 'transform' }).map((action) => ({ action, on: appliesTo(action, context) }))
      : holdUntilChosen(applicableActions(context), context).map((action) => ({ action, on: true }));

  /** The same menu, where it stands, on another selection. */
  function refresh(next) {
    const list = entriesFor(next, mode);
    if (!list.some((entry) => entry.on)) return close();
    ctx = next;
    draw(list, mode);
    place();
    setActive(entries.findIndex((entry) => entry.enabled));
  }

  /**
   * Opens the menu on `context`: `kind` 'transform' (the group, dimmed in
   * place) or 'all' (what applies, alone). False when nothing would run.
   */
  function open(context, kind = 'all') {
    if (overlay) close({ refocus: false });
    // ⌃⏎ stays on the one item; the whole menu takes what is picked.
    if (kind === 'all') context = expandSelection(context);
    const list = entriesFor(context, kind);
    if (!list.some((entry) => entry.on)) return false;
    ctx = context;
    mode = kind;
    draw(list, kind);
    overlay = openOverlay(pop, {
      fallbackFocus: host.fallbackFocus,
      keepOpenOn: host.keepOpenOn?.() ?? [],
      onClose: () => {
        overlay = null;
      },
    });
    place();
    setActive(entries.findIndex((entry) => entry.enabled));
    menu.focus({ preventScroll: true });
    host.onOpenChange?.(kind);
    return true;
  }

  function close({ refocus = true } = {}) {
    if (!overlay) return;
    const was = overlay;
    ctx = null;
    mode = null;
    setActive(-1);
    menu.removeAttribute('aria-activedescendant');
    was.close({ refocus });
    drawResting();
    host.onOpenChange?.(null);
  }

  function place() {
    if (!overlay) return;
    const near = ctx.item ? ctx : { ...ctx, item: ctx.items[0] };
    placeNear(pop, { frame: host.frame, anchor: host.anchorFor(near), boundary: host.boundary, gap: 4 });
  }

  /** Runs entry `index`, closing the menu first. A paste still answering
   *  (DS-001): the menu waits with the choice rather than close on a press
   *  that would do nothing. */
  function choose(index) {
    if (!enabled(index) || host.busy?.()) return;
    const { action } = entries[index];
    const context = ctx;
    close();
    Promise.resolve()
      .then(() => action.run(context))
      // A choice made in the menu: it opens again on what was chosen.
      .then((result) => result?.reopen && open(result.reopen, 'all'))
      .catch((err) => host.onError?.(err));
  }

  /** The menu owns the keyboard while it is open: nothing reaches the list,
   *  the search or the panel's other keys. */
  function key(e) {
    e.preventDefault();
    switch (e.key) {
      case 'Escape':
      case 'Tab':
        close();
        return;
      case 'ArrowDown':
        move(1);
        return;
      case 'ArrowUp':
        move(-1);
        return;
      case 'Home':
        setActive(entries.findIndex((_, i) => enabled(i)));
        return;
      case 'End':
        setActive(entries.findLastIndex((_, i) => enabled(i)));
        return;
    }
    if (e.repeat) return;
    if (e.key === 'Enter') {
      choose(active);
      return;
    }
    const digit = /^(?:Digit|Numpad)([1-9])$/u.exec(e.code);
    if (digit && !e.metaKey && !e.ctrlKey && !e.altKey) choose(Number(digit[1]) - 1);
  }

  // The mouse: resting on an item makes it the active one, a click runs it,
  // and pressing never takes the keyboard from the menu.
  menu.addEventListener('mousedown', (e) => e.preventDefault());
  menu.addEventListener('mousemove', (e) => {
    const index = entries.findIndex((entry) => entry.el === e.target.closest?.('.transform-item'));
    if (index >= 0 && index !== active && enabled(index)) setActive(index);
  });
  menu.addEventListener('click', (e) => {
    const index = entries.findIndex((entry) => entry.el === e.target.closest?.('.transform-item'));
    if (index >= 0) choose(index);
  });

  drawResting();

  return {
    open,
    close,
    key,
    place,
    isOpen: () => overlay !== null,
    mode: () => mode,
    context: () => ctx,
    /** After a render: closed if its items are gone, beside them if not. */
    sync(stillThere) {
      if (!overlay) return;
      if (!ctx.items.every((item) => stillThere(item.id))) return close();
      // What is picked changed under it: the commands follow.
      const next = mode === 'all' ? expandSelection(ctx) : ctx;
      const same = next.items.length === ctx.items.length && next.items.every((item, i) => item.id === ctx.items[i].id);
      if (same) place();
      else refresh(next);
    },
    /** The language changed: every word again. */
    relabel() {
      for (const entry of entries) fillItem(entry);
      fillChrome(mode ?? 'transform');
    },
  };
}
