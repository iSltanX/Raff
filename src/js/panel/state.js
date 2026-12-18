// What the panel's modules share (2.1): the state they all read and write,
// in one object, so a module sets `S.selectedId` where the single file once
// set `selectedId`. Each module keeps to itself what only it needs.
//
// The list area has three distinct states and they must never be confused:
//   'loading' — the first fetch has not answered yet
//   'ready'   — data is in hand (which may legitimately be zero items)
//   'error'   — data could not be fetched, or rendering threw
// Only 'ready' + zero items is the natural empty shelf.

export const S = {
  /** `get_state` as last read, with the mutations still on their way. */
  state: { pinned: [], history: [], settings: null, axTrusted: false },
  /** `get_racks` as last read (phase 9): `{ enabled, racks: [{ n, item }] }`,
   *  or null when it could not be read — then no chips, and the mark. */
  racks: null,
  query: '',
  filter: 'all',
  selectedId: null,
  /** The flat filtered list, newest first. */
  visible: [],
  phase: 'loading',
  // The webview is never destroyed — Rust orders the NSPanel in and out, and a
  // concealed panel is still laid out on screen at alpha 0. So «hidden» means
  // nobody can see it, not that its JavaScript stopped: every capture used to
  // rebuild a thousand rows for an audience of no one.
  isShown: false,
  /** The delete whose «تراجع» is offered: `{ token, snapshot, after }`. */
  activeDelete: null,
  /** A paste Rust has not answered yet (DS-001). */
  pasting: false,
  /** What the preview should show — `{ id, mode }`, `mode` 'hover' (it
   *  closes when the pointer leaves) or 'held' (keys or a right-click). */
  previewWant: null,
  /** Bumped on every refresh, so a slower answer never clobbers a fresher. */
  refreshToken: 0,
  /** What the capture strip last said to someone looking at the panel. */
  shownStripText: null,
  /** The row a click chose, while the pointer has not left it. */
  chosenUnderPointer: null,
  /** A row being dragged onto a rack: `{ id, x, y, ghost, over }`. */
  rowDrag: null,
  /** The pending «N results» announcement. */
  countTimer: null,
};

/** What the entry module owns and the others call back into — its item
 *  operations, refresh, the actions menu — bound by `panel.js` before
 *  anything can run them. Not an import of panel.js: a module that imported
 *  its own entry would load a second copy of it wherever the entry is loaded
 *  under another URL (a test's `panel.js?x`). */
export const hooks = {};

/** Long enough to glance at; a delete's receipt is longer, and a toast that
 *  carries a button the user needs time to act on longer still. */
export const PIN_TOAST_MS = 3000;
export const DELETE_TOAST_MS = 5000;
export const ACCESS_TOAST_MS = 6000;
