# هوية رفّ · Raff identity

> **الحالة: معتمد من سلطان، 18 ديسمبر 2026.** اللوحة: [`board.html`](board.html) (تُفتح من الملف مباشرة، فاتحة وداكنة). الأرقام كلها من [`measurements.md`](measurements.md) والألوان من [`tokens.json`](tokens.json).
>
> **Status: approved by Sultan, 18 December 2026.** Board: `board.html` (opens from the file, light and dark). Every number comes from `measurements.md`, every colour from `tokens.json`.

```bash
node docs/brand/tools/build.mjs     # assets/, tokens.json, board.html
node docs/brand/tools/measure.mjs   # measurements.md + every check; exits 1 on a failure
```

---

## القرارات المعتمدة · Approved decisions (18/12/2026)

1. الموازنة (ب): الإنجليزي ×0.9549. · Balance B: the English at ×0.9549.
2. أيقونة شريط القوائم: «المستندة» (ج٣، §5)، بدل «الطائر الحائم». حلّت محل قرار «الشدة وحدها» بعد جولتين من الاتجاهات. · Menu-bar icon: «al-Mustanida» (ج٣, §5), replacing the «hovering bird»; it supersedes «the shadda alone» after two rounds of directions.
3. الإنجليزي بالحبر وحده في النسخة الملونة، بلا لمسة فيروزية. · The English in ink only in the colour version, with no teal touch.
4. الدرجات الست الجديدة تُضاف إلى `src/tokens.css` في المرحلة 3.3، لا الآن. · The six new colour steps join `src/tokens.css` in phase 3.3, not now.
5. قاعدة الأيقونة والشعار (§8). · The icon-and-word rule (§8).

---

## بالعربية

### ١. الأصلان والقاعدة الأولى
- الأصلان في `source/`: ‏`Raff-AR.svg` (‏raa وfaa وdot وshadda) و`Raff-EN.svg` (‏R وa وf-1 وf-2).
- **لا يُعاد رسم حرف.** كل شعار في `assets/` مسارات الأصل نفسها حرفًا بحرف، داخل تحويل تحجيم متساوٍ وإزاحة فقط. و`measure.mjs` يثبت ذلك لكل ملف ولكل SVG في اللوحة.

### ٢. الموازنة (المعتمدة: ب)
- الإنجليزي يُحجَّم ×**0.9549** فيتساوى حبر الكلمتين (1.000)، ويتساوى عرضاهما تقريبًا (1.008).
- الثمن: جذع الإنجليزي 32.50 مقابل 36.27 للعربي، أي أخف 10.4%.
- البديل (أ) ×1.0655 يسوّي الجذعين، لكن الإنجليزي يصير أعرض 12.5% وأثقل حبرًا 24.5%.
- المحاذاة على القاعدة: قدم لوح الفاء على قاعدة Raff.

### ٣. التكوينات
- **أفقي**: العربي يمينًا، والإنجليزي يسارًا، والفراغ بينهما نقطتان. النسبة 3.47 : 1.
- **عمودي**: العربي فوق، والإنجليزي في الوسط تحته، على بعد نقطة واحدة من ذيل الراء. النسبة 0.943 : 1.
- **منفرد**: العربي (1.601 : 1) والإنجليزي (2.764 : 1).
- **مختصرة**: الكلمة العربية على لوح ضلعه عرضها × φ.

### ٤. النسخ
| النسخة | الكلمة | الشدة | الأرض |
| --- | --- | --- | --- |
| ملونة (الأصل) | محايد 950 | فيروزي 600 | فاتحة |
| أحادية داكنة | محايد 950 | محايد 950 | فاتحة، وطباعة بلون واحد |
| أحادية فاتحة | محايد 50 | محايد 50 | ملونة أو صورة |
| معكوسة | محايد 50 | فيروزي 400 | داكنة |

الإنجليزي بالحبر وحده في كل النسخ: الشدة للعربي وحده.

### ٥. الشدة عنصرًا مستقلًا
- **أيقونة صغيرة**: أدنى عرض 8 px (خط 1.5 px)، و1.3 mm طباعة.
- **مؤشر**: بين 8 و16 px، بالفيروزي وحده. مؤشر واحد في المشهد، ولا يحل محل نص.
- **علامة مائية**: لا تقل عن خُمس الضلع الأقصر، وتباينها مع أرضها ≤ 1.25:1.
- مساحتها الآمنة نصف نقطة. لا تُدار ولا تُمط ولا تُحدَّد بخط، ولا توضع على حرف لاتيني.

### ٦. المساحة الآمنة والأحجام الدنيا
- **الوحدة نقطة الفاء**: N = 36.17، وتساوي سماكة الجذع (36.27).
- المساحة الآمنة نقطتان من كل جهة حول التكوينات والكلمتين.
- **الشاشة**: الجذع ≥ 2 px، وخط الشدة ≥ 1 px.
- **الطباعة**: الجذع ≥ 0.5 mm، وخط الشدة ≥ 0.25 mm.

