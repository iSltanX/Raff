// Thin IPC layer over the audited Rust commands (withGlobalTauri).
// Outside Tauri (plain browser, design review) a mock serves the identity's
// sample items; inside the app `window.__TAURI__` always exists.

// Keep the design-review fixture out of production distributions. Plain-file
// browser previews load it on demand; Tauri always takes the native branch and
// never requests `mock.js` from the packaged asset protocol.
//
// The bridge is looked up on every call, not once at import: in the app it is
// the same object either way, but a test file that mounts several windows in
// turn must reach the one it is mounting now (audit 025).
const invoke = async (command, args) => {
  const bridge = window.__TAURI__;
  if (bridge) return bridge.core.invoke(command, args);
  const { mockInvoke } = await import('./mock.js');
  return mockInvoke(command, args);
};
const listen = async (event, handler) => {
  const bridge = window.__TAURI__;
  if (bridge) return bridge.event.listen(event, handler);
  const { mockListen } = await import('./mock.js');
  return mockListen(event, handler);
};

export const api = {
  getState: () => invoke('get_state'),
  // The Settings window's own read: preferences and states, no shelf.
  getSettings: () => invoke('get_settings'),
  // Ids of rows matching beyond the preview the panel holds.
  searchItems: (query) => invoke('search_items', { query }),
  // «موضع المطابقة» (3.1): where `query` falls inside item `id` —
  // `{ source, context, hits: [{ start, end, sentence, paragraph }], total }`,
  // offsets in UTF-16 units of the whole text (snippet.rs).
  findInItem: (id, query) => invoke('find_in_item', { id, query }),
  // `true` pasted, `false` copied only, or a string naming why it was only
  // copied (`'copiedOverRaff'`, `'targetTaken'`, paste.rs `PasteOutcome`): a
  // new reason must be worded in panel.js, or it reads as the Accessibility
  // fallback.
  // `transform`: «لصق محوَّلًا» (phase 10), one of logic.js `TRANSFORMS` by
  // id; Rust turns the full text. Sent only when asked for: every other
  // paste is what it always was.
  pasteItem: (id, plain = false, transform = null) =>
    invoke('paste_item', transform ? { id, plain, transform } : { id, plain }),
  copyItem: (id) => invoke('copy_item', { id }),
  // The content commands (2.1): an item's whole text (the rows carry 1000
  // characters), and a worked-out text pasted or copied without entering
  // history. `pasteText` answers as `pasteItem` does.
  getItemText: (id) => invoke('get_item_text', { id }),
  pasteText: (text, { plain = false } = {}) => invoke('paste_text', { text, options: { plain } }),
  copyText: (text) => invoke('copy_text', { text }),
  // The custom transforms (3.5): their definitions alone, kept by Rust in a
  // file of their own; the panel runs them on the item's whole text.
  listTransforms: () => invoke('list_transforms'),
  saveTransforms: (transforms) => invoke('save_transforms', { transforms }),
  // Templates (4.2): the pinned items' definitions, and the two values only
  // Rust can read — `{ clipboard, racks: [{ n, text }] }`.
  listTemplates: () => invoke('list_templates'),
  saveTemplate: (template) => invoke('save_template', { template }),
  removeTemplate: (itemId) => invoke('remove_template', { itemId }),
  templateSources: (clipboard, racks) => invoke('template_sources', { clipboard, racks }),
  // «الأكثر استخدامًا» (4.2): `{ enabled, learning, ids }`, ranked by Rust.
  // «وضع العرض» (5.1): whether the screen is being shared now; its changes
  // come as `raff://presentation`.
  presentationState: () => invoke('presentation_state'),
  getUsage: () => invoke('get_usage'),
  setUsageSection: (enabled) => invoke('set_usage_section', { enabled }),
  dismissSuggestion: (id) => invoke('dismiss_suggestion', { id }),
  // «استخرج النص» (feature 09): `{ text, arabic }` for one picture.
  ocrItem: (id) => invoke('ocr_item', { id }),
  togglePin: (id, isPinned) => invoke('toggle_pin', { id, isPinned }),
  reorderPinned: (ids) => invoke('reorder_pinned', { ids }),
  // A pinned item's name (IMP-07); null or blank clears it.
  setLabel: (id, label) => invoke('set_label', { id, label }),
  deleteItem: (id) => invoke('delete_item', { id }),
  undoDelete: (token) => invoke('undo_delete', { token }),
  commitDelete: (token) => invoke('commit_delete', { token }),
  clearHistory: () => invoke('clear_history'),
  // IMP-05: Rust runs the native panels and handles the file. 5.3: what goes
  // in is chosen, and sealed under a password Rust neither keeps nor logs.
  exportBackup: ({ parts, password }) => invoke('export_backup', { parts, password }),
  // Fix 1: the file is read and shown first (`inspect_backup`, read only);
  // its pinned items are added by its token once the user chooses. 5.3: an
  // encrypted file is opened by its password first, and forgotten if the
  // user does not import it. `extra` names the parts only a 5.3 file has.
  inspectBackup: () => invoke('inspect_backup'),
  unlockBackup: (token, password) => invoke('unlock_backup', { token, password }),
  discardBackup: (token) => invoke('discard_backup', { token }),
  importBackup: (token, pinned = true, extra = {}) => invoke('import_backup', { token, pinned, ...extra }),
  clearLearning: () => invoke('clear_learning'),
  learningSummary: () => invoke('learning_summary'),
  // Only the fields being changed; the rest stay as the store holds them.
  updateSettings: (patch) => invoke('update_settings', { settings: patch }),
  getImage: (id) => invoke('get_image', { id }),
  // The original picture, for the preview (the thumbnail past 4 MB).
  getFullImage: (id) => invoke('get_image', { id, full: true }),
  hidePanel: () => invoke('hide_panel'),
  // The preview beside the panel: which side has room, then widen/narrow.
  panelPreviewSide: () => invoke('panel_preview_side'),
  setPanelPreview: (side) => invoke('set_panel_preview', { side }),
  showPanel: () => invoke('show_panel'),
  openSettings: () => invoke('open_settings'),
  openAbout: () => invoke('open_about'),
  openRepository: () => invoke('open_repository'),
  openPrivacyPolicy: () => invoke('open_privacy_policy'),
  axStatus: () => invoke('ax_status'),
  requestAccessibility: () => invoke('request_accessibility'),
  openAccessibilitySettings: () => invoke('open_accessibility_settings'),
  // `openPanel`: «افتح رفّ» — Rust opens the panel only once the welcome is
  // marked done, then closes it (026 ج3).
  firstrunDone: (openPanel = false) => invoke('firstrun_done', { openPanel }),
  // «ابدأ الحفظ» (`start`) or «لاحقًا» (consent.rs).
  answerCaptureConsent: (start) => invoke('answer_capture_consent', { start }),
  listRunningApps: () => invoke('list_running_apps'),
  checkForUpdate: () => invoke('check_for_update'),
  downloadAndInstallUpdate: () => invoke('download_and_install_update'),
  restartToUpdate: () => invoke('restart_to_update'),
  consumeUpdateIntent: () => invoke('consume_update_intent'),
  openUpdates: () => invoke('open_updates'),
  // Capture status actions shared by the panel strip, Settings and the menu.
  resumeCapture: () => invoke('resume_capture'),
  // In-app problem report: Rust builds, freezes, sends and copies.
  openReport: () => invoke('open_report'),
  reportPrepare: (kind, category, description) => invoke('report_prepare', { kind, category, description }),
  reportSend: () => invoke('report_send'),
  reportCopy: () => invoke('report_copy'),
  reportCopyNumber: (id) => invoke('report_copy_number', { id }),
  reportPickImage: () => invoke('report_pick_image'),
  reportPasteImage: () => invoke('report_paste_image'),
  reportRemoveImage: () => invoke('report_remove_image'),
  diagnosticsCopy: () => invoke('diagnostics_copy'),
  restartApp: () => invoke('restart_app'),
  // «الرفوف» (م-ر١): what is on them, as previews; a locked rack's never.
  getRacks: () => invoke('get_racks'),
  // A history or pinned row onto rack `n` (from 1).
  putOnRack: (n, id) => invoke('put_on_rack', { n, id }),
  clearRack: (n) => invoke('clear_rack', { n }),
  // A locked rack (المرحلة ١٣ب): the secret field's text, sealed onto rack
  // `n` and never kept as text; and «اطلب التأكيد قبل الفتح», which asks the
  // owner when it is turned off (raff/locked-cancelled when they decline).
  sealOntoRack: (n, text) => invoke('seal_onto_rack', { n, text }),
  setLockedConfirm: (on) => invoke('set_locked_confirm', { on }),
  // The panel's paste from a rack (المرحلة ١٢): `true` once pasted, `false`
  // with no app to paste into; refusals by code (raff/racks-off,
  // raff/no-such-rack, raff/rack-empty, raff/needs-accessibility).
  pasteFromRack: (n, plain = false) => invoke('paste_from_rack', { n, plain }),
  // A queue's values (3.2): all of them as previews; their texts in the order
  // they paste, for «الصقها معًا»; one edit (`{ op: 'move', id, to }`,
  // `remove`, `reverse`, `firstToEnd`, `restoreLast`, `rewind`, `loop`); and
  // the values «قسّم إلى طابور» made, added all together or not at all
  // (raff/queue-room). Each answers the queue as it now stands.
  getQueue: (n) => invoke('get_queue', { n }),
  getQueueText: (n) => invoke('get_queue_text', { n }),
  editQueue: (n, edit) => invoke('edit_queue', { n, edit }),
  // From a composition (4.1): `from`, the rows its values came from, and
  // `memory`, pieces collected from an app kept in memory alone — what is
  // kept in memory goes on a temporary queue alone (raff/memory-only-rack).
  addToQueue: (n, values, id = null, { from = null, memory = false } = {}) =>
    invoke('add_to_queue', from || memory ? { n, values, id, from, memory } : { n, values, id }),
  // «سياسة كل تطبيق» (4.1): what is held from one app — `{ onDisk, inMemory,
  // pinned }` — and every history row from it forgotten (the count gone).
  savedFromApp: (bundleId) => invoke('saved_from_app', { bundleId }),
  forgetFromApp: (bundleId) => invoke('forget_from_app', { bundleId }),
  // «استبعد هذا التطبيق» from an item (22): `{ added, saved }`; its Undo
  // takes back the panel's own last exclusion alone.
  excludeApp: (bundleId) => invoke('exclude_app', { bundleId }),
  undoExcludeApp: (bundleId) => invoke('undo_exclude_app', { bundleId }),
  // «التجميع أثناء النسخ» (06): `{ active, count, full }`, and its pieces in
  // the order copied — `{ text, type, sourceApp }` — when it ends.
  collectStart: () => invoke('collect_start'),
  collectState: () => invoke('collect_state'),
  collectCancel: () => invoke('collect_cancel'),
  collectFinish: () => invoke('collect_finish'),
  // The refusals and warnings a shortcut being recorded would meet;
  // `target` is `{ kind: 'panel' }` or `{ kind: 'copy' | 'paste', n }`.
  checkHotkey: (accel, target) => invoke('check_hotkey', { accel, target }),
  // A key pressed in the racks' switcher (المرحلة ١٣): `next`, `previous`,
  // `pick` with `n`, `confirm` (⇧ for plain text) or `cancel`.
  switcherKey: (key, n = null, shift = false) => invoke('switcher_key', { key, n, shift }),
};

export const on = (event, handler) => listen(event, handler);
