// The seven integration scenarios (phase 6.1) run on the preview's own mock
// (`src/js/mock.js`), the way the pages run in a plain browser. A thin bridge
// in front of it records every call, lets a scenario answer a command itself,
// and lets it send the events Rust would send. Items the mock does not hold
// (long texts, links) are laid over its answers.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { JSDOM, VirtualConsole } from 'jsdom';

const src = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../src');
const PAGES = { panel: ['index', 'panel'], settings: ['settings', 'settings'], firstrun: ['firstrun', 'firstrun'] };
export const ARABIC = /[\u0620-\u064a]/u;
export const HINDI_DIGITS = /[\u0660-\u0669\u06f0-\u06f9]/u;

export const flush = async (times = 14) => {
  for (let i = 0; i < times; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
};

export function extraItem(id, type, text, minutes, over = {}) {
  const at = Date.now() - minutes * 60_000;
  return { id, type, text, sourceApp: 'Safari', sourceAppBundleId: 'com.apple.Safari', createdAt: at, isPinned: false, copyCount: 1, pasteCount: 0, lastUsedAt: at, hasImage: false, ...over };
}

let opened = 0;

export async function openPage(name, { lang, query = '', extras = [] }) {
  const [page, script] = PAGES[name];
  const errors = [];
  const virtualConsole = new VirtualConsole();
  virtualConsole.on('jsdomError', (err) => errors.push(err.message));
  const dom = new JSDOM(readFileSync(path.join(src, `${page}.html`), 'utf8'), {
    url: `http://localhost/${page}.html?lang=${lang}${query ? `&${query}` : ''}`,
    virtualConsole,
  });
  const win = dom.window;
  win.Element.prototype.scrollIntoView = () => {};
  win.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} });
  win.addEventListener('error', (e) => errors.push(String(e.error ?? e.message)));
  win.addEventListener('unhandledrejection', (e) => errors.push(String(e.reason)));
  globalThis.window = win;
  globalThis.document = win.document;
  globalThis.location = win.location;

  const calls = [];
  const overrides = new Map();
  const listeners = new Map();
  const laid = extras.map((item) => structuredClone(item));
  const find = (id) => laid.find((item) => item.id === id);
  let mock;
  const answer = async (cmd, args) => {
    if (overrides.has(cmd)) return overrides.get(cmd)(args, () => mock.mockInvoke(cmd, args));
    if (cmd === 'get_item_text' && find(args.id)) return find(args.id).text;
    if (cmd === 'find_in_item' && find(args.id)) {
      const { highlightRanges, normalizeArabic } = await import('../../src/js/logic.js');
      const phrase = normalizeArabic(String(args.query ?? '').trim());
      const hits = highlightRanges(find(args.id).text, phrase).map(([start, end]) => ({ start, end, sentence: [start, end], paragraph: [start, end] }));
      return { source: hits.length ? 'text' : null, context: null, hits, total: hits.length };
    }
    const result = await mock.mockInvoke(cmd, args);
    if (cmd === 'get_state') result.history = [...result.history, ...structuredClone(laid)].sort((a, b) => b.createdAt - a.createdAt);
    if (cmd === 'search_items') {
      const { normalizeArabic } = await import('../../src/js/logic.js');
      const needle = normalizeArabic(String(args.query ?? '').trim());
      return [...result, ...laid.filter((item) => needle && normalizeArabic(item.text).includes(needle)).map((item) => item.id)];
    }
    return result;
  };
  win.__TAURI__ = {
    core: {
      invoke: (cmd, args = {}) => {
        calls.push({ cmd, args: structuredClone(args) });
        return answer(cmd, args);
      },
    },
    event: {
      listen: (event, handler) => {
        if (!listeners.has(event)) listeners.set(event, new Set());
        listeners.get(event).add(handler);
        return mock.mockListen(event, handler);
      },
    },
  };
  mock = await import('../../src/js/mock.js');
  opened += 1;
  await import(`../../src/js/${script}.js?integration${opened}`);
  await flush(30);

  const doc = win.document;
  const settle = () => flush(14);
  const byId = (id) => doc.getElementById(id);
  const key = async (init, target = win) => {
    target.dispatchEvent(new win.KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }));
    await settle();
  };
  const click = async (el) => {
    assert.ok(el, 'nothing to click');
    el.dispatchEvent(new win.MouseEvent('click', { bubbles: true, cancelable: true }));
    await settle();
  };
  const type = async (el, value) => {
    el.value = value;
    el.dispatchEvent(new win.Event('input', { bubbles: true }));
    el.dispatchEvent(new win.Event('change', { bubbles: true }));
    await settle();
  };
  return {
    dom,
    win,
    doc,
    lang,
    byId,
    key,
    click,
    type,
    settle,
    errors,
    calls,
    sent: (cmd) => calls.filter((call) => call.cmd === cmd).map((call) => call.args),
    invoke: (cmd, args) => mock.mockInvoke(cmd, args),
    respond: (cmd, handler) => overrides.set(cmd, handler),
    emit: async (event, payload) => {
      for (const handler of [...(listeners.get(event) ?? [])]) handler({ event, payload });
      await settle();
    },
  };
}

/** The words the app itself wrote under `root`: text and accessible names,
 *  without what the user copied or named (`user`, a list of those strings). */
export function ownWords(root, user = []) {
  const attrs = [...root.querySelectorAll('[aria-label],[placeholder],[title]')].map((el) =>
    ['aria-label', 'placeholder', 'title'].map((name) => el.getAttribute(name) ?? '').join(' '));
  let words = [root.textContent, ...attrs].join(' ');
  for (const text of user) words = words.split(text).join(' ');
  return words;
}

/** The interface is in `page.lang`: its direction, its words under `root`,
 *  and no Hindi digit in anything the app wrote. */
export function speaks(page, root, user = []) {
  assert.equal(page.doc.documentElement.dir, page.lang === 'ar' ? 'rtl' : 'ltr');
  const words = ownWords(root, user);
  if (page.lang === 'en') assert.doesNotMatch(words, ARABIC, `Arabic in the English interface: ${words.match(/.{0,30}[\u0620-\u064a].{0,30}/u)?.[0]}`);
  else assert.match(words, ARABIC);
  assert.doesNotMatch(words, HINDI_DIGITS);
}
