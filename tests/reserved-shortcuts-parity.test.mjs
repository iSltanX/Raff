// The shortcuts رفّ never takes (ت١١٧، AR-1): Rust refuses them when one is
// saved (`hotkeys::reserved`, from `EDIT_KEYS` and `SYSTEM_KEYS`), and the
// page refuses the same ones before asking (`hotkeyRefusal`), warns of a saved
// one (`panel.js`) and says what macOS does with it (`settings.js`). Four
// lists, one rule: they move together or this fails.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { hotkeyRefusal } from '../src/js/logic.js';

const read = (file) => readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
/** The panel's source since 2.1: panel.js and its modules under src/js/panel/
 *  and src/js/actions/, read in full. */
const panelSource = () =>
  [
    'src/js/panel.js',
    ...['panel', 'actions'].flatMap((dir) =>
      readdirSync(new URL(`../src/js/${dir}`, import.meta.url), { recursive: true })
        .filter((f) => f.endsWith('.js'))
        .sort()
        .map((f) => `src/js/${dir}/${f}`)
    ),
  ]
    .map(read)
    .join('\n');
const rustList = (source, name) => {
  const body = source.match(new RegExp(`const ${name}: \\[&str; \\d+\\] = \\[([^\\]]*)\\];`, 'u'))?.[1];
  assert.ok(body, `${name} in hotkeys.rs`);
  return [...body.matchAll(/"([^"]+)"/gu)].map((m) => m[1]);
};

const hotkeys = read('src-tauri/src/hotkeys.rs');
const EDIT = rustList(hotkeys, 'EDIT_KEYS');
const SYSTEM = rustList(hotkeys, 'SYSTEM_KEYS');

test('Rust reserves ⌘ with the edit and window keys, and ⌘Tab and ⌘Space', () => {
  assert.deepEqual(EDIT, ['c', 'v', 'x', 'a', 'z', 'q', 'w']);
  assert.deepEqual(SYSTEM, ['tab', 'space']);
  assert.match(hotkeys, /combo\.mods == Mods::CMD\s*&& \(EDIT_KEYS\.contains\(&combo\.key\(\)\) \|\| SYSTEM_KEYS\.contains/u);
});

test('the page refuses exactly what Rust reserves, ⌘ alone with the key', () => {
  const reserved = new Set([...EDIT, ...SYSTEM]);
  const keys = [...'abcdefghijklmnopqrstuvwxyz0123456789', 'tab', 'space', 'return', 'escape', 'delete', 'up', 'down'];
  for (const key of keys) {
    assert.equal(hotkeyRefusal(`super+${key}`) === 'shared', reserved.has(key), `⌘${key}`);
  }
  for (const key of reserved) {
    for (const mods of ['alt+super', 'ctrl+super', 'shift+super']) {
      assert.equal(hotkeyRefusal(`${mods}+${key}`), null, `${mods}+${key}: with another modifier it is free`);
    }
  }
});

test('the panel warns, and Settings names what macOS does, for the system keys alone', () => {
  const panel = panelSource();
  const listed = panel.match(/const SYSTEM_HOTKEYS = new Set\(\[([^\]]*)\]\);/u)?.[1] ?? '';
  const inPanel = [...listed.matchAll(/'super\+([a-z]+)'/gu)].map((m) => m[1]);
  assert.deepEqual(inPanel.sort(), [...SYSTEM].sort());
  const settings = read('src/js/settings.js');
  const sharedUse = settings.match(/function sharedUse\(accel\) \{([\s\S]*?)\n\}/u)?.[1] ?? '';
  const named = [...sharedUse.matchAll(/accel === 'super\+([a-z]+)'/gu)].map((m) => m[1]);
  assert.deepEqual(named.sort(), [...SYSTEM].sort());
});

// 3.1: the compose keys — ⌥A add, ⌥V paste the collection, ⇧↵ paste
// together, ⇧↑ ⇧↓ pick, ⌘G ⇧⌘G between the places a search matched — are
// keys nothing in the panel took before, and none is one Rust reserves.
test('the compose keys take nothing the panel or macOS already holds', () => {
  const keys = read('src/js/panel/keys.js');
  for (const code of ['KeyA', 'KeyV', 'KeyG']) {
    assert.doesNotMatch(keys, new RegExp(`'${code}'`, 'u'), `keys.js does not handle ${code}`);
  }
  // ⇧ with ↵ or an arrow meant nothing of its own: ⇧↵ fell to ↵, ⇧↓ to ↓.
  assert.doesNotMatch(keys, /e\.shiftKey && \(?e\.key === '(Enter|ArrowDown|ArrowUp)'/u);
  for (const accel of ['alt+a', 'alt+v', 'shift+return', 'shift+up', 'shift+down', 'super+g', 'shift+super+g']) {
    assert.notEqual(hotkeyRefusal(accel), 'shared', `${accel} is not reserved`);
  }
  const compose = read('src/js/panel/compose.js');
  assert.match(compose, /add: \{ code: 'KeyA', label: '⌥A', aria: 'Alt\+A' \}/u);
  assert.match(compose, /paste: \{ code: 'KeyV', label: '⌥V', aria: 'Alt\+V' \}/u);
  // The racks' own shortcuts still come first (keys.js asks them first too).
  assert.match(compose, /if \(rackKeyFor\(e\)\) return;/u);
});
