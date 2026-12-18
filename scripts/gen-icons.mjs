// Builds every رفّ brand asset and bundled icon. The word mark is the approved
// one in docs/brand/assets/ (scripts/brand-geometry.mjs reads it):
//
//   src/assets/brand/mark*.svg            the word, and its two halves as masks
//       (the word without its shadda, and the shadda); mark-micro-* carries
//       the same drawing to the panel's footer;
//   src/assets/brand/menubar*.svg         the menu-bar glyph «الطائر الحائم»,
//       four 20 × 16 pt template states at rest — capturing (hovering),
//       paused (landed), off (landed, faded, slashed), fault (tilted, «!») —
//       from scripts/bird-geometry.mjs, and src-tauri/icons/tray*.png from
//       them; src-tauri/icons/bird-ref/, the poses and the motion
//       (scripts/bird-motion.mjs) the native renderer is tested against;
//   src/assets/app-icon/raff-app-icon.svg the flat 1024 master, a copy of
//       docs/brand/assets/app-icon.svg: a teal/50 plate, the word in ink and
//       its shadda in teal. No shadow of its own;
//   src/assets/brand/icon-layer-*.svg     Icon Composer masks (word, shadda) for
//       the macOS 26+ asset catalog (src-tauri/icon-composer/AppIcon.icon),
//       which colours them the light way in Light and Dark alike, and in one
//       colour for Tinted (ت٦٨);
//   docs/assets/readme/raff-icon.png      the README's icon, 256 px of the master.
//
// Every PNG is rendered from the vectors at its own size.
//
//   npm run icons
import { Resvg } from '@resvg/resvg-js';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as brand from './brand-geometry.mjs';
import * as bird from './bird-geometry.mjs';
import { timelinesJson } from './bird-motion.mjs';

const MASTER_SVG = 'src/assets/app-icon/raff-app-icon.svg';
const MASTER = 'src/assets/app-icon/raff-app-icon-1024.png';

const write = (path, text) => {
  writeFileSync(path, text);
  console.log(path);
};

const png = (svg, width) => new Resvg(svg, { fitTo: { mode: 'width', value: width } }).render().asPng();

const render = (svgPath, width, outPath) => {
  writeFileSync(outPath, png(readFileSync(svgPath, 'utf8'), width));
  console.log(`${outPath} (${width}px)`);
};

mkdirSync('src-tauri/icons', { recursive: true });

write('src/assets/brand/mark.svg', brand.markSvg());
write('src/assets/brand/mark-base.svg', brand.markBaseSvg());
write('src/assets/brand/mark-card.svg', brand.markCardSvg());
write('src/assets/brand/mark-micro-base.svg', brand.markBaseSvg());
write('src/assets/brand/mark-micro-card.svg', brand.markCardSvg());
for (const { pose, svg } of Object.values(bird.STATES)) {
  write(`src/assets/brand/${svg}`, `${bird.birdSvg(pose)}\n`);
}
write(MASTER_SVG, brand.appIconSvg());
write('src/assets/brand/icon-layer-word.svg', brand.iconLayerSvg('word'));
write('src/assets/brand/icon-layer-shadda.svg', brand.iconLayerSvg('shadda'));

render(MASTER_SVG, 1024, MASTER);
render(MASTER_SVG, 128, 'src-tauri/icons/128x128.png');
render(MASTER_SVG, 256, 'src-tauri/icons/128x128@2x.png');
render(MASTER_SVG, 256, 'src/assets/app-icon.png');
// The README shows the icon that ships (light, ت٦٨), drawn from this master.
render(MASTER_SVG, 256, 'docs/assets/readme/raff-icon.png');
render(MASTER_SVG, 32, 'src-tauri/icons/32x32.png');

// The .icns carries every size macOS asks for, all from the master.
const iconset = join(mkdtempSync(join(tmpdir(), 'raff-icons-')), 'Raff.iconset');
mkdirSync(iconset);
try {
  const master = readFileSync(MASTER_SVG, 'utf8');
  const sizes = [
    ['icon_16x16.png', 16],
    ['icon_16x16@2x.png', 32],
    ['icon_32x32.png', 32],
    ['icon_32x32@2x.png', 64],
    ['icon_128x128.png', 128],
    ['icon_128x128@2x.png', 256],
    ['icon_256x256.png', 256],
    ['icon_256x256@2x.png', 512],
    ['icon_512x512.png', 512],
    ['icon_512x512@2x.png', 1024],
  ];
  for (const [name, width] of sizes) writeFileSync(join(iconset, name), png(master, width));
  execFileSync('iconutil', ['-c', 'icns', iconset, '-o', 'src-tauri/icons/icon.icns']);
  console.log('src-tauri/icons/icon.icns');
} finally {
  rmSync(join(iconset, '..'), { recursive: true, force: true });
}

// AppKit derives every menu-bar appearance from these alpha masks: 40 × 32,
// @2x of the 20 × 16 pt glyph. tray.rs draws the frames between them at run
// time; these are its resting states and its fallback.
const birdPng = (svg) => new Resvg(svg).render().asPng();
for (const { svg, png: out } of Object.values(bird.STATES)) {
  writeFileSync(`src-tauri/icons/${out}`, birdPng(readFileSync(`src/assets/brand/${svg}`, 'utf8')));
  console.log(`src-tauri/icons/${out} (40px)`);
}
// The references src-tauri/src/bird.rs is tested against: each pose rendered
// by resvg, the poses' values, and every frame of the motion at 60 fps.
mkdirSync('src-tauri/icons/bird-ref', { recursive: true });
for (const [name, pose] of Object.entries(bird.REF_POSES)) {
  writeFileSync(`src-tauri/icons/bird-ref/${name}.png`, birdPng(bird.birdSvg(pose)));
}
write('src-tauri/icons/bird-ref/poses.json', bird.posesJson());
write('src-tauri/icons/bird-ref/timelines.json', timelinesJson());

render('src/assets/brand/icon-layer-word.svg', 1024, 'src-tauri/icon-composer/AppIcon.icon/Assets/word.png');
render('src/assets/brand/icon-layer-shadda.svg', 1024, 'src-tauri/icon-composer/AppIcon.icon/Assets/shadda.png');
