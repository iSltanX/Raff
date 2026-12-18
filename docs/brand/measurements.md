# رفّ — القياسات · Measurements

> مولَّد بـ`node docs/brand/tools/measure.mjs`، فلا يُحرَّر يدويًا. الوحدات وحدات كل ملف مصدري. · Generated; units are each source file's own.

## 1. الشعاران · The wordmarks

| | رفّ (Raff-AR.svg) | Raff (Raff-EN.svg) |
| --- | --- | --- |
| viewBox | 0 0 456 286 | 0 0 482 176 |
| ink box (w × h) | 454 × 283.62 | 479.37 × 173.46 |
| baseline (y) | 200.78 — foot of the faa's plank | 172 — foot of R |
| body / cap height | 143.43 (head of faa → baseline) | 170.96 |
| x-height | — | 113.35 (flat top of a's stem) |
| highest point above baseline | 199.78 (the dot) | 170.96 |
| below baseline | 83.84 (tail of «ر») | 2.46 (overshoot of a) |
| vertical stem | **36.27** (ر 36.23, ف 36.3) | **34.04** (R 34.97, a 33.6, f 33.8) |
| horizontal stroke | 35.8 | 31.97 (R) |
| shadda stroke | 18.57 (½ stem) | — |
| dot (nuqta) | 36.08 × 36.25 | — |
| ink area | 37697 | 41342 |
| ink ratio (ink ÷ box) | 0.293 | 0.497 |

Method: paths are flattened (48 segments a curve) and cut by scanlines every 0.1 unit with the even-odd rule. A stem is the most frequent run length across one axis (the winning bin and its neighbours, averaged); ink area is the integral of the runs.

### By path

| path | box (x0, y0 → x1, y1) | vertical stem | horizontal stroke | ink area |
| --- | --- | --- | --- | --- |
| ar:raa | 367, 57.35 → 455, 284.62 | 36.23 (65% of runs) | 35.69 (9%) | 899 |
| ar:faa | 1, 57.35 → 367.28, 200.78 | 36.3 (37% of runs) | 35.8 (52%) | 24256 |
| ar:dot | 278.5, 1 → 314.58, 37.25 | 36.08 (100% of runs) | 36.25 (100%) | 1308 |
| ar:shadda | 88.19, 93.55 → 178.16, 147.45 | 18.57 (57% of runs) | 17.48 (12%) | 3143 |
| en:R | 1, 1.04 → 139.65, 172 | 34.97 (40% of runs) | 31.97 (19%) | 15255 |
| en:a | 150.38, 55.9 → 275.71, 174.46 | 33.6 (9% of runs) | 113.34 (16%) | 10187 |
| en:f-1 | 294.2, 1 → 386.1, 172 | 33.8 (55% of runs) | 29.72 (40%) | 795 |
| en:f-2 | 388.47, 1 → 480.37, 172 | 33.8 (55% of runs) | 29.72 (40%) | 795 |

## 2. الموازنة · Balance

The English is set beside the Arabic by a uniform scale and a shift only, on the Arabic baseline.

|  | A — one pen (equal stems) | B — one mass (equal ink) ✓ |
| --- | --- | --- |
| scale (EN units → AR units) | 1.0655 | 0.9549 |
| EN stem ÷ AR stem | 1 | 0.896 |
| EN cap ÷ AR body | 1.27 | 1.138 |
| EN cap ÷ AR highest point | 0.912 | 0.817 |
| EN width ÷ AR width | 1.125 | 1.008 |
| EN ink ÷ AR ink | 1.245 | 1 |

- **A** makes the stems equal (×1.0655 = 36.27 ÷ 34.04). Because the English is denser (ink ratio 0.497 against 0.293), it then carries 24.5% more ink and is 12.5% wider: it outweighs the Arabic.
- **B** makes the ink equal (×0.9549 = √(37697 ÷ 41342)). The widths then agree to 0.8%, so one scale serves the horizontal and the vertical lockup. The cost: the English stem is 32.5 against 36.27, 10.4% lighter.
- **Approved: B** (Sultan, 18 December 2026). Alignment by baseline: the faa's plank stands on Raff's baseline; the cap height (163.25) falls between the Arabic body (143.43) and the dot (199.78).

## 3. التكوينات والمساحة والأحجام · Lockups, clear space, sizes

- Unit: the **nuqta** (the faa's dot), 36.08 × 36.25 → N = 36.17 (the stem is 36.27).
- Horizontal: Arabic on the right, English on the left, one baseline, gap 2N = 72.34.
- Vertical: Arabic above, English centred under it, N = 36.17 below the tail of «ر».
- Compact: the Arabic word on a plate of its width × φ (padding 3.88 N).
- Clear space: 2 N around a lockup or a word; 0.5 N around the shadda alone.

Minimums. Screen (1×): stem ≥ 2 px and shadda stroke ≥ 1 px (English: stem ≥ 2 px; shadda alone: stroke ≥ 1.5 px). Print: stem ≥ 0.5 mm and shadda stroke ≥ 0.25 mm.

| form | ratio (w : h) | screen @1× (w × h) | print (w × h) |
| --- | --- | --- | --- |
| ar | 1.601 | 26 × 16 px | 6.3 × 4 mm |
| en | 2.764 | 29 × 11 px | 7.1 × 2.6 mm |
| horizontal | 3.47 | 55 × 16 px | 13.6 × 4 mm |
| vertical | 0.943 | 26 × 27 px | 6.4 × 6.7 mm |
| shadda | 1.669 | 8 × 5 px | 1.3 × 0.8 mm |

Menu bar (glyph ≤ 16 pt, stroke ≥ 1.5 pt): the word at 16 pt has a shadda stroke of 1.05 pt and needs 23 pt, so it does not fit; the shadda alone at 16 pt wide is 9.59 pt tall with a 3.3 pt stroke.

## 4. الأصول · Assets (shape check)

Each path below is the source path byte for byte, under a uniform positive scale and a shift (no rotation, skew, flip or stretch).

| file | source paths | AR scale | EN scale |
| --- | --- | --- | --- |
| app-icon.svg | 4 | 1.1217 | — |
| ar-color.svg | 4 | 1 | — |
| ar-inverse.svg | 4 | 1 | — |
| ar-mono-dark.svg | 4 | 1 | — |
| ar-mono-light.svg | 4 | 1 | — |
| balance-A.svg | 8 | 1 | 1.0655 |
| balance-B.svg | 8 | 1 | 0.9549 |
| compact-dark.svg | 4 | 1 | — |
| compact-light.svg | 4 | 1 | — |
| en-color.svg | 4 | — | 1 |
| en-inverse.svg | 4 | — | 1 |
| en-mono-dark.svg | 4 | — | 1 |
| en-mono-light.svg | 4 | — | 1 |
| lockup-horizontal-color.svg | 8 | 1 | 0.9549 |
| lockup-horizontal-inverse.svg | 8 | 1 | 0.9549 |
| lockup-horizontal-mono-dark.svg | 8 | 1 | 0.9549 |
| lockup-horizontal-mono-light.svg | 8 | 1 | 0.9549 |
| lockup-vertical-color.svg | 8 | 1 | 0.9549 |
| lockup-vertical-inverse.svg | 8 | 1 | 0.9549 |
| lockup-vertical-mono-dark.svg | 8 | 1 | 0.9549 |
| lockup-vertical-mono-light.svg | 8 | 1 | 0.9549 |
| shadda-color.svg | 1 | 1 | — |
| shadda-inverse.svg | 1 | 1 | — |
| shadda-mono-dark.svg | 1 | 1 | — |
| shadda-mono-light.svg | 1 | 1 | — |

board.html: 54 inline SVGs, 217 source paths, all checked the same way.

## 5. التباين · Contrast (WCAG 2.2)

| appearance | use | fg | bg | kind | ratio | need |  |
| --- | --- | --- | --- | --- | --- | --- | --- |
| light | body text on the window | neutral.950 `#111919` | neutral.50 `#f8fafa` | text | 17.03:1 | ≥ 4.5 | ✓ |
| light | body text on a raised card | neutral.950 `#111919` | neutral.0 `#ffffff` | text | 17.84:1 | ≥ 4.5 | ✓ |
| light | body text on the canvas | neutral.950 `#111919` | neutral.100 `#eff3f3` | text | 15.96:1 | ≥ 4.5 | ✓ |
| light | secondary text on the window | neutral.700 `#4d5656` | neutral.50 `#f8fafa` | text | 7.21:1 | ≥ 4.5 | ✓ |
| light | tertiary text on the window | neutral.600 `#666f70` | neutral.50 `#f8fafa` | text | 4.92:1 | ≥ 4.5 | ✓ |
| light | tertiary text on the canvas | neutral.600 `#666f70` | neutral.100 `#eff3f3` | text | 4.61:1 | ≥ 4.5 | ✓ |
| light | link / accent text on the window | teal.700 `#04666b` | neutral.50 `#f8fafa` | text | 6.43:1 | ≥ 4.5 | ✓ |
| light | button label on teal | neutral.0 `#ffffff` | teal.600 `#158186` | text | 4.65:1 | ≥ 4.5 | ✓ |
| light | text on the soft accent | neutral.950 `#111919` | teal.100 `#d8f3f4` | text | 15.33:1 | ≥ 4.5 | ✓ |
| light | word of the mark on the window | neutral.950 `#111919` | neutral.50 `#f8fafa` | non-text | 17.03:1 | ≥ 3 | ✓ |
| light | shadda on the window | teal.600 `#158186` | neutral.50 `#f8fafa` | non-text | 4.44:1 | ≥ 3 | ✓ |
| light | shadda on a raised card | teal.600 `#158186` | neutral.0 `#ffffff` | non-text | 4.65:1 | ≥ 3 | ✓ |
| light | word on the icon plate | neutral.950 `#111919` | teal.50 `#edfafa` | non-text | 16.70:1 | ≥ 3 | ✓ |
| light | shadda on the icon plate | teal.600 `#158186` | teal.50 `#edfafa` | non-text | 4.35:1 | ≥ 3 | ✓ |
| light | installer caption on its ground | neutral.700 `#4d5656` | neutral.200 `#ced5d5` | text | 5.07:1 | ≥ 4.5 | ✓ |
| light | installer word on its ground | neutral.300 `#acb4b5` | neutral.200 `#ced5d5` | decorative | 1.42:1 | ≤ 1.6 | ✓ |
| light | shadda watermark on the window | neutral.100 `#eff3f3` | neutral.50 `#f8fafa` | decorative | 1.07:1 | ≤ 1.25 | ✓ |
| light | menu-bar template on a light bar | neutral.950 `#111919` | neutral.100 `#eff3f3` | non-text | 15.96:1 | ≥ 3 | ✓ |
| dark | body text on the window | neutral.50 `#f8fafa` | neutral.925 `#182021` | text | 15.82:1 | ≥ 4.5 | ✓ |
| dark | body text on a raised card | neutral.50 `#f8fafa` | neutral.900 `#1f2828` | text | 14.40:1 | ≥ 4.5 | ✓ |
| dark | body text on the canvas | neutral.50 `#f8fafa` | neutral.950 `#111919` | text | 17.03:1 | ≥ 4.5 | ✓ |
| dark | secondary text on the window | neutral.200 `#ced5d5` | neutral.925 `#182021` | text | 11.13:1 | ≥ 4.5 | ✓ |
| dark | tertiary text on the window | neutral.300 `#acb4b5` | neutral.925 `#182021` | text | 7.85:1 | ≥ 4.5 | ✓ |
| dark | tertiary text on a raised card | neutral.300 `#acb4b5` | neutral.900 `#1f2828` | text | 7.15:1 | ≥ 4.5 | ✓ |
| dark | link / accent text on the window | teal.400 `#62bfc4` | neutral.925 `#182021` | text | 7.71:1 | ≥ 4.5 | ✓ |
| dark | button label on teal | neutral.950 `#111919` | teal.400 `#62bfc4` | text | 8.30:1 | ≥ 4.5 | ✓ |
| dark | text on the soft accent | neutral.50 `#f8fafa` | teal.900 `#00383b` | text | 12.31:1 | ≥ 4.5 | ✓ |
| dark | word of the mark on the window | neutral.50 `#f8fafa` | neutral.925 `#182021` | non-text | 15.82:1 | ≥ 3 | ✓ |
| dark | shadda on the window | teal.400 `#62bfc4` | neutral.925 `#182021` | non-text | 7.71:1 | ≥ 3 | ✓ |
| dark | shadda on a raised card | teal.400 `#62bfc4` | neutral.900 `#1f2828` | non-text | 7.02:1 | ≥ 3 | ✓ |
| dark | shadda watermark on the window | neutral.900 `#1f2828` | neutral.925 `#182021` | decorative | 1.10:1 | ≤ 1.25 | ✓ |
| dark | menu-bar template on a dark bar | neutral.50 `#f8fafa` | neutral.900 `#1f2828` | non-text | 14.40:1 | ≥ 3 | ✓ |
| fixed | social card: title on ink | neutral.50 `#f8fafa` | neutral.950 `#111919` | text | 17.03:1 | ≥ 4.5 | ✓ |
| fixed | social card: tagline on ink | neutral.300 `#acb4b5` | neutral.950 `#111919` | text | 8.45:1 | ≥ 4.5 | ✓ |
| fixed | social card: shadda on ink | teal.400 `#62bfc4` | neutral.950 `#111919` | non-text | 8.30:1 | ≥ 3 | ✓ |
| fixed | social card: watermark on ink | neutral.900 `#1f2828` | neutral.950 `#111919` | decorative | 1.18:1 | ≤ 1.25 | ✓ |
| fixed | mono-light mark on deep teal | neutral.50 `#f8fafa` | teal.700 `#04666b` | non-text | 6.43:1 | ≥ 3 | ✓ |

## النتيجة · Result

✓ All checks pass: 81 SVGs, 28 colour steps, 37 pairs.
