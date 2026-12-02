// The racks' half of the clipboard contract (REPORT §١٠، المرحلة ١١).
//
// paste-clipboard-contract.test.mjs keeps its meaning — the panel's chosen
// item STAYS on the clipboard — because the racks restore from their own
// files only. These invariants are guarded at the source level, as that file
// does, since a live NSPasteboard and a real frontmost app cannot be had in
// a test; the engine's behaviour is tested in Rust against private
// pasteboards (rack_session.rs, pb_snapshot.rs).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));
const src = path.join(here, '..', 'src-tauri', 'src');
const read = (file) => readFileSync(path.join(src, file), 'utf8');
/** A Rust file's production code: everything before its tests. */
const production = (file) => read(file).split(/\n#\[cfg\(test\)\]\n(?:pub\(crate\) )?mod /u)[0];
/** Code without its comments: what the compiler sees, roughly. */
const code = (source) =>
  source
    .split('\n')
    .filter((line) => !/^\s*\/\//u.test(line))
    .join('\n');
/** The body of `fn name` in `source`, to the brace that closes it at the
 *  fn's own indentation. */
const body = (source, name) => {
  const start = source.search(new RegExp(`\\bfn ${name}\\b`, 'u'));
  assert.ok(start >= 0, `fn ${name}`);
  const lineStart = source.lastIndexOf('\n', start) + 1;
  const indent = source.slice(lineStart, start).match(/^ */u)[0];
  const rest = source.slice(start);
  const end = rest.indexOf(`\n${indent}}\n`);
  assert.ok(end > 0, `the end of fn ${name}`);
  return rest.slice(0, end + 1);
};

test('the clipboard is restored from the racks\' own files, and nowhere else', () => {
  const restorers = [];
  for (const file of readdirSync(src).filter((f) => f.endsWith('.rs'))) {
    const code = production(file);
    if (/\bpb::restore\(|pb_snapshot::restore\(|\bfn restore\(board/u.test(code)) restorers.push(file);
  }
  assert.deepEqual(restorers.sort(), ['pb_snapshot.rs', 'rack_session.rs']);
  // The panel's paste never puts a previous clipboard back.
  assert.doesNotMatch(production('paste.rs'), /pb_snapshot|rack_session::|Snapshot/u);
});

test('every restore is preceded by the count it waits on still being C1', () => {
  const engine = production('rack_session.rs');
  // One place writes S back: `restore_if`, which first checks the count.
  assert.equal(engine.match(/pb::restore\(/gu)?.length, 1);
  const restoreIf = body(engine, 'restore_if');
  const check = restoreIf.indexOf('board.changeCount() != c1');
  const write = restoreIf.indexOf('pb::restore(');
  assert.ok(check >= 0 && check < write, 'the count is checked before S is written');
  assert.match(restoreIf.slice(check, write), /return Deadline::Kept/u, 'and a moved count keeps the user\'s copy');
  // The timer and quitting both go through `restore_now`: the session's
  // generation, and the gate tried — never waited on with the session held
  // (review ٥).
  const now = body(engine, 'restore_now');
  assert.match(now, /on_deadline\(gen,[\s\S]*?\.gate\(\)\.try_hold\(\)\?[\s\S]*?restore_if\(/u);
  assert.match(body(engine, 'restore_after'), /restore_now\(gen,/u);
  assert.match(body(engine, 'flush'), /restore_now\(gen,/u);
  // A restored secret is cleared only if the count is still the restore's.
  const clear = body(engine, 'clear_if');
  assert.ok(clear.indexOf('board.changeCount() == count') < clear.indexOf('clearContents()'));
});

test('every touch of the pasteboard in a rack operation is under the gate', () => {
  const engine = production('rack_session.rs');
  // The writes and the reads that need the gate, and where each must find it.
  for (const name of ['copy_inner', 'paste_inner', 'clear_if', 'settle_promise']) {
    const fn = body(engine, name);
    const held = fn.indexOf('.gate().hold()');
    assert.ok(held >= 0, `${name} holds the gate`);
    for (const touch of ['pb::take(', 'pb::write_marked(', 'pb::write_promised(', 'pb::read_rack(', 'clearContents()']) {
      let at = fn.indexOf(touch);
      while (at >= 0) {
        assert.ok(at > held, `${name}: ${touch} after the gate is held`);
        at = fn.indexOf(touch, at + 1);
      }
    }
  }
  // `restore_if` is handed the held gate and records the count it wrote.
  const restoreIf = body(engine, 'restore_if');
  assert.match(restoreIf, /held: &mut MutexGuard<'_, Option<isize>>/u);
  assert.match(restoreIf, /\*\*held = Some\(c2\)/u);
  // The copy keeps the gate from the snapshot to the restore: one hold.
  const copy = body(engine, 'copy_inner');
  assert.equal(copy.match(/\.gate\(\)\.hold\(\)/gu)?.length, 1);
  // The monitor's gate is the very one: `OwnWrites::hold`.
  assert.match(production('monitor.rs'), /pub\(crate\) fn hold\(&self\) -> MutexGuard<'_, Option<isize>>/u);
});

test('every write the racks make is marked and stays on this Mac', () => {
  const pb = production('pb_snapshot.rs');
  for (const name of ['write_marked', 'write_promised']) {
    const fn = body(pb, name);
    assert.match(fn, /prepareForNewContentsWithOptions\(NSPasteboardContentsOptions::CurrentHostOnly\)/u, name);
    assert.match(fn, /\bmark\(/u, `${name} marks Transient and the source`);
  }
  const mark = body(pb, 'mark');
  assert.match(mark, /TRANSIENT/u);
  assert.match(mark, /SOURCE/u);
});

test('a snapshot is never serialized, cloned or printed', () => {
  const pb = production('pb_snapshot.rs');
  const before = pb.slice(0, pb.indexOf('pub struct Snapshot'));
  const attributes = before.slice(before.lastIndexOf('\n\n'));
  assert.doesNotMatch(attributes, /derive/u, attributes);
  assert.doesNotMatch(code(pb), /Serialize/u);
  assert.match(pb, /impl Drop for Snapshot/u);
});

test('the racks\' shortcuts reach the engine off the main thread, and nothing unregisters them all', () => {
  const hotkeys = production('hotkeys.rs');
  assert.match(hotkeys, /pub const RACKS_LIVE: bool = true;/u);
  const dispatch = body(hotkeys, 'dispatch');
  // Through the chord's routing (المرحلة ١٣): a rack's own shortcut ends a
  // chord waiting for its digit, then goes to the engine as before.
  assert.match(dispatch, /Route::Rack \{ paste, n \} => \{[^}]*crate::rack_session::start\(paste, n, key\(\)\)/su);
  assert.match(production('chord.rs'), /Action::Paste\(n\) => Route::Rack \{ paste: true, n \}/u);
  assert.match(production('chord.rs'), /Action::Copy\(n\) => Route::Rack \{ paste: false, n \}/u);
  // `start` hands the work to a thread of its own at once.
  const start = body(production('rack_session.rs'), 'start');
  assert.match(start, /std::thread::Builder::new\(\)/u);
  for (const file of readdirSync(src).filter((f) => f.endsWith('.rs'))) {
    assert.doesNotMatch(code(read(file)), new RegExp(['unregister', '_all'].join(''), 'u'), file);
  }
});

test('the HUD gets the content alone, and takes neither the mouse nor the key', () => {
  const hud = production('hud.rs');
  assert.match(hud, /app\.emit_to\(HUD_LABEL, "raff:\/\/hud"/u);
  assert.doesNotMatch(hud, /app\.emit\("raff:\/\/hud"/u);
  assert.match(hud, /set_ignore_mouse_events\(true\)/u);
  assert.match(hud, /set_style_mask\(NON_ACTIVATING\)/u);
  // The page calls no command.
  const page = readFileSync(path.join(here, '..', 'src', 'js', 'hud.js'), 'utf8');
  assert.doesNotMatch(page, /invoke\(/u);
});

test('nothing reaches the menu-bar icon while the store is held', () => {
  // Review ١: `ax_trusted_noted` tells the tray, and the tray's state must
  // never take the store — std's Mutex is not re-entrant, and both payloads
  // used to ask it with the store held.
  const commands = production('commands.rs');
  for (const name of ['get_settings', 'get_state']) {
    const fn = body(commands, name);
    const asked = fn.indexOf('ax_trusted_noted()');
    const locked = fn.indexOf('lock_store(');
    assert.ok(asked >= 0 && locked >= 0, name);
    assert.ok(asked < locked, `${name} asks Accessibility before it takes the store`);
  }
  const tray = production('tray.rs');
  for (const name of ['apply_quiet_state', 'tooltip_for', 'note_permission', 'note_paste_permission']) {
    assert.doesNotMatch(body(tray, name), /lock_store\(/u, `${name} takes no store`);
  }
});

test('only the panel may take the key; the HUD never does', () => {
  // Review ٧: `canBecomeKeyWindow` is replaced on the whole RawNSPanel class,
  // which the HUD is too.
  const panel = production('panel.rs');
  const canBecomeKey = panel.slice(panel.indexOf('fn can_become_key('));
  assert.match(canBecomeKey.slice(0, 600), /PANEL_WINDOW/u, 'it answers for the panel alone');
});
