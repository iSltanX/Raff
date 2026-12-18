// Shared harness for the panel recovery suites.
//
// `src/js/panel.js` is a long-lived singleton in production (the webview is
// never destroyed — Rust just orders the NSPanel in and out) and ES modules
// are cached per process, so a module can only be mounted once per test file.
// `mountPanel` enforces that: a second call throws instead of returning a
// fresh DOM the cached module never draws into.
// Each recovery scenario that needs a *fresh* first load therefore lives in
// its own file, and they share this harness instead of duplicating it.
//
// `tests/panel.test.mjs` deliberately keeps its own inline copy: it is the
// passing regression suite for the v2.1.2 fix and is left untouched.

import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { JSDOM, VirtualConsole } from 'jsdom';

const here = path.dirname(fileURLToPath(import.meta.url));
const indexHtml = readFileSync(path.join(here, '../../src/index.html'), 'utf8');
const panelSource = readFileSync(path.join(here, '../../src/js/panel.js'), 'utf8');

/** The panel's whole source (2.1): `panel.js` and the modules it was split
 *  into (`src/js/panel/`, `src/js/actions/`), for the suites that read it. */
export function panelSources() {
  const root = path.join(here, '../../src/js');
  const modules = ['panel', 'actions'].flatMap((dir) =>
    readdirSync(path.join(root, dir))
      .filter((file) => file.endsWith('.js'))
      .sort()
      .map((file) => path.join(root, dir, file))
  );
  return [path.join(root, 'panel.js'), ...modules].map((file) => readFileSync(file, 'utf8')).join('\n');
}

/** The panel's words in `lang` (`src/locales/<lang>/panel.json`). */
export function panelWords(lang = 'ar') {
  return JSON.parse(readFileSync(path.join(here, `../../src/locales/${lang}/panel.json`), 'utf8'));
}

/** The commands the app registers (`generate_handler!` in main.rs). Tauri
 *  rejects any other name, and so does the fake. */
export const REGISTERED_COMMANDS = (() => {
  const main = readFileSync(path.join(here, '../../src-tauri/src/main.rs'), 'utf8');
  const list = main.match(/generate_handler!\[([^\]]*)\]/u)[1];
  return new Set([...list.matchAll(/\w+::(\w+)/gu)].map((m) => m[1]));
})();

const now = Date.now();

/** A timestamp `minutes` in the past — the list is sorted by `createdAt`
 *  descending, so ordering assertions state their expected order explicitly
 *  rather than leaning on the tie-break of equal timestamps. */
export const minutesAgo = (minutes) => now - minutes * 60_000;

export function sampleItem(id, overrides = {}) {
  return {
    id,
    type: 'text',
    text: `item ${id}`,
    sourceApp: 'Notes',
    sourceAppBundleId: 'com.apple.Notes',
    createdAt: now - 5 * 60_000,
    isPinned: false,
    copyCount: 1,
    pasteCount: 0,
    lastUsedAt: now - 5 * 60_000,
    hasImage: false,
    ...overrides,
  };
}

/** What Rust follows with `raff://changed` once it succeeds (read from Rust
 *  by `change-event-parity.test.mjs`). A paste or copy announces only the use
 *  it counted, so it is handled where it is answered. */
const ANNOUNCES = new Set([
  'import_backup',
  'set_label',
  'toggle_pin',
  'delete_item',
  'undo_delete',
  'reorder_pinned',
  'update_settings',
  'clear_history',
  'clear_learning',
  'resume_capture',
  'put_on_rack',
  'clear_rack',
  'seal_onto_rack',
  'set_locked_confirm',
  'answer_capture_consent',
  'edit_queue',
  'add_to_queue',
  // 4.1
  'forget_from_app',
  'exclude_app',
  'undo_exclude_app',
]);

export function emptyState() {
  return { pinned: [], history: [], settings: null, axTrusted: true };
}

/**
 * A fake Tauri bridge whose `get_state` can be made to fail a set number of
 * times (or forever), so the retry / failure paths are driven exactly the way
 * a flaky or wedged IPC channel would drive them.
 */
