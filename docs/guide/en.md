[العربية](ar.md) · [Home](../../README.en.md) · [Privacy](../../PRIVACY.en.md)

# Raff User Guide

Every feature here comes with an example. Keys are those of the panel, and command names are as Raff shows them. The **actions menu** is what <kbd>⌘</kbd><kbd>K</kbd> (or **Actions…** in the preview) opens; it changes with the item's kind and how many are selected.

## Getting started

### First run

Raff saves nothing before you choose **Start saving** in the welcome. **Try with samples** shows Raff with made-up items without reading your clipboard, and **Later** leaves saving off.

*Example:* install Raff, choose **Start saving**, then copy any text: it appears in the panel.

### Language

The interface is in Arabic or English. Switch it in **Settings → General → Language / اللغة**; the windows and menu change at once. Interface numbers are 123 in both languages, and what you copy stays as it was.

## The panel

### Opening and moving around

<kbd>⇧</kbd><kbd>⌘</kbd><kbd>V</kbd> from any app, or click Raff's menu bar icon. <kbd>↑</kbd> <kbd>↓</kbd> to move, <kbd>⏎</kbd> to paste, <kbd>Esc</kbd> to step back.

*Example:* copy a link, then a paragraph. Open the panel, select the older link and press <kbd>⏎</kbd>.

| Action | Key |
| --- | --- |
| Paste / paste as plain text | <kbd>⏎</kbd> / <kbd>⌥</kbd><kbd>⏎</kbd> |
| Paste one of the first nine | <kbd>⌘</kbd><kbd>1</kbd>…<kbd>9</kbd> |
| Copy without pasting | <kbd>⌘</kbd><kbd>C</kbd> |
| Pin / name a pinned item | <kbd>⌥</kbd><kbd>P</kbd> / <kbd>⌥</kbd><kbd>L</kbd> |
| Delete, then undo | <kbd>⌘</kbd><kbd>⌫</kbd> then <kbd>⌘</kbd><kbd>Z</kbd> |
| Preview | Space (with an empty search) or <kbd>⌘</kbd><kbd>Y</kbd> |
| Actions menu / transforms | <kbd>⌘</kbd><kbd>K</kbd> / <kbd>⌃</kbd><kbd>⏎</kbd> |
| Settings / search | <kbd>⌘</kbd><kbd>,</kbd> / <kbd>⌘</kbd><kbd>F</kbd> |

### Search

Just type. Arabic search ignores diacritics and tatweel and folds alef and ya forms. It also accepts **من:** followed by an app name, and the day words **اليوم**, **أمس** and **أقدم** (today, yesterday, older).

*Example:* `من:Safari اليوم` shows what you copied from Safari today.

<a id="f13"></a>
<a id="f14"></a>

### Preview: match location and pasting a part

The preview opens at what you searched for, and <kbd>⌘</kbd><kbd>G</kbd> / <kbd>⇧</kbd><kbd>⌘</kbd><kbd>G</kbd> move between matches. Select part of the full text (mouse, or <kbd>⇧</kbd> and arrows; <kbd>Tab</kbd> enters the text) and paste or copy just that.

*Example:* in long meeting notes search for "budget", then **Copy Sentence** or **Paste Paragraph**.

<a id="f24"></a>

### Actions menu

One list of what applies to your selection: paste, copy and pin, the tools for that kind, transforms, and racks.

*Example:* a link offers **Link tools**; a picture offers **Extract text**.

## Pasting several things at once

<a id="f01"></a>

### Paste together

Select several items (<kbd>⌘</kbd>-click, or <kbd>⇧</kbd><kbd>↑</kbd><kbd>↓</kbd>), then <kbd>⇧</kbd><kbd>⏎</kbd>. Review the order, pick a shape (numbered list, bulleted list, lines, paragraphs, or your own separator) and paste.

*Example:* copy three names, select them and choose **Numbered list**.

<a id="f25"></a>

### Parts from several copies (the collection)

