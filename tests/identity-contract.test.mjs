// The رفّ identity contract: palette, type, icons, window geometry and the
// invariants the panel depends on. Values here are the design decisions, so a
// regression has to be deliberate to get past them.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));
const project = path.join(here, '..');
const read = (file) => readFileSync(path.join(project, file), 'utf8');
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

const CSS = ['tokens.css', 'controls.css', 'panel.css', 'settings.css', 'about.css', 'update.css', 'firstrun.css', 'report.css'];
const HTML = ['index.html', 'settings.html', 'about.html', 'update.html', 'firstrun.html', 'report.html'];

function block(css, selector) {
  const match = css.match(new RegExp(`${selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*\\{([^}]*)\\}`, 'u'));
  return match?.[1] ?? '';
}

function token(css, scope, name) {
  return block(css, scope).match(new RegExp(`${name}:\\s*([^;]+);`, 'u'))?.[1].trim();
}

function luminance(hex) {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
  const lin = (c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

function contrast(a, b) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

test('the «المدّ» palette is the only palette, in both appearances', () => {
  // Approved with the identity «المدّ» (2026-11-19, canvas «رفّ — الهوية»):
  // neutrals leaning to teal, teal for the shadda, for what is pressed and for
  // focus, yellow only under a search match, and a red danger. Every value is
  // an OKLCH step: teal 600 is oklch(0.55 0.089 200), the shadda in Light, and
  // teal 400 is oklch(0.75 0.089 200), the shadda in Dark.
  const tokens = read('src/tokens.css');
  assert.equal(token(tokens, ':root', '--ink'), '#111919');
  assert.equal(token(tokens, ':root', '--bg-canvas'), '#eff3f3');
  assert.equal(token(tokens, ':root', '--bg-window'), '#f8fafa');
  assert.equal(token(tokens, ':root', '--accent'), '#158186');
  assert.equal(token(tokens, ':root', '--brand-accent'), '#158186');
  assert.equal(token(tokens, ':root', '--danger'), '#b71824');
  assert.equal(token(tokens, ':root', '--line-strong'), '#e2e7e8');
  assert.equal(token(tokens, ":root[data-appearance='dark']", '--ink'), '#f8fafa');
  assert.equal(token(tokens, ":root[data-appearance='dark']", '--bg-window'), '#182021');
  assert.equal(token(tokens, ":root[data-appearance='dark']", '--accent'), '#62bfc4');
  assert.equal(token(tokens, ":root[data-appearance='dark']", '--brand-accent'), '#62bfc4');

  for (const file of [...CSS, ...HTML]) {
    const text = read(`src/${file}`).toLowerCase();
    assert.doesNotMatch(
      text,
      /#c4704b|#d4855a|#a85a3a|terracotta|#56644c|#86947b|--brand-sage|#a84a24|#c25a2f|#8a3c1d|#ef9d79|#f5f1ea|#fcfaf7|#1f1915|#221e1b/u,
      `${file} carries no previous-identity colour`
    );
  }
  for (const file of CSS.slice(1)) {
    assert.doesNotMatch(read(`src/${file}`), /--(?:color|metric|figma)-/u, `${file} uses the current token names`);
  }
});

test('the design is flat: no shadow, gradient or frosted glass anywhere', () => {
  // «لا تستخدم هذه الأنماط»: layers part by tone and a 1px line. A ring drawn
  // with box-shadow (no offset, no blur) is a line, and a gradient between two
  // identical stops is a solid overlay; nothing else passes.
  for (const file of CSS) {
    const css = read(`src/${file}`).replace(/\/\*[\s\S]*?\*\//gu, '');
    assert.doesNotMatch(css, /--shadow-|backdrop-filter|drop-shadow|text-shadow/u, file);
    for (const [, value] of css.matchAll(/box-shadow:\s*([^;]+);/gu)) {
      for (const layer of value.split(/,(?![^(]*\))/u).map((v) => v.trim())) {
        assert.match(layer, /^(?:none|(?:inset\s+)?0(?:px)?\s+0(?:px)?\s+0(?:px)?\s+[\d.]+px\s+\S.*)$/u, `${file}: box-shadow ${layer}`);
      }
    }
    for (const [, a, b] of css.matchAll(/linear-gradient\(([^,()]+(?:\([^)]*\))?),\s*([^,()]+(?:\([^)]*\))?)\)/gu)) {
      assert.equal(a.trim(), b.trim(), `${file}: a gradient between different colours`);
    }
    assert.doesNotMatch(css, /(?:radial|conic)-gradient/u, file);
  }
});

test('every window draws its own thin, flat scroll bar', () => {
  // Settings loads tokens.css but not controls.css; with the bar defined only
  // in controls, its pages showed the system's wide grey bar (live review).
  const tokens = read('src/tokens.css');
  assert.match(tokens, /::-webkit-scrollbar\s*\{[^}]*width:\s*8px;/u);
  assert.match(tokens, /::-webkit-scrollbar-thumb\s*\{[^}]*background:\s*var\(--line-strong\) padding-box;/u);
  for (const file of HTML) {
    assert.match(read(`src/${file}`), /href="tokens\.css"/u, `${file} loads tokens.css`);
  }
});

test('findings of the independent UI review stay fixed', () => {
  // The stale-hotkey warning is a .callout: Settings must load controls.css.
  assert.match(read('src/settings.html'), /href="controls\.css"/u);
  // «مثبّت» shows four row actions (move ↑↓, pin, delete). Phase 7: they
  // float over the row's end on its own tone, so nothing shows through them
  // and no time slot is reserved for them.
  assert.match(read('src/panel.css'), /\.row-actions\s*\{[^}]*background:[^;]*var\(--bg-glass\);/u);
  assert.match(panelSource(), /row\.classList\.add\('has-reorder'\)/u);
  // Reduced motion: an install with no progress must not read as a fixed 30%.
  assert.match(
    read('src/update.css'),
    /@media \(prefers-reduced-motion: reduce\)\s*\{\s*\.update-bar\.indeterminate \.update-bar-fill\s*\{[^}]*width:\s*100%;[^}]*animation:\s*none;/u
  );
  // A settings page that takes the focus shows it.
  assert.match(read('src/settings.css'), /\.settings-page:focus-visible\s*\{[^}]*outline:\s*2px solid var\(--focus\);/u);
});

test('the preview geometry agrees across Rust, CSS and the browser mock', () => {
  // 340pt preview + 16pt gap = the 356pt the window widens by; the panel
  // keeps its 460, so the preview starts 476 from the panel's own edge.
  const extra = Number(read('src-tauri/src/panel.rs').match(/const PREVIEW_EXTRA: f64 = ([\d.]+);/u)[1]);
  const css = read('src/panel.css');
  const width = Number(block(css, '.preview-pane').match(/width:\s*(\d+)px;/u)[1]);
  const offset = Number(css.match(/html\[data-preview='left'\] \.preview-pane\s*\{\s*right:\s*(\d+)px;/u)[1]);
  const panel = Number(css.match(/html\[data-preview\] \.panel\s*\{[^}]*width:\s*(\d+)px;/u)[1]);
  assert.equal(panel, 460);
  assert.equal(extra, width + 16, 'the window widens by the preview and its gap');
  assert.equal(offset, panel + 16, 'the preview sits one gap beyond the panel');
  assert.match(read('src/js/mock.js'), new RegExp(`innerWidth >= ${panel + extra}`, 'u'));
});

test('the toast action stays legible on its washed button in both appearances', () => {
  const tokens = read('src/tokens.css');
  const rgba = (value) => {
    if (value.startsWith('#')) return [1, 3, 5].map((i) => parseInt(value.slice(i, i + 2), 16)).concat(1);
    return value.match(/[\d.]+/gu).map(Number);
  };
  const toHex = (rgb) => `#${rgb.map((c) => Math.round(c).toString(16).padStart(2, '0')).join('')}`;
  for (const scope of [':root', ":root[data-appearance='dark']"]) {
    const pick = (name) => token(tokens, scope, name) ?? token(tokens, ':root', name);
    const [r, g, b, a] = rgba(pick('--inverse-wash'));
    const base = rgba(pick('--bg-inverse'));
    const button = toHex([r, g, b].map((c, i) => c * a + base[i] * (1 - a)));
    const ratio = contrast(pick('--accent-on-inverse'), button);
    assert.ok(ratio >= 4.5, `${scope}: ${ratio.toFixed(2)}:1`);
  }
});

test('reading text keeps AA contrast on its surfaces in Light and Dark', () => {
  const tokens = read('src/tokens.css');
  for (const scope of [':root', ":root[data-appearance='dark']"]) {
    for (const surface of ['--bg-window', '--bg-canvas', '--bg-raised']) {
      for (const ink of ['--ink', '--ink-2', '--ink-3', '--accent-ink', '--danger-ink', '--warning-ink', '--success-ink']) {
        const ratio = contrast(token(tokens, scope, ink), token(tokens, scope, surface));
        assert.ok(ratio >= 4.5, `${scope} ${ink} on ${surface} is ${ratio.toFixed(2)}:1`);
      }
    }
    for (const [fg, bg] of [['--on-accent', '--accent'], ['--on-accent', '--accent-hover'], ['--on-danger', '--danger'], ['--ink-inverse', '--bg-inverse'], ['--accent-on-inverse', '--bg-inverse'], ['--danger-on-inverse', '--bg-inverse']]) {
      const ratio = contrast(token(tokens, scope, fg) ?? token(tokens, ':root', fg), token(tokens, scope, bg));
      assert.ok(ratio >= 4.5, `${scope} ${fg} on ${bg} is ${ratio.toFixed(2)}:1`);
    }
    // What identifies a control or its state needs 3:1 (WCAG 1.4.11), on
    // every surface it is drawn on: the raised card, the window, the canvas,
    // and for the accent the selected row its leading bar sits on.
    for (const fg of ['--toggle-off', '--control-off', '--line-input', '--accent', '--focus']) {
      for (const surface of ['--bg-raised', '--bg-window', '--bg-canvas']) {
        const ratio = contrast(token(tokens, scope, fg), token(tokens, scope, surface));
        assert.ok(ratio >= 3, `${scope} ${fg} on ${surface} is ${ratio.toFixed(2)}:1`);
      }
    }
    for (const fg of ['--accent', '--focus']) {
      const ratio = contrast(token(tokens, scope, fg), token(tokens, scope, '--bg-selected'));
      assert.ok(ratio >= 3, `${scope} ${fg} on --bg-selected is ${ratio.toFixed(2)}:1`);
    }
    // The search field's focus ring is --line-input on --bg-sunken, a wash
    // laid over the panel's --bg-glass.
    const pick = (name) => token(tokens, scope, name) ?? token(tokens, ':root', name);
    const [r, g, b, a] = pick('--bg-sunken').match(/[\d.]+/gu).map(Number);
    const base = [1, 3, 5].map((i) => parseInt(pick('--bg-glass').slice(i, i + 2), 16));
    const sunken = `#${[r, g, b].map((c, i) => Math.round(c * a + base[i] * (1 - a)).toString(16).padStart(2, '0')).join('')}`;
    const ring = contrast(pick('--line-input'), sunken);
    assert.ok(ring >= 3, `${scope} --line-input on --bg-sunken is ${ring.toFixed(2)}:1`);
  }
});

test('the accent draws and fills but never writes text', () => {
  // Teal 600 is 4.44:1 on the window at most: enough for a control (3:1), not
  // for text (4.5:1). Text in teal is --accent-ink, teal 700.
  for (const file of CSS) {
    const css = read(`src/${file}`).replace(/\/\*[\s\S]*?\*\//gu, '');
    assert.doesNotMatch(css, /(?:^|[\s;{])color:\s*var\(--(?:accent|focus|brand-accent)\)/u, `${file} writes text in --accent`);
  }
});

test('type is Cairo, Almarai, Inter and JetBrains Mono, one role each', () => {
  const tokens = read('src/tokens.css');
  const faces = [...tokens.matchAll(/font-family:\s*'([^']+)'/gu)].map((m) => m[1]);
  assert.deepEqual([...new Set(faces)].sort(), ['Almarai', 'Cairo', 'Inter', 'JetBrains Mono']);
  const fonts = readdirSync(path.join(project, 'src/fonts')).filter((f) => f.endsWith('.ttf'));
  assert.ok(fonts.every((f) => /^(Cairo|Almarai|Inter|JetBrainsMono)-/u.test(f)), fonts.join(', '));
  for (const face of tokens.matchAll(/url\('(fonts\/[^']+)'\)/gu)) {
    assert.ok(existsSync(path.join(project, 'src', face[1])), face[1]);
  }
  assert.match(token(tokens, ':root', '--font-heading'), /^'Cairo'/u);
  assert.match(token(tokens, ':root', '--font-ui'), /^'Almarai'/u);
  assert.match(token(tokens, ':root', '--font-latin'), /^'Inter'/u);
  assert.match(token(tokens, ':root', '--font-mono'), /^'JetBrains Mono'/u);
});

// ت١٤٣(٣): «مسطّح، بلا خلفيات برتقالية» — a warning, in Settings and
// wherever the shared callout is, is an amber edge and amber words on the
// callout's own neutral ground, as the panel's paused strip is (ت١٠٣).
test('a warning callout is flat: an amber edge and words, never an amber ground', () => {
  const controls = read('src/controls.css');
  const warning = block(controls, ".callout[data-tone='warning']");
  assert.ok(warning, 'the warning callout is styled');
  assert.doesNotMatch(warning, /background/u);
  assert.match(warning, /border:\s*1px solid var\(--warning\);/u);
  assert.doesNotMatch(controls, /--warning-soft/u);
  assert.match(block(controls, ".callout[data-tone='warning'] .callout-title"), /color:\s*var\(--warning-ink\);/u);
  // And nowhere else in the windows: the report's test badge too.
  for (const file of CSS) {
    assert.doesNotMatch(read(`src/${file}`), /background:\s*var\(--warning-soft\)/u, file);
  }
});

// ت١٤٣(٧): `learning.svg` and eight others outlived their last use. An icon
// in the folder is one the UI draws, and one the build ships.
test('every icon in the folder is one the UI uses, and the build ships', () => {
  const icons = read('src/js/icons.js');
  const pages = [...CSS, ...HTML].map((file) => read(`src/${file}`)).join('\n');
  const build = read('scripts/build-frontend.mjs');
  const unused = readdirSync(path.join(project, 'src/assets/icons'))
    .map((file) => file.replace(/\.svg$/u, ''))
    .filter((name) => !icons.includes(`asset('${name}')`) && !pages.includes(`assets/icons/${name}.svg`));
  assert.deepEqual(unused, []);
  for (const file of readdirSync(path.join(project, 'src/assets/icons'))) {
    assert.ok(build.includes(`'assets/icons/${file}'`), `${file} is built`);
  }
});

test('every icon and brand asset the UI references exists', () => {
  const icons = read('src/js/icons.js');
  for (const [, name] of icons.matchAll(/asset\('([a-z-]+)'\)/gu)) {
    assert.ok(existsSync(path.join(project, `src/assets/icons/${name}.svg`)), `icon ${name}`);
  }
  for (const file of CSS) {
    for (const [, url] of read(`src/${file}`).matchAll(/url\('(assets\/[^']+)'\)/gu)) {
      assert.ok(existsSync(path.join(project, 'src', url)), `${file} → ${url}`);
    }
  }
  for (const file of HTML) {
    for (const [, src] of read(`src/${file}`).matchAll(/src="(assets\/[^"]+)"/gu)) {
      assert.ok(existsSync(path.join(project, 'src', src)), `${file} → ${src}`);
    }
  }
  assert.ok(!existsSync(path.join(project, 'src/assets/v4')), 'the previous identity assets are gone');
});

test('icons are drawn as masks and never injected as markup', () => {
  const icons = read('src/js/icons.js');
  assert.match(icons, /icon\.style\.setProperty\('--icon', `url\(\$\{source\}\)`\)/u);
  for (const file of readdirSync(path.join(project, 'src/js'), { recursive: true }).filter((f) => f.endsWith('.js'))) {
    assert.doesNotMatch(read(`src/js/${file}`), /innerHTML\s*=/u, `${file} must not assign innerHTML`);
  }
  for (const file of readdirSync(path.join(project, 'src/assets/icons'))) {
    const svg = read(`src/assets/icons/${file}`);
    assert.match(svg, /viewBox="0 0 16 16"/u, file);
    assert.match(svg, /stroke-width="1\.5"/u, file);
  }
});

test('panel window geometry agrees across config, native code and CSS', () => {
  const config = JSON.parse(read('src-tauri/tauri.conf.json'));
  const panel = config.app.windows.find((w) => w.label === 'panel');
  assert.equal(panel.width, 460);
  assert.equal(panel.height, 540);
  // Flat: an opaque surface with rounded corners, no native material or shadow.
  assert.equal(panel.transparent, true);
  assert.equal(panel.shadow, false);
  assert.equal(panel.windowEffects, undefined);

  const rust = read('src-tauri/src/panel.rs');
  assert.match(rust, /const PANEL_WIDTH: f64 = 460\.0;/u);
  assert.match(rust, /const PANEL_HEIGHT: f64 = 540\.0;/u);
  assert.match(read('src/tokens.css'), /--radius-panel:\s*16px;/u);
});

test('secondary windows use the native overlay title bar at their designed sizes', () => {
  const commands = read('src-tauri/src/commands.rs');
  assert.match(commands, /\.title_bar_style\(tauri::TitleBarStyle::Overlay\)/u);
  assert.match(commands, /\.hidden_title\(true\)/u);
  assert.doesNotMatch(commands, /decorations\(false\)/u);
  // About grew to 320×420 at Gate 1 for the report action (Figma 270:596).
  for (const size of ['(560.0, 440.0)', '(320.0, 420.0)', '(460.0, 520.0)', '(360.0, 280.0)']) {
    assert.ok(commands.includes(size), `window size ${size}`);
  }
});

test('panel chrome stays fixed while only results scroll', () => {
  const css = read('src/panel.css');
  assert.match(block(css, 'html,\nbody'), /overflow:\s*hidden;/u);
  assert.match(block(css, '.panel'), /height:\s*100vh;[\s\S]*overflow:\s*hidden;/u);
  assert.match(block(css, '.items-list'), /flex:\s*1;[\s\S]*overflow-y:\s*auto;/u);
});

test('row actions cost resting rows nothing, appear for mouse and focus, and a selected row keeps its time', () => {
  const css = read('src/panel.css');
  const actions = block(css, '.row-actions');
  assert.match(actions, /position:\s*absolute;/u);
  assert.match(actions, /opacity:\s*0;/u);
  assert.match(actions, /pointer-events:\s*none;/u);
  assert.match(
    css,
    /\.row:hover \.row-actions,\s*\.row:focus-within \.row-actions\s*\{[^}]*opacity:\s*1;[^}]*pointer-events:\s*auto;/u
  );
  // Phase 7 (report §7.1): «الصف المحدّد يحتفظ بوقته».
  assert.doesNotMatch(css, /\.row\.selected \.row-actions\s*\{[^}]*opacity:\s*1/u);
  assert.doesNotMatch(css, /\.row\.selected \.row-time\s*\{[^}]*opacity:\s*0/u);
});

test('quick-paste slots are always on the row, and held ⌘ marks them', () => {
  // Phase 7 (report §7.1): ⌘1–9 are shown, quiet, at the row's end.
  const css = read('src/panel.css');
  assert.doesNotMatch(block(css, '.row-index'), /display:\s*none;/u);
  assert.match(css, /\.panel\.show-slots \.row-index\s*\{[^}]*color:\s*var\(--accent-ink\);/u);
  const js = panelSource();
  assert.match(js, /const QUICK_SLOTS = 9;/u);
  assert.match(js, /\/\^Digit\[1-9\]\$\/\.test\(e\.code\)/u);
});

test('history rows never resolve application artwork', () => {
  const panel = panelSource();
  assert.match(panel, /createIcon\(presentation\.asset, 'content-type-glyph'\)/u);
  assert.doesNotMatch(panel, /sourceAppIcon|appIcon\(|get_app_icon/u);
  for (const file of readdirSync(path.join(project, 'src-tauri/src'))) {
    assert.doesNotMatch(read(`src-tauri/src/${file}`), /iconForFile/u, file);
  }
});

test('the menu-bar glyph is the hovering bird, a 20 × 16 pt template drawn natively', () => {
  // «الطائر الحائم» (phase 6): the shadda of «المدّ» over a plank, 20 × 16 pt.
  // tests/menubar-bird.test.mjs holds its geometry, motion and frames.
  const tray = read('src-tauri/src/tray.rs');
  assert.match(tray, /include_bytes!\("\.\.\/icons\/tray\.png"\)/u);
  assert.match(tray, /\.setTemplate\(true\)/u);
  assert.match(tray, /NSSize::new\(20\.0, 16\.0\)/u);
  for (const file of ['tray.png', 'tray-paused.png', 'tray-off.png', 'tray-fault.png']) {
    const png = readFileSync(path.join(project, `src-tauri/icons/${file}`));
    assert.equal(png.readUInt32BE(16), 40, `${file} is 40 px wide, @2x of 20 pt`);
    assert.equal(png.readUInt32BE(20), 32, `${file} is 32 px high, @2x of 16 pt`);
  }
});

test('the app icon keeps transparent corners and its two Icon Composer layers', () => {
  const png = readFileSync(path.join(project, 'src/assets/app-icon/raff-app-icon-1024.png'));
  assert.equal(png.readUInt32BE(16), 1024);
  assert.equal(png[25], 6, 'RGBA master');

  const icon = JSON.parse(read('src-tauri/icon-composer/AppIcon.icon/icon.json'));
  const layers = icon.groups.flatMap((group) => group.layers);
  assert.deepEqual(layers.map((l) => l['image-name']).sort(), ['shadda.png', 'word.png']);
  for (const layer of layers) {
    assert.ok(existsSync(path.join(project, 'src-tauri/icon-composer/AppIcon.icon/Assets', layer['image-name'])));
  }
});