export function createFakeTauri(initialState, { failTimes = 0 } = {}) {
  let searchResults = [];
  /** Commands forced to reject, and with what — for the error-wording suite. */
  const forcedFailures = new Map();
  /** Commands answered by the test instead of the fake store. */
  const overrides = new Map();
  let state = structuredClone(initialState);
  let remainingFailures = failTimes;
  const listeners = new Map();
  const listenCalls = new Map();
  const deletedIds = [];
  const invocations = [];
  const invokeCounts = new Map();
  const committedDeleteTokens = [];
  let pendingDelete = null;
  let deleteSequence = 0;
  let getStateCalls = 0;

  const notify = (event, payload = null) => {
    for (const handler of [...(listeners.get(event) ?? [])]) handler({ event, payload });
  };

  /** `count_use`: a use is counted, and announced, with learning on and a
   *  row to count it on. */
  const countUse = (id, counter) => {
    if (state.settings?.learningEnabled === false) return;
    const item = [...state.pinned, ...state.history].find((row) => row.id === id);
    if (!item) return;
    item[counter] = (item[counter] ?? 0) + 1;
    item.lastUsedAt = Math.max(Date.now(), (item.lastUsedAt ?? 0) + 1);
    notify('raff://changed');
  };

  const answer = (cmd, args) => {
    if (forcedFailures.has(cmd)) {
      return Promise.reject(forcedFailures.get(cmd));
    }
    if (overrides.has(cmd)) {
      return Promise.resolve(overrides.get(cmd)(args, state));
    }
    if (cmd === 'get_state') {
      getStateCalls++;
      if (remainingFailures === Infinity || remainingFailures > 0) {
        if (remainingFailures !== Infinity) remainingFailures--;
        return Promise.reject(new Error('IPC unavailable'));
      }
      return Promise.resolve(structuredClone(state));
    }
    if (cmd === 'get_image') return Promise.resolve('data:image/png;base64,AAAA');
    if (
      cmd === 'open_settings' ||
      cmd === 'open_about' ||
      cmd === 'open_repository' ||
      cmd === 'hide_panel'
    ) {
      return Promise.resolve(null);
    }
    if (cmd === 'copy_item') {
      countUse(args?.id, 'copyCount');
      return Promise.resolve(null);
    }
    if (cmd === 'paste_item') {
      countUse(args?.id, 'pasteCount');
      return Promise.resolve(Boolean(state.axTrusted));
    }
    // The content commands (2.1), as Rust: the whole text (the rows carry it
    // cut), and a worked-out text pasted or copied with no row added.
    if (cmd === 'get_item_text') {
      const item = [...state.pinned, ...state.history].find((row) => row.id === args?.id);
      if (!item) return Promise.reject('raff/not-found');
      if (item.type === 'image') return Promise.reject('raff/no-text');
      return Promise.resolve(item.fullText ?? item.text);
    }
    if (cmd === 'paste_text') return Promise.resolve(Boolean(state.axTrusted));
    // «موضع المطابقة» (3.1), as snippet.rs: the places in the whole text
    // (`fullText` when the row carries it cut), else in a pinned name. The
    // sentence and the paragraph are the line around the place.
    if (cmd === 'find_in_item') {
      const item = [...state.pinned, ...state.history].find((row) => row.id === args?.id);
      // An item gone has nothing in it to find.
      if (!item) return Promise.resolve({ source: null, context: null, hits: [], total: 0 });
      // Loaded here, not at the top: logic.js brings i18n.js, which must
      // first load once the panel's document exists.
      return import('../../src/js/logic.js').then(({ highlightRanges, normalizeArabic }) => {
      const phrase = normalizeArabic(String(args?.query ?? '').trim());
      const where = (text) =>
        (phrase ? highlightRanges(text, phrase) : []).map(([start, end]) => {
          const from = text.lastIndexOf('\n', start - 1) + 1;
          const next = text.indexOf('\n', end);
          const to = next < 0 ? text.length : next;
          return { start, end, sentence: [from, to], paragraph: [from, to] };
        });
      for (const [source, text] of [['text', item.fullText ?? item.text], ['label', item.isPinned ? item.label : null]]) {
        if (!text) continue;
        const hits = where(text);
        if (hits.length) return { source, context: source === 'text' ? null : text, hits, total: hits.length };
      }
      return { source: null, context: null, hits: [], total: 0 };
      });
    }
    if (cmd === 'copy_text') return Promise.resolve(null);
    // The panel's own fallback toast asks separately why a paste didn't
    // happen, so this must mirror `axTrusted` independently of paste_item.
    if (cmd === 'ax_status') return Promise.resolve(Boolean(state.axTrusted));
    if (cmd === 'request_accessibility' || cmd === 'open_accessibility_settings') {
      return Promise.resolve(cmd === 'request_accessibility' ? Boolean(state.axTrusted) : null);
    }
    if (cmd === 'toggle_pin') {
      const id = args?.id;
      const desired = args?.isPinned;
      const pinnedIndex = state.pinned.findIndex((item) => item.id === id);
      let isPinned;
      let removed = false;
      let reason;
      if (pinnedIndex >= 0 && desired === false) {
        const [item] = state.pinned.splice(pinnedIndex, 1);
        item.isPinned = false;
        delete item.pinnedOrder;
        // As the backend does: back to its place in time with its date.
        // Older than every row in history, it is not taken back; into an
        // empty history, it is.
        const older =
          state.history.length > 0 &&
          state.history.every((other) => item.createdAt < other.createdAt);
        // Past the retention period the age limit is what lets it go,
        // whatever history holds — and the panel says so (ت٢٩).
        const retentionDays = state.settings?.retentionDays ?? 0;
        const pastRetention =
          retentionDays > 0 && item.createdAt < Date.now() - retentionDays * 86_400_000;
        if (pastRetention || older) {
          removed = true;
          reason = pastRetention ? 'retention' : 'olderThanHistory';
        } else {
          state.history.push(item);
          state.history.sort((a, b) => b.createdAt - a.createdAt);
        }
        isPinned = false;
      } else if (pinnedIndex < 0 && desired === true) {
        const historyIndex = state.history.findIndex((item) => item.id === id);
        if (historyIndex < 0) return Promise.reject(new Error('العنصر غير موجود'));
        const [item] = state.history.splice(historyIndex, 1);
        item.isPinned = true;
        state.pinned.push(item);
        isPinned = true;
      } else {
        isPinned = pinnedIndex >= 0;
      }
      return Promise.resolve(reason ? { isPinned, removed, reason } : { isPinned, removed });
    }
    if (cmd === 'delete_item') {
      const id = args?.id;
      deletedIds.push(id);
      if (pendingDelete) {
        committedDeleteTokens.push(pendingDelete.token);
        pendingDelete = null;
      }
      const layer = state.pinned.some((item) => item.id === id) ? 'pinned' : 'history';
      const index = state[layer].findIndex((item) => item.id === id);
      if (index < 0) return Promise.reject(new Error('العنصر غير موجود'));
      const [item] = state[layer].splice(index, 1);
      const token = `delete-${++deleteSequence}`;
      pendingDelete = { token, layer, index, item };
      return Promise.resolve({ token });
    }
    if (cmd === 'undo_delete') {
      if (pendingDelete?.token !== args?.token) {
        return Promise.reject(new Error('انتهت مهلة التراجع عن الحذف'));
      }
      state[pendingDelete.layer].splice(pendingDelete.index, 0, pendingDelete.item);
      const standing = pendingDelete.item.id;
      pendingDelete = null;
      // As Rust: the id of the row that stands for the item now.
      return Promise.resolve(standing);
    }
    if (cmd === 'commit_delete') {
      if (pendingDelete && pendingDelete.token === args?.token) {
        committedDeleteTokens.push(pendingDelete.token);
        pendingDelete = null;
      }
      return Promise.resolve(null);
    }
    // IMP-05: a backup with one item new to this shelf.
    if (cmd === 'import_backup') {
      state.pinned = [...state.pinned, { id: `imported-${state.pinned.length}`, type: 'text', text: 'مستورد', isPinned: true }];
      return Promise.resolve({ imported: true, added: 1, skipped: 0, settings: null });
    }
    // IMP-07, as Rust: pinned items only, trimmed, capped, blank clears.
    if (cmd === 'set_label') {
      const item = state.pinned.find((entry) => entry.id === args?.id);
      if (!item) return Promise.reject('raff/label-not-pinned');
      const label = String(args?.label ?? '').trim();
      if ([...label].length > 40) return Promise.reject('raff/label-too-long');
      if (label) item.label = label;
      else delete item.label;
      return Promise.resolve(null);
    }
    if (cmd === 'reorder_pinned') {
      const byId = new Map(state.pinned.map((item) => [item.id, item]));
      state.pinned = args.ids.map((id, order) => ({ ...byId.get(id), pinnedOrder: order }));
      return Promise.resolve(null);
    }
    if (cmd === 'search_items') {
      return Promise.resolve([...searchResults]);
    }
    // The preview widens the panel window towards whichever side has room
    // (Rust measures the screen); `previewSide: null` stands for none.
    if (cmd === 'panel_preview_side') {
      return Promise.resolve(state.previewSide === undefined ? 'left' : state.previewSide);
    }
    if (cmd === 'set_panel_preview') return Promise.resolve(null);
    if (!REGISTERED_COMMANDS.has(cmd)) return Promise.reject(`command ${cmd} not found`);
    return Promise.resolve(null);
  };

  const tauri = {
    core: {
      invoke: (cmd, args) => {
        invocations.push({ cmd, args: structuredClone(args) });
        invokeCounts.set(cmd, (invokeCounts.get(cmd) || 0) + 1);
        // As in the app: the change is announced before the answer arrives,
        // and only for a command that succeeded.
        return answer(cmd, args).then((result) => {
          if (ANNOUNCES.has(cmd)) notify('raff://changed');
          return result;
        });
      },
    },
    event: {
      listen: (event, handler) => {
        listenCalls.set(event, (listenCalls.get(event) || 0) + 1);
        if (!listeners.has(event)) listeners.set(event, new Set());
        listeners.get(event).add(handler);
        return Promise.resolve(() => listeners.get(event)?.delete(handler));
      },
    },
  };

  return {
    tauri,
    emit(event, payload) {
      notify(event, payload);
    },
    /** Ids `search_items` answers with — the rows whose hidden tail matched. */
    setSearchResults(ids) {
      searchResults = ids;
    },
    /** Answers `cmd` with `handler(args, state)` — for a backend outcome the
     *  fake store does not model (an undo folded into a newer copy). */
    respond(cmd, handler) {
      overrides.set(cmd, handler);
    },
    /** Makes one command reject with exactly `reason`, as Rust would. */
    failCommand(cmd, reason) {
      forcedFailures.set(cmd, reason);
    },
    setState(next) {
      state = next;
    },
    getState() {
      return structuredClone(state);
    },
    failForever() {
      remainingFailures = Infinity;
    },
    stopFailing() {
      remainingFailures = 0;
    },
    deletedIds() {
      return [...deletedIds];
    },
    pendingDelete() {
      return pendingDelete ? structuredClone(pendingDelete) : null;
    },
    committedDeleteTokens() {
      return [...committedDeleteTokens];
    },
    listenCallCount(event) {
      return listenCalls.get(event) ?? 0;
    },
    invokeCount(cmd) {
      return invokeCounts.get(cmd) ?? 0;
    },
    invocationArgs(cmd) {
      return invocations.filter((call) => call.cmd === cmd).map((call) => structuredClone(call.args));
    },
    getStateCallCount() {
      return getStateCalls;
    },
  };
}