Select part of an item in its preview, then **Add Selection to Collection** (<kbd>⌥</kbd><kbd>A</kbd>), and repeat with other items. The collection bar shows each piece with its source; reorder or remove them, then press <kbd>⌥</kbd><kbd>V</kbd> to paste them in one go. Text only, and the pieces live in memory, never on disk.

*Example:* part of an email, part of a web page and a link: one paste, in your order.

<a id="f06"></a>

### Collect while you copy

Choose **Start Collecting** in the actions menu, then copy from any app: the count shows beside Raff's menu bar icon. **Finish Collecting and Review…** puts the copies in the collection; **Cancel Collecting** drops it and leaves history as it is. It skips whatever capture blocks and pictures, and holds up to 100 copies.

*Example:* filling a form from five sources: start collecting, copy the five, finish and paste.

## Racks and queues

Clipboards beside your clipboard, that you copy to and paste from in any app. <kbd>⌃</kbd><kbd>⌥</kbd><kbd>⇧</kbd><kbd>1</kbd> copies the selection to rack 1 and <kbd>⌃</kbd><kbd>⌥</kbd><kbd>1</kbd> pastes from it. They need Accessibility permission.

| Kind | What it does |
| --- | --- |
| Normal | Holds the last thing you copied to it. |
| Queue | Takes up to twenty values; pastes the first, then drops it. |
| Temporary | Empties after a set time and when the screen locks; never written to disk. |
| Temporary queue | A queue that is never written to disk and empties like a temporary rack. |
| Locked | Encrypted with a key in the Secure Enclave; only «••••» is shown. |

The **chord** is <kbd>⌃</kbd><kbd>⌥</kbd><kbd>C</kbd> or <kbd>⌃</kbd><kbd>⌥</kbd><kbd>V</kbd> followed by the rack number; holding <kbd>⌃</kbd><kbd>⌥</kbd><kbd>V</kbd> shows the **switcher**.

<a id="f05"></a>

### Naming racks

In **Settings → Racks** give each rack a name and an optional symbol; they show in the panel, the switcher and the menu bar menu.

*Example:* "Signature" for rack 1, "Replies" for rack 2.

<a id="f02"></a>

### Split into a queue

On a text choose **Split into Queue…** and split by lines, «،», «,», table cells or your own separator, then check the preview.

*Example:* copy a spreadsheet column, split it, then paste the cells one after another.

<a id="f03"></a>

### Managing a queue

Click the count on the queue's chip to see its values: drag or <kbd>⌥</kbd><kbd>↑</kbd><kbd>↓</kbd> to move them, <kbd>⌫</kbd> to delete, **Reverse**, **First to end**, and **Restore last item** for one that went out by mistake.

*Example:* you pasted a value into the wrong field: **Restore last item**, then paste it where it belongs.

<a id="f04"></a>

### Repeating queue

Turn on **Repeat queue** and no value leaves it: after the last comes the first again, and **Back to start** rewinds it.

*Example:* three replies you take in turn.

<a id="f23"></a>

### Temporary queue

Choose the **Temporary queue** kind for values you don't want to keep, such as codes you enter one after another.

*Example:* copy visit details, paste them, and they are erased after the set time or when the screen locks.

## Content tools

<a id="f09"></a>

### Text in a picture

On a picture, **Extract text** shows the text beside it to paste or copy. macOS reads it on your Mac; Arabic only on versions that support it.

*Example:* a screenshot of an error → extract the text → paste it into a report.

<a id="f10"></a>

### Extracting values

**Extract values…** lists links, emails, phone numbers, numbers, dates and colors; pick some and paste, copy, or send them to a queue.

*Example:* from an appointment message, take only the number and the date.

<a id="f16"></a>

### Colors

On a color you get a swatch and its other formats.

*Example:* copy `#0f766e` and take its `rgb()` form.

<a id="f17"></a>

### Cleaning links

**Link tools** shows the original, a copy without tracking parameters, the domain and a Markdown form. The link is analysed on your Mac without visiting it, and a signed link keeps its original as the suggestion.

*Example:* `https://example.com/a?utm_source=x&id=7` becomes `https://example.com/a?id=7`.