| الشكل | الشاشة | الطباعة |
| --- | --- | --- |
| العربي | 26 × 16 px | 6.3 × 4 mm |
| الإنجليزي | 29 × 11 px | 7.1 × 2.6 mm |
| أفقي | 55 × 16 px | 13.6 × 4 mm |
| عمودي | 26 × 27 px | 6.4 × 6.7 mm |
| الشدة وحدها | 8 × 5 px | 1.3 × 0.8 mm |

**شريط القوائم**: الكلمة لا تصلح له. فخط شدتها عند ارتفاع 16 pt يصير 1.05 pt، ويلزمها 23 pt لتبلغ 1.5 pt. فرمز الشريط «المستندة» (ج٣، سلطان، 18/12/2026):
- قالب بلون واحد على إطار 18 × 18 pt، يلوّنه macOS في الفاتح والداكن.
- لوح الفاء بسماكة 2.5 pt وطرفه الأيمن صاعد مسندًا (ذيل الراء رفًّا)، ونقطة مربعة 3 pt عليه بفجوة نقطة، وبطاقة 3 pt تميل 15° فتستند إلى المسند.
- الحالات: يلتقط (الرمز كاملًا)، موقوف (شارة ‖ في الركن)، متوقف (خط مائل بفجوة)، عطل (شارة «!»).
- الحركة: نسخ إلى رفّ تُقيم البطاقة، ولصق منه يرفع النقطة، في نصف ثانية، ولا حركة مع «تقليل الحركة».
- مصدره `scripts/brand-geometry.mjs` (`menubarSvg`)، ويولّده `npm run icons`.

### ٧. الألوان («المدّ»)
- الفيروزي على صبغة 200 وصفاء 0.089، وتنخفض صفاءته عند الطرفين ليبقى داخل sRGB.
- المحايدات على الصبغة نفسها، بصفاء ≤ 0.013.
- الشدة فيروزي 600 = `oklch(0.55 0.089 200)` ‏`#158186` في الفاتح، وفيروزي 400 = `oklch(0.75 0.089 200)` ‏`#62bfc4` في الداكن.
- كل درجة قائمة تطابق `src/tokens.css` حرفيًا. والدرجات الجديدة: فيروزي 200 و500 و800 و950، ومحايد 400 و800.
- كل زوج نص وأرض مقترح يبلغ حده في WCAG. أدنى زوج غير زخرفي هو الشدة على لوح الأيقونة: 4.35:1، والمطلوب ≥ 3.

### ٨. الأيقونة والشعار معًا (سلطان، 18/12/2026)
حيث تظهر أيقونة التطبيق مع اسمه (حول، والإعدادات ← حول، والمثبّت، وكل واجهة لاحقة):
- الأيقونة في الأعلى باللغتين.
- **العربية**: الأيقونة وحدها، فالشعار العربي فيها. لا يتكرر تحتها.
- **الإنجليزية**: «Raff» تحت الأيقونة (أو رأسًا للنص بجوارها في التخطيط الأفقي)، بارتفاع 14 px، أي أصغر بنحو 40% من 24 px السابقة.
- لا يُمط شعار ولا يُضغط: النسب الأصلية دائمًا.
- حيث يظهر الشعار منفردًا بلا أيقونة (شاشة البداية في الترحيب) يبقى كاملًا بلغة الواجهة.
- يبقى الاسم مقروءًا لقارئ الشاشة عنوانًا في اللغتين.
- التكوين واحد في الفاتح والداكن: الأيقونة فاتحة دائمًا (ت٦٨)، والكلمة بلون `--brand-ink`.
- في الشيفرة: `.wordmark.with-icon` في `src/tokens.css`، بالرسم الإنجليزي وحده، ويختفي في العربية.

### ٩. النماذج
في اللوحة: أيقونة التطبيق (فاتحة في كل مظهر، ت٦٨)، وشريط القوائم، ونافذتا «حول» و«الترحيب» باللغتين، وخلفية DMG، ورأس README باللغتين، وصورة المشاركة. والتطبيق الفعلي في المرحلتين 3.3 و6.2.

---

## In English

### 1. Sources and the first rule
- The sources are in `source/`: `Raff-AR.svg` (raa, faa, dot, shadda) and `Raff-EN.svg` (R, a, f-1, f-2).
- **No letter is redrawn.** Every logo in `assets/` uses the source paths byte for byte, under a uniform scale and a shift only. `measure.mjs` proves this for every file and every SVG on the board.