export function flush(times = 4) {
  let p = Promise.resolve();
  for (let i = 0; i < times; i++) p = p.then(() => new Promise((r) => setTimeout(r, 0)));
  return p;
}

export const wait = (ms) => new Promise((r) => setTimeout(r, ms));

/** Long enough for every retry backoff in panel.js plus slack — read from
 *  panel.js, so a change to the backoffs cannot outrun this wait. */
export const RETRIES_EXHAUSTED_MS =
  JSON.parse(panelSource.match(/const RETRY_DELAYS_MS = (\[[\d, ]*\]);/u)[1]).reduce((a, b) => a + b, 0) + 400;

export function rowIds(dom) {
  return [...dom.window.document.querySelectorAll('.row')].map((r) => r.dataset.id);
}

export function listText(dom) {
  return dom.window.document.getElementById('list').textContent;
}

/** The natural empty-shelf headline. Several suites assert that loading, a
 *  narrowed search and a failed fetch are NEVER confused with it — a claim
 *  that silently becomes vacuous the moment the copy changes and only some of
 *  the call sites are updated. It lives here so a copy change is one edit and
 *  cannot leave a `doesNotMatch` guarding a string the product no longer says.
 *  v4.1 repointed it from «الرفّ فارغ» to «08» COMPONENT 69:397's own wording.
 *  Phase 7 (report §7.4: «الرفّ» names a rack now) made it «سجلّك فارغ», which
 *  the capture-off view shares — so it is the headline with its promise. */