<a id="f18"></a>

### JSON and paths

**Format JSON** or compact it to one line; **Path parts** gives the file name, folder and extension, from the text alone.

*Example:* from `/Users/me/Docs/report.pdf` take `report.pdf`.

## Transforms

Seven transforms under <kbd>⌃</kbd><kbd>⏎</kbd>: without diacritics, without tatweel, Latin digits, Indic digits, without direction marks, an order that doesn't flip, and fixing text typed on the wrong keyboard layout. They paste plain text and leave the item unchanged.

<a id="f07"></a>

### Your own transforms

**Settings → Transforms**: a name and ordered steps you can turn off, move or remove, with the examples **For publishing**, **For messages** and **From books**, and a box to try them on. Then use **Transform with…** in the actions menu, or <kbd>⌃</kbd><kbd>⌥</kbd><kbd>1</kbd>…<kbd>9</kbd> in the panel. If a rack owns the same shortcut (⌃⌥1–3 by default), the rack wins: pick another number.

*Example:* **For publishing** removes diacritics and tatweel and cleans spaces.

<a id="f08"></a>

### Cleaning text from a book

**Clean text from a book** suggests joining broken lines and removing page numbers, and you accept each suggestion. It keeps verse and lists, and changes no letter or hamza.

*Example:* a paragraph from a PDF with broken lines and a page number in the middle.

<a id="f11"></a>

### Compare with the original

Before pasting: removed text is struck through and added text highlighted; step through the changes, then **Paste result** or cancel. In **Transform with…**, press <kbd>⌥</kbd><kbd>⏎</kbd>.

*Example:* check that **For publishing** removed only the diacritics.

## Templates and most used

<a id="f12"></a>

### Templates

Pin a text, choose **Make it a template…**, write a field in braces such as `{name}`, and set its source: typed, the Gregorian or Hijri (Umm al-Qura) date, the time, the clipboard, or a rack. **Fill in template…** shows the message as it will be pasted.

*Example:* `Hello {name}, see you on {date}.`

<a id="f15"></a>

### Most used

An optional section, **off by default**: turn it on in **Settings → Capture → Learning**. It suggests what you paste often so you can pin or dismiss it, and never reorders history.

*Example:* you paste your address often, and it is suggested for pinning.

## Privacy while you work

<a id="f19"></a>

### Presentation mode

Choose **Presentation Mode** in the menu bar menu before sharing your screen: content is hidden in the panel, preview, switcher, notices and what VoiceOver says. <kbd>⌥</kbd><kbd>R</kbd> reveals one item until you leave it. In Settings, rack cards show only the kind of content, and the review of an import file is not shown.

*Example:* turn it on before a meeting, then reveal only the item you need.

<a id="f20"></a>

### Per-app policy

**Settings → Privacy → Per-app policy**: whether what you copy in an app is captured, where it is kept (on this Mac or in memory only), and for how long (the general setting, a number of days, until the screen locks, or until Raff quits).

*Example:* your bank's app: **In memory only** and **Until the screen locks**.

<a id="f22"></a>

### Exclude from the preview

In the actions menu, **Don't Save from This App**, with **Undo**. What was saved before stays until you delete it.

*Example:* you copied from an app you don't want tracked: exclude it from the item itself.

## Backup

<a id="f21"></a>

### Encrypted backup, selective restore

**Settings → Capture → Backup**: **An encrypted backup in a file**. Choose its parts (pinned items with their names and templates, pinned pictures, transforms, settings) and a password of at least eight characters. A lost password cannot be recovered. On import you see what the file would change and choose what to take before anything is written.

*Example:* move your pinned items to a new Mac without touching its settings.

History and rack contents never go into the file. Backups from older versions (unencrypted JSON, readable by anyone who has the file) still import: export an encrypted one afterwards and delete the old file.

## What Raff needs from the system

Accessibility permission is optional for automatic pasting and required for racks. On macOS 15.4 and later the system may ask for **Paste from Other Apps**; without it Raff saves nothing. The menu bar icon shows whether it is saving, paused, turned off, or in error.