### 2. Balance (approved: B)
- The English is scaled ×**0.9549**, so the two words carry equal ink (1.000) and nearly equal width (1.008).
- The cost: the English stem is 32.50 against the Arabic 36.27, 10.4% lighter.
- Alternative A (×1.0655) equalises the stems, but the English becomes 12.5% wider and carries 24.5% more ink.
- Baseline alignment: the faa's plank stands on Raff's baseline.

### 3. Lockups
- **Horizontal**: Arabic on the right, English on the left, a gap of two nuqat. Ratio 3.47 : 1.
- **Vertical**: Arabic above, English centred under it, one nuqta below the tail of «ر». Ratio 0.943 : 1.
- **Alone**: Arabic (1.601 : 1) and English (2.764 : 1).
- **Compact**: the Arabic word on a plate whose side is its width × φ.

### 4. Versions
| Version | Word | Shadda | Ground |
| --- | --- | --- | --- |
| Colour (default) | neutral 950 | teal 600 | light |
| Mono dark | neutral 950 | neutral 950 | light; one-colour print |
| Mono light | neutral 50 | neutral 50 | colour or photo |
| Inverse | neutral 50 | teal 400 | dark |

The English is ink only in every version: the shadda belongs to the Arabic alone.

### 5. The shadda on its own
- **Small icon**: at least 8 px wide (1.5 px stroke), 1.3 mm in print.
- **Indicator**: 8–16 px, teal only. One per view, and it never replaces a label.
- **Watermark**: at least a fifth of the shorter side, with contrast against its ground ≤ 1.25:1.
- Clear space: half a nuqta. Never rotated, stretched or outlined, and never set on a Latin letter.

### 6. Clear space and minimum sizes
- **The unit is the faa's nuqta**: N = 36.17, which equals the stem (36.27).
- Clear space: two nuqat on every side of a lockup or a word.
- **Screen**: stem ≥ 2 px, shadda stroke ≥ 1 px.
- **Print**: stem ≥ 0.5 mm, shadda stroke ≥ 0.25 mm.

| Form | Screen | Print |
| --- | --- | --- |
| Arabic | 26 × 16 px | 6.3 × 4 mm |
| English | 29 × 11 px | 7.1 × 2.6 mm |
| Horizontal | 55 × 16 px | 13.6 × 4 mm |
| Vertical | 26 × 27 px | 6.4 × 6.7 mm |
| Shadda alone | 8 × 5 px | 1.3 × 0.8 mm |

**Menu bar**: the word does not fit. At 16 pt tall its shadda stroke is 1.05 pt, and it would need 23 pt to reach 1.5 pt. So the menu-bar glyph is «al-Mustanida» (ج٣, Sultan, 18/12/2026):
- A one-colour template on an 18 × 18 pt frame, which macOS colours for light and dark.
- The faa's plank, 2.5 pt thick, its right end rising into a bookend (the raa's tail as a shelf); a 3 pt square nuqta on it, a point clear; and a 3 pt card leaning 15° on the bookend.
- States: capturing (whole), paused (a ‖ badge in the corner), off (slashed, with a gap), fault (a «!» badge).
- Motion: a copy to a rack stands the card up, a paste from it lifts the nuqta, in half a second; none under Reduce Motion.
- Its source is `scripts/brand-geometry.mjs` (`menubarSvg`); `npm run icons` writes it.

### 7. Colour («Al-Madd»)
- Teal sits at hue 200, chroma 0.089, with the chroma lowered at the ends to stay inside sRGB.
- Neutrals sit on the same hue at chroma ≤ 0.013.
- The shadda is teal 600 (`#158186`) in light and teal 400 (`#62bfc4`) in dark.
- Every existing step matches `src/tokens.css` exactly. The new steps are teal 200, 500, 800 and 950, and neutral 400 and 800.
- Every proposed text/ground pair meets its WCAG minimum. The lowest non-decorative pair is the shadda on the icon plate, at 4.35:1 against the required 3.

### 8. The icon with the word (Sultan, 18/12/2026)
Wherever the app icon appears with the app's name (About, Settings › About, the installer, and every later screen):
- The icon on top, in both languages.
- **Arabic**: the icon alone; the Arabic word is on it, and is not repeated under it.
- **English**: «Raff» under the icon (or heading the text beside it in a horizontal layout), 14 px tall, about 40% under the earlier 24 px.
- No logo is stretched or squeezed: original proportions always.
- Where the word stands alone, with no icon (the welcome's splash), it stays whole, in the interface language.
- The name is still read as a heading by a screen reader, in both languages.
- One composition in light and dark: the icon is light always (ت٦٨), the word in `--brand-ink`.
- In code: `.wordmark.with-icon` in `src/tokens.css`, the English drawing only, hidden in Arabic.

### 9. Applications
On the board: the app icon (light in every appearance, ت٦٨), the menu bar, the About and Welcome windows in both languages, the DMG background, the README header in both languages, and the social preview. Applying them is phases 3.3 and 6.2.