export const EMPTY_SHELF_HEADLINE = /سجلّك فارغ[\s\S]*وسيظهر هنا فورًا/u;
/** The failure state, which the empty shelf must never be mistaken for. */
export const FAILURE_HEADLINE = /تعذّر عرض محتوى رفّ/u;

/** A real, bubbling click — the filter row listens on its container, so a
 *  non-bubbling Event would never reach the delegated handler. */
export function click(dom, el, init = {}) {
  // A MouseEvent (not a bare Event) so modifier-carrying clicks are
  // expressible — ⌥click is a real product gesture: it chooses an item as
  // plain text, exactly like ⌥⏎.
  el.dispatchEvent(
    new dom.window.MouseEvent('click', { bubbles: true, cancelable: true, ...init })
  );
}

/**
 * In-place recovery is reached by ⌘R (and by the failure view's own button);
 * «08 — Product Screens» gives the header only the settings action, so there
 * is no refresh button to click any more. The recovery semantics behind it —
 * soft re-init first, a full reload only if that fails — are unchanged.
 */
/**
 * Moves the selection onto `id` WITHOUT choosing it.
 *
 * Clicking a row is the product's primary action — copy, paste into the
 * previously-active app, keep on the clipboard — so a suite that only needs
 * "this row is the selected one" must not click. It drives the arrow keys the
 * way a user browsing the list does. Selection clamps at both ends rather
 * than wrapping, so walking to the top first makes the position absolute.
 */
