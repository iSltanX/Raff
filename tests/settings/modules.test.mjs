// Settings, a module per tab (conventions §3): the names are a contract later
// phases build on (3.2, 3.5, 4.1, 4.2, 5.3). `settings.js` stays the entry
// that loads and redraws; each module wires its own controls (`mount`) and
// draws from the settings (`render`); `transforms.js` registers a tab, hidden
// until 3.5 fills it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { JSDOM } from 'jsdom';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (file) => readFileSync(path.join(root, file), 'utf8');

const TABS = ['general', 'capture', 'privacy', 'racks', 'learning', 'backup', 'import', 'language', 'transforms'];

test('a module per tab, by the names later phases use', () => {
  for (const name of [...TABS, 'about', 'core', 'tabs', 'apps', 'dialog']) {
    assert.ok(existsSync(path.join(root, `src/js/settings/${name}.js`)), `settings/${name}.js`);
  }
  const entry = read('src/js/settings.js');
  for (const name of [...TABS, 'about']) {
    assert.match(entry, new RegExp(`from './settings/${name}\\.js'`, 'u'), `settings.js loads ${name}`);
  }
  assert.ok(entry.split('\n').length < 220, 'settings.js is the entry, not the tabs');
});

test('each tab module wires itself and draws from the settings', () => {
  for (const name of TABS) {
    const source = read(`src/js/settings/${name}.js`);
    assert.match(source, /export function mount\(/u, `${name}.js mounts`);
    if (!['backup', 'import'].includes(name)) {
      assert.match(source, /export (?:async )?function render\(/u, `${name}.js renders`);
    }
  }
});

test('«التحويلات» is shown (3.5): drawn, named, in the tab order before «حول»', async () => {
  const html = read('src/settings.html');
  const dom = new JSDOM(html, { url: 'http://localhost/settings.html' });
  dom.window.Element.prototype.scrollIntoView = () => {};
  dom.window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
  globalThis.window = dom.window;
  globalThis.document = dom.window.document;
  dom.window.__TAURI__ = {
    core: {
      invoke: (command) =>
        command === 'get_settings'
          ? Promise.resolve({ settings: { hotkey: 'shift+super+v', followSystem: true, historyLimit: 500 }, axTrusted: true })
          : Promise.resolve(command === 'list_running_apps' || command === 'learning_summary' ? [] : null),
    },
    event: { listen: () => Promise.resolve(() => {}) },
  };
  const transforms = await import('../../src/js/settings/transforms.js');
  assert.equal(transforms.TAB.name, 'transforms');
  assert.equal(transforms.TAB.hidden, false);
  await import('../../src/js/settings.js?modules');
  for (let i = 0; i < 12; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
  const doc = dom.window.document;
  const tab = doc.getElementById('settings-tab-transforms');
  const panel = doc.getElementById('settings-panel-transforms');
  assert.ok(tab && panel, 'the tab and its page exist');
  assert.equal(tab.hidden, false);
  assert.ok(tab.textContent.trim(), 'the tab has its name');
  assert.equal(panel.hidden, true, 'not the page shown first');
  assert.equal(tab.getAttribute('aria-controls'), panel.id);
  assert.equal(tab.nextElementSibling, doc.getElementById('settings-tab-about'), 'before «حول»');
});
