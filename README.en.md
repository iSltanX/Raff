<!--
  README pictures live in docs/assets/readme/ (English ones end in -en-light/-en-dark).
  They are captured from Raff's own interface with made-up data; the installer window is src-tauri/dmg/background.html.
-->

<div align="center">

[العربية](README.md) · [User guide](docs/guide/en.md)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/header-en-dark.png">
  <img src="docs/assets/readme/header-en-light.png" width="100%" alt="Raff header: the Raff wordmark with a teal shadda, over the line: a personal, keyboard-first clipboard manager for macOS; your clipboard stays on your Mac.">
</picture>

# Raff

**A clipboard manager for macOS in Arabic and English. It keeps what you copy on your Mac and gives it back with one keystroke from any app.**

Free · macOS 12 or later · Apple Silicon · no account, no cloud

[Features](#features) · [Racks](#racks) · [Using it](#using-it) · [Install](#install) · [Privacy](#privacy) · [Requirements](#requirements) · [Download](#download) · [FAQ](#faq)

</div>


<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/hero-en-dark.png">
  <img src="docs/assets/readme/hero-en-light.png" width="100%" alt="The Raff panel open on today's history with texts, links, code and images, the rack strip below, and the selected image previewed beside it with its buttons.">
</picture>

<sub>Screenshots of Raff's own interface with made-up data, not anyone's clipboard.</sub>

## What is Raff?

You copy a link, then a paragraph, then a picture, and when you need that first link it is gone: the macOS clipboard holds one thing.

Raff lives in the menu bar and keeps what you copy in a history on your Mac. Open it with <kbd>⇧</kbd><kbd>⌘</kbd><kbd>V</kbd> from any app, pick an item and it is pasted where you were. Pin what you always need and it is never deleted.

| Layer | What is in it |
| --- | --- |
| **Recent** | An automatic history of what you copied: text, links, code and pictures. |
| **Pinned** | What you chose to keep. The history limit and retention never delete it. |
| **Racks** | Clipboards beside your clipboard: copy to a rack and paste from it with its own shortcut in any app, and your clipboard stays as it was. |

<sub>The logo draws the idea: the Arabic «ر» becomes a shelf, holding a card that is the last thing you copied.</sub>

## Features

**The basics**

- **Opens from anywhere** with <kbd>⇧</kbd><kbd>⌘</kbd><kbd>V</kbd> or its menu bar icon, and pastes the first nine with <kbd>⌘</kbd><kbd>1</kbd>…<kbd>9</kbd>.
- **Arabic or English**, chosen in Settings, with 123 numerals in the interface, and a light, dark or system appearance.
- **Arabic-aware search** that ignores diacritics and tatweel, and accepts an app name and day words.
- **A preview** that opens at the match and pastes just the part you select.
- **One actions menu** (<kbd>⌘</kbd><kbd>K</kbd>) that changes with the item's kind and how many are selected.

**Pasting more than one thing**

- **Paste together** in five shapes, a **collection** of parts from several copies, and **collect while you copy**.
- **Racks and queues** with names: split a text into a queue, manage it, repeat it. See [Racks](#racks).

**Tools and processing**

- **Content tools:** text in pictures, value extraction, colors, link cleaning, JSON and paths.
- **Transforms:** seven built in, your own, book-text cleaning, and **Compare with the original** before pasting.
- **Templates** filled at paste time with Hijri or Gregorian dates, and a **Most used** section (off by default).

**You stay in control**

- **Nothing is saved before you agree:** on a new install saving starts after **Start saving**.
- **Per-app policy:** what is captured, where it is kept (disk or memory), and for how long. **Don't Save from This App** from the preview.
- **Presentation mode** hides content while you share your screen.
- **Encrypted backup** with a password; choose what goes in and what you restore.
- **Ignores concealed and transient content** that apps mark as such, and can skip what looks like a secret key.
- **The menu bar icon** shows whether it is saving, paused, turned off, or broken.

Every feature has an example in the [User guide](docs/guide/en.md).

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/actions-en-dark.png">
  <img src="docs/assets/readme/actions-en-light.png" width="560" alt="The actions menu over the panel, with what applies to the selected item: paste, copy and tools.">
</picture>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/presentation-en-dark.png">
  <img src="docs/assets/readme/presentation-en-light.png" width="560" alt="The panel in presentation mode: a strip says content is hidden, and the rows show no text.">
</picture>

<table>
  <tr>
    <td width="50%" valign="top">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/transform-en-dark.png">
        <img src="docs/assets/readme/transform-en-light.png" width="100%" alt="The paste-transformed menu over the panel with its numbered transforms.">
      </picture>
      <br><b>Paste transformed</b><br><kbd>⌃</kbd><kbd>⏎</kbd> then a number.
    </td>
    <td width="50%" valign="top">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/search-en-dark.png">
        <img src="docs/assets/readme/search-en-light.png" width="100%" alt="A search for “roadmap” in the panel: one result with the matching word highlighted in yellow.">
      </picture>
      <br><b>Search</b><br>Type and the match is highlighted.
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/images-en-dark.png">
        <img src="docs/assets/readme/images-en-light.png" width="100%" alt="The Images filter showing pictures as cards, each with its number and copy time.">
      </picture>
      <br><b>Pictures as a grid</b><br>Move between cards with the arrows.
    </td>
    <td width="50%" valign="top">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/pinned-en-dark.png">
        <img src="docs/assets/readme/pinned-en-light.png" width="100%" alt="The Pinned filter with one pinned item from Notes, marked with a pin.">
      </picture>
      <br><b>Pinned</b><br>What you keep; name it with <kbd>⌥</kbd><kbd>L</kbd> and search finds it.
    </td>
  </tr>
</table>

## Racks

Clipboards beside your clipboard, with names and symbols of your choosing. Select text in any app and press <kbd>⌃</kbd><kbd>⌥</kbd><kbd>⇧</kbd><kbd>1</kbd> to put it on rack 1, then <kbd>⌃</kbd><kbd>⌥</kbd><kbd>1</kbd> whenever you like to paste it where you are. Your clipboard stays as it was: what you copied with <kbd>⌘</kbd><kbd>C</kbd> comes back after every copy to or paste from a rack.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/switcher-en-dark.png">
  <img src="docs/assets/readme/switcher-en-light.png" width="100%" alt="The rack switcher with three cards: rack 1 holds a transfer number, rack 2 is a queue with a link and is selected, rack 3 is empty; the keys are listed below.">
</picture>

- **Three racks to start, up to nine.** Each has a shortcut to copy to it and one to paste from it, changed in Settings → Racks.
- **The chord:** <kbd>⌃</kbd><kbd>⌥</kbd><kbd>C</kbd> then the rack number copies to it, and <kbd>⌃</kbd><kbd>⌥</kbd><kbd>V</kbd> then its number pastes from it. The chord waits a second and a half for the number, and takes digits from your apps only then.
- **The switcher:** hold <kbd>⌃</kbd><kbd>⌥</kbd><kbd>V</kbd> and the racks appear as cards in the middle of the screen. Press <kbd>V</kbd> or a number to move, then release to paste; with <kbd>⇧</kbd>, as plain text. Release without choosing and nothing is pasted.
- **In the panel** a strip has a folder for each rack: click it to paste what it holds, or drag a history item onto it.
- **In the menu bar menu**, **Racks** has paste from and copy to for each rack, so they work without shortcuts.
- **Each rack has a kind**, chosen in Settings → Racks:
  - **Normal:** holds the last thing you copied to it.
  - **Queue:** takes up to twenty values, pastes the first, then drops it. You can repeat it, manage its values, and split a text into it.
  - **Temporary queue:** a queue never written to disk, emptied like a temporary rack.
  - **Temporary:** empties after a time you choose and when the screen locks or the Mac sleeps; never written to disk.
  - **Locked:** encrypted with a key in the Secure Enclave that opens only on this Mac; only «••••» is shown. Pasting asks you to confirm once with Touch ID or your password, until the screen locks or the Mac sleeps.
- **They survive a restart** in their own folder, apart from history, unless you turn on **Empty racks on restart**.
- **They need Accessibility permission,** because Raff presses <kbd>⌘</kbd><kbd>C</kbd> and <kbd>⌘</kbd><kbd>V</kbd> in the app you are in.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/racks-strip-en-dark.png">
  <img src="docs/assets/readme/racks-strip-en-light.png" width="100%" alt="The rack strip: rack 1 holds a transfer number, rack 2 is a queue with a link, rack 3 is an empty locked rack.">
</picture>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/settings-racks-en-dark.png">
  <img src="docs/assets/readme/settings-racks-en-light.png" width="560" alt="The Racks tab of Settings: the racks switch, their number, the chord and switcher, Accessibility permission, and rack 1.">
</picture>

If VoiceOver is on, the Racks tab warns you, since <kbd>⌃</kbd><kbd>⌥</kbd> is its modifier. Racks, or the chord and switcher alone, can be turned off in Settings → Racks.

## Using it

| Action | Key |
| --- | --- |
| Open or close the panel from anywhere | <kbd>⇧</kbd><kbd>⌘</kbd><kbd>V</kbd> (changeable in Settings) |
| Paste the selected item | <kbd>⏎</kbd> or click |
| Paste as plain text | <kbd>⌥</kbd><kbd>⏎</kbd> or <kbd>⌥</kbd>-click |
| Paste transformed | <kbd>⌃</kbd><kbd>⏎</kbd> then a number |
| Paste one of the first nine | <kbd>⌘</kbd><kbd>1</kbd> … <kbd>⌘</kbd><kbd>9</kbd>, with <kbd>⌥</kbd> as plain text |
| Copy without pasting | <kbd>⌘</kbd><kbd>C</kbd> |
| Pin or unpin | <kbd>⌥</kbd><kbd>P</kbd> |
| Name a pinned item | <kbd>⌥</kbd><kbd>L</kbd> |
| Delete, then undo within 5 seconds | <kbd>⌘</kbd><kbd>⌫</kbd> then <kbd>⌘</kbd><kbd>Z</kbd> |
| Preview | Space (with an empty search) or <kbd>⌘</kbd><kbd>Y</kbd> |
| Actions menu | <kbd>⌘</kbd><kbd>K</kbd> |
| Paste selected items together | <kbd>⇧</kbd><kbd>⏎</kbd> |
| Add to the collection / paste it | <kbd>⌥</kbd><kbd>A</kbd> / <kbd>⌥</kbd><kbd>V</kbd> |
| Search | Just type, or <kbd>⌘</kbd><kbd>F</kbd> |
| Settings | <kbd>⌘</kbd><kbd>,</kbd> |
| Step back: close preview, clear search, close panel | <kbd>Esc</kbd> |
| Copy the selection in any app to rack 1 | <kbd>⌃</kbd><kbd>⌥</kbd><kbd>⇧</kbd><kbd>1</kbd>, each rack its number |
| Paste from rack 1 in any app | <kbd>⌃</kbd><kbd>⌥</kbd><kbd>1</kbd> |
| Chord: copy to or paste from a rack | <kbd>⌃</kbd><kbd>⌥</kbd><kbd>C</kbd> or <kbd>⌃</kbd><kbd>⌥</kbd><kbd>V</kbd> then the number |
| Rack switcher | Hold <kbd>⌃</kbd><kbd>⌥</kbd><kbd>V</kbd>, then <kbd>V</kbd> or a number, then release |

- While typing in search, writing keys behave as usual, so <kbd>⌘</kbd><kbd>C</kbd>, <kbd>⌥</kbd><kbd>P</kbd>, <kbd>⌥</kbd><kbd>L</kbd> and <kbd>⌘</kbd><kbd>⌫</kbd> do not act on the item.
- **Menu bar icon:** click opens the panel; right-click opens the menu: status, Open Raff, Capture (skip the next copy, pause 15 minutes, an hour or until restart), Racks, Presentation Mode, Settings…, Check for Updates…, Report a Problem…, About Raff and Quit.

## Install

### Homebrew

```sh
brew install --cask isltanx/tap/raff
```

### Manual install

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/install-dmg-dark.png">
  <img src="docs/assets/readme/install-dmg-light.png" width="560" alt="Raff’s installer window: the Raff icon, an arrow to the Applications folder and the line “Drag Raff to Applications”.">
</picture>

1. Download `Raff_…_aarch64.dmg` from the [latest release](https://github.com/iSltanX/Raff/releases/latest).
2. Open it and drag Raff to **Applications**.
3. Run Raff from Applications; its icon appears in the **menu bar**.
4. The welcome introduces Raff: the idea, how to open it, then capture (**Start saving** or **Later**), and the optional **Accessibility** permission. Nothing is saved before **Start saving**.

> [!IMPORTANT]
> **First launch:** Raff is signed with its maker's own certificate, not an Apple Developer ID, and is not notarized, so macOS may block it the first time.
>
> **On macOS 15 and later:** try to open it once, then **System Settings → Privacy & Security → Open Anyway**.
>
> **On macOS 12 to 14:** in Finder, right-click Raff → **Open** → **Open**.
>
> Once is enough. If it is still blocked, from Terminal:
> ```sh
> xattr -dr com.apple.quarantine /Applications/Raff.app
> ```

## Privacy

**Your clipboard history: on your Mac only**

- **What you copy does not leave your Mac.** Raff keeps it in files under `~/Library/Application Support/com.raff.app/` and does not itself send any of it to a server. The files are not encrypted, and what you paste from history passes through the system clipboard, so Universal Clipboard may carry it to your other devices.
- **Nothing is saved before Start saving** on a new install.
- **What is on the racks** sits in its own folder, apart from history, and a locked rack's content is encrypted.

**When Raff uses the network: two cases only, neither carrying anything from your history**

- **Checking for updates, when you ask:** from the menu bar menu, Settings → About, or About Raff. Raff requests `latest.json` from this repository's releases page on GitHub. The request carries no Raff version and no identifier for you or your Mac; GitHub sees your IP address and the time, as with any request. If you install, the package is downloaded from GitHub and rejected if its signature does not match the key inside Raff.
- **A problem report, only when you press Send:** exactly what you see in the preview goes to the developer's report server (`app-reports.isultantf.workers.dev`): report type, the part concerned and your description, the Raff and macOS versions, architecture and report language, a picture if you attached one with its metadata removed, and fixed diagnostic fields of settings, counts and states with no content. The server uses your IP address only to limit the number of reports.
- **Nothing else:** no account, tracking, analytics or automatic crash reports. Links in Raff open in your browser.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/settings-privacy-en-dark.png">
  <img src="docs/assets/readme/settings-privacy-en-light.png" width="560" alt="The Privacy tab of Settings: ignoring concealed and transient content is on, skipping secret-looking keys is off, then excluded apps.">
</picture>

What is and is not saved, what a report sends field by field, and how to delete everything: see the [privacy policy](PRIVACY.en.md).

## Requirements

- **macOS 12 (Monterey) or later.** Tested by hand on macOS 27; not every feature on every release in between.
- **Apple Silicon** only; there is no Intel build.
- **One optional permission:** Accessibility, so Raff can paste into the app you were in by sending <kbd>⌘</kbd><kbd>V</kbd>. Without it the item is copied and you paste it, and racks neither copy nor paste.

## Download

- **Releases:** [github.com/iSltanX/Raff/releases](https://github.com/iSltanX/Raff/releases), with a DMG and a changelog for each.
- **Updating:** from inside Raff: **Check for Updates…** in its menu, or Settings → About.
- **What changed:** [CHANGELOG.md](CHANGELOG.md) (in Arabic).

## FAQ

<details>
<summary><strong>Why does macOS warn me the first time?</strong></summary><br>

Because it is signed with its own certificate, not an Apple Developer ID, and is not notarized. How to open it is under [Install](#install), and once is enough.
</details>

<details>
<summary><strong>Does it save the passwords I copy?</strong></summary><br>

What password managers mark as concealed or transient is not saved, and that option is on by default. What an app copies without marking it is saved like any text, so exclude that app in Settings if you wish.
</details>

<details>
<summary><strong>How much does it keep, and for how long?</strong></summary><br>

200, 500 or 1000 items (500 by default), kept with no time limit (default), or for a week, a month or three months. Pinned items are never deleted automatically.
</details>

<details>
<summary><strong>Does it search inside pictures?</strong></summary><br>

Only if you turn on **Read the text in pictures** (experimental). You can also extract a picture's text on demand from the actions menu. Without the option a picture is found by its size or source app, or by its name if pinned and named.
</details>

<details>
<summary><strong>How do I pause it?</strong></summary><br>

Right-click its icon → **Capture**: skip the next copy, or pause 15 minutes, an hour, or until restart. The icon changes while paused.
</details>

<details>
<summary><strong>How do I remove it completely?</strong></summary><br>

1. Turn off **Open Raff at login** in Settings, then quit Raff from its menu.
2. Delete **Raff** from Applications.
3. Delete the data folder: `~/Library/Application Support/com.raff.app/`
4. If Raff remains in **System Settings → General → Login Items**, remove it. On macOS 12, or if you turned on launch at login in 7.0.0 or earlier and never ran a newer release since, delete `~/Library/LaunchAgents/Raff.plist` if it exists.
5. Delete, if present, `~/Library/Caches/com.raff.app/` and `~/Library/WebKit/com.raff.app/`, which hold window caches, not your clipboard.
6. Remove Raff from **System Settings → Privacy & Security → Accessibility**.
</details>

## Report a problem

**From inside Raff:** **Report a Problem…** in its menu, About Raff, or Settings → About. Choose the type, write what happened, attach a picture if you like, and the preview shows the whole report with diagnostics before you press **Send**. If the connection fails, **Try again** does not duplicate the report. Details in the [privacy policy](PRIVACY.en.md).

**Or publicly:** on the [issues page](https://github.com/iSltanX/Raff/issues), with the Raff version (Settings → About), macOS version and steps.

> [!CAUTION]
> Do not attach private clipboard content: what you write in an issue is public.

## For developers

<details>
<summary><b>Building from source</b></summary><br>

**Requirements:** Rust (stable), Node 24 or later (on Node 20 `npm test` silently drops tests), and the Xcode command line tools.

| Command | What it does |
| --- | --- |
| `npm ci` | Installs dependencies from `package-lock.json` |
| `npm run tauri dev` | Runs a development build |
| `npm run tauri build` | Builds `Raff.app` and the DMG |
| `node scripts/preview-server.mjs src` | Previews the pages in a browser on `127.0.0.1:5179` with made-up data from `mock.js` |
| `npm test` | Language check, interface and document tests |
| `npm run build:frontend` | Builds the interface into `dist/`, needed by the back-end tests and development run |
| `cargo test --manifest-path src-tauri/Cargo.toml` | Back-end tests |

The interface is HTML, CSS and JavaScript without a framework; the back end is Rust on Tauri 2. Passing tests mean what they test works, not that the program is free of faults or safe in every case.
</details>

## License

All rights reserved. Raff and its visual identity are a personal work, not licensed for use or redistribution without permission.

Raff includes open-source libraries and fonts, each under its own licence; their texts and notices are in [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md), also inside the app at `Raff.app/Contents/Resources/`.

---

<div align="center">

<img src="docs/assets/readme/raff-icon.png" width="64" height="64" alt="Raff icon">

**Designed & developed by Sultan** · تصميم وتطوير: سلطان

[bysltan.com](https://www.bysltan.com) · [iSultanBy@gmail.com](mailto:iSultanBy@gmail.com)

From the same maker<br>
macOS apps: [Baddel](https://github.com/iSltanX/Baddel) · [Luma](https://github.com/iSltanX/Luma) · [naffith](https://github.com/iSltanX/naffith)<br>
Browser extensions: [SnRead](https://github.com/iSltanX/SnRead) · [SAWB](https://github.com/iSltanX/SAWB) · [Jusoor](https://github.com/iSltanX/Jusoor)

</div>