export function selectRowByKeyboard(dom, id) {
  const doc = dom.window.document;
  doc.getElementById('search').blur();
  const ids = () => [...doc.querySelectorAll('.row')].map((row) => row.dataset.id);
  const target = ids().indexOf(id);
  if (target < 0) throw new Error(`selectRowByKeyboard: no row "${id}" in [${ids()}]`);

  const press = (key) =>
    dom.window.dispatchEvent(
      new dom.window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })
    );

  for (let i = 0; i <= ids().length; i += 1) press('ArrowUp');
  for (let i = 0; i < target; i += 1) press('ArrowDown');

  const selected = doc.querySelector('.row.selected')?.dataset.id;
  if (selected !== id) {
    throw new Error(`selectRowByKeyboard: wanted "${id}", selection landed on "${selected}"`);
  }
}

export function pressCmdR(dom) {
  dom.window.dispatchEvent(
    new dom.window.KeyboardEvent('keydown', {
      key: 'r',
      code: 'KeyR',
      metaKey: true,
      bubbles: true,
      cancelable: true,
    })
  );
}

/** Clicks one of the designed filter segments (الكل / نص / روابط / صور / مثبّت). */
export function clickFilter(dom, name) {
  const seg = dom.window.document.querySelector(`#filters .segment[data-filter="${name}"]`);
  if (!seg) throw new Error(`no filter segment named ${name}`);
  click(dom, seg);
  return seg;
}

/** The `data-filter` of whichever segment is currently marked active. */
export function activeFilter(dom) {
  return dom.window.document.querySelector('#filters .segment.is-active')?.dataset.filter ?? null;
}

/**
 * Boots the real panel module once, with `location.reload` stubbed so the
 * fallback path is observable instead of tearing the test env down.
 */
let mounted = false;

export async function mountPanel(initialState, options = {}) {
  if (mounted) {
    throw new Error(
      'mountPanel: panel.js runs once per test file (ES modules are cached), so a second mount would ' +
        'draw nothing — give this scenario its own file (see the header of panel-harness.mjs)'
    );
  }
  mounted = true;
  // jsdom locks `location` and `location.reload` down, so rather than stubbing
  // the production call we observe it: jsdom reports an attempted reload as a
  // `jsdomError` on the virtual console. Nothing in `panel.js` is altered for
  // the sake of the tests.
  const reloads = [];
  const virtualConsole = new VirtualConsole();
  virtualConsole.on('jsdomError', (err) => {
    if (/not implemented: navigation/i.test(err.message)) reloads.push(err.message);
  });

  const dom = new JSDOM(indexHtml, { url: 'http://localhost/index.html', virtualConsole });
  dom.window.Element.prototype.scrollIntoView = () => {};
  globalThis.window = dom.window;
  globalThis.document = dom.window.document;

  const fake = createFakeTauri(initialState, options);
  dom.window.__TAURI__ = fake.tauri;

  // jsdom ships no IntersectionObserver, and `panel.js` deliberately falls
  // back to eager loading when it is absent. Tests that need to prove the
  // deferral itself install this controllable stand-in, which records what was
  // observed and lets the test decide when something scrolls into view.
  const observers = [];
  if (options.withIntersectionObserver) {
    class TestIntersectionObserver {
      constructor(callback, init) {
        this.callback = callback;
        this.init = init;
        this.targets = new Set();
        observers.push(this);
      }
      observe(target) {
        this.targets.add(target);
      }
      unobserve(target) {
        this.targets.delete(target);
      }
      disconnect() {
        this.targets.clear();
      }
      /** Reports every currently-observed target as scrolled into view. */
      revealAll() {
        const entries = [...this.targets].map((target) => ({ target, isIntersecting: true }));
        this.callback(entries, this);
      }
    }
    dom.window.IntersectionObserver = TestIntersectionObserver;
    globalThis.IntersectionObserver = TestIntersectionObserver;
  } else {
    delete globalThis.IntersectionObserver;
  }

  const uncaught = [];
  dom.window.addEventListener('error', (e) => uncaught.push(String(e.error ?? e.message)));
  dom.window.addEventListener('unhandledrejection', (e) => uncaught.push(String(e.reason)));

  // Timer bookkeeping is installed before the module runs. Repeating timers
  // catch lifecycle leaks; module-owned feedback durations are captured by
  // callback source so harness flush/retry timers do not pollute assertions.
  const feedbackTimers = [];
  const timers = {
    intervalsCreated: 0,
    feedbackTimeouts: [],
    fireFeedback(duration) {
      const entry = [...feedbackTimers].reverse().find((timer) => timer.ms === duration);
      if (!entry) throw new Error(`no feedback timer scheduled for ${duration}ms`);
      entry.fn();
    },
  };
  const realSetInterval = globalThis.setInterval;
  const realSetTimeout = globalThis.setTimeout;
  globalThis.setInterval = (fn, ms, ...rest) => {
    timers.intervalsCreated++;
    return realSetInterval(fn, ms, ...rest);
  };
  globalThis.setTimeout = (fn, ms, ...rest) => {
    const source = Function.prototype.toString.call(fn);
    if (source.includes('generation !== toastGeneration')) {
      timers.feedbackTimeouts.push(ms);
      feedbackTimers.push({ fn, ms });
    }
    return realSetTimeout(fn, ms, ...rest);
  };
  await import('../../src/js/panel.js');
  await flush();
  return { dom, fake, reloads, uncaught, timers, observers };
}
