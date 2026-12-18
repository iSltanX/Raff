# Privacy in Raff

[العربية](PRIVACY.md) · [Home](README.en.md) · [User guide](docs/guide/en.md)

Last updated: 2026-12-18

## In short

- **Raff keeps what you copy on your Mac, and does not itself send your clipboard content to any server.** What you paste or copy from its history does pass through the system clipboard like any copy (see “What reaches the system clipboard”).
- **Its files are not encrypted**, except the locked rack and the backup.
- **The network is used for two things, when you ask:** checking for and downloading updates, and a problem report you preview and then confirm.
- No account, no analytics, no automatic crash reports.

## When saving starts

- **On first launch Raff saves nothing until you choose Start Saving** or turn capture on yourself. Saving starts with the first copy after your consent.
- “Try with examples” saves nothing: the examples live in the welcome page only and touch neither your clipboard nor your history.
- “Later” leaves saving off.
- An update does not change your earlier choice. A settings file from an old version that had no such option is read as capture on, as that version behaved.
- If the settings file cannot be read, capture is turned off until you turn it on.

## When the clipboard is read

- Every 350 ms Raff checks the clipboard’s **change counter**, not its content; this continues while paused or with capture off. It also keeps, in memory only, the names of the apps that were frontmost in the last few minutes, to attribute each copy.
- It does not read content for history in these cases: a copy Raff wrote itself, pause and “skip next copy”, capture off, or an excluded app.
- On macOS 15.4 and later, if the system asks on every read or denies it, Raff reads nothing for history and asks you for the permission.
- **Reads you ask for, which pause does not stop:** a template with a Clipboard field reads the text when you use it; “Paste image” in the report window; and pasting from a rack takes an in-memory snapshot of your clipboard to restore it afterwards.

## What Raff saves

- **From each copy:** the text (up to 100,000 characters) with its HTML and RTF formatting if any, or the image and its thumbnail, the source app’s name and identifier, and the time.
- **What you add:** pinning and order, a pin’s name (kept hidden if you unpin, and back when you pin again), templates (their text and field definitions, not the values you fill in), and your transforms (name, steps and shortcut, not what they processed).
- **Learning counters** (on by default): how many times you copied or pasted an item with Raff, and when last. “Most Used” (off by default) is computed from them.
- **Settings:** including excluded app identifiers, per-app policies with app names, and rack names and symbols.
- **Text read from images** if you turn on “Read text in images” (off by default): macOS reads it on your Mac. Turning it off erases all of it. “Extract text” on one image saves nothing.

## Where it is stored and how it is protected

Everything is in `~/Library/Application Support/com.raff.app/`.

- **Plain text and ordinary images:** history (`history.json`), pins (`pinned.json`), settings, templates, transforms, regular racks and queues (`racks/`), and images (`images/`).
- **Raff does not set permissions on these files** and is not sandboxed. They are protected by your macOS account permissions, and FileVault if it is on. Someone with access to your account, or a program running as you, may read them.
- **Raff does not exclude its folder from Time Machine**, so a copy of something you deleted may remain in your Mac’s backups.

## What is not saved, and the limits

- **Content marked concealed, auto-generated or transient** (`org.nspasteboard`), as password managers do. On by default; you can turn it off. **A password copied by an app that sets no mark is saved like any text.**
- **Things that look like secret keys**, if you turn that on (experimental, off by default): private keys, known service tokens, JWTs, and URLs containing a password. Detection is by shape only, so it misses some secrets, and it does not inspect pictures.
- **Excluded apps** and apps whose policy turns capture off: what you copy from them is not read. “Exclude this app” applies from then on and does not delete what came before.
- **What you copy while paused**, with “skip next copy”, or with capture off.

## What stays in memory only

- **Rows from an app whose policy is “memory”:** written to no file, gone when Raff quits or their time ends. Its images are not captured. **Exception: if you pin such a row it is written to disk** and is treated like any pin.
- **Temporary rack and temporary queue:** emptied after the time you set (10 minutes by default), and on screen lock, sleep, user switching or quit.
- **“Collect while copying”:** up to 100 text pieces, cancelled by locking the screen.
- **The pause itself**, and the last ten operations for diagnostics.

## Per-app policy

For each app you choose: whether to capture from it, whether to keep on disk or in memory, and how long (general settings, a number of days, until lock, or until Raff quits). Changes apply from then on; “Review what was saved” then “Delete what was saved from it” remove earlier history rows, not pins or rack content.

**Limit of “until lock”:** it runs when a lock, sleep or user switch happens while Raff is running. If Raff quits or crashes first, it deletes those rows on disk and their images at its next launch, before showing anything. If the history file cannot be read then, they stay in its set-aside copy (see “If a file cannot be read” below).

## Racks and the locked rack

- Regular racks and queues stay on disk across restarts; “Clear history” and the retention period do not touch them. “Empty racks on restart” (off by default) stops them being written and deletes their folder.
- Content marked concealed or auto-generated never enters a rack, nor does anything copied to one by rack shortcut from a password field.
- **The locked rack** encrypts content as it arrives (P-256, HKDF, AES-GCM) with a private key in this Mac’s Secure Enclave. Opening it asks you to confirm (Touch ID, login password or Apple Watch) by default, or is silent if you choose. One confirmation opens all locked racks until lock, sleep or quit. Stored beside it: the key identifier, the time it was placed, and a hashed device fingerprint.
- When copying and pasting, Raff briefly shows the first 40 characters of a regular rack’s content on screen, and VoiceOver reads them. Locked content shows “••••”.

## What reaches the system clipboard

- **Pasting or copying from history or pins writes the item to the general clipboard, where it stays**, with no concealed or transient mark. It may travel to your other devices through Universal Clipboard, and another clipboard manager may save it. The same goes for transformed text, “Copy report” and “Copy diagnostics”.
- **What is pasted from a rack** is marked transient and limited to this Mac, then your previous clipboard comes back, unless you turned restoring off or the app is in the “no restore” list.
- **What is pasted from a locked rack** is also marked concealed, and cleared from the clipboard after 60 seconds if nothing else was written. A normal quit clears or restores at once; a force kill does not.

## Presentation mode

You turn it on **by hand** from the menu bar; it hides content in Raff’s windows and overlays. It does not detect screen sharing, does not block screen capture, and does not stop capture.

## Permissions

- **Accessibility** (optional): to send ⌘V and ⌘C to the app you were in, and to tell whether the focused element is a password field, without reading its content. Without it the item is copied and you paste it.
- Raff asks for neither Screen Recording nor Input Monitoring.
- “Open Raff at login” adds it to your login items.

## Backup

- **Always encrypted** with a password you choose (at least 8 characters): Argon2id then XChaCha20-Poly1305.
- You choose the parts: text pins and their templates, pinned images, your transforms, and settings (including names of apps with policies or excluded, and rack names). **History and rack content are never included**, nor item sources, counters or text read from images.
- It is saved where you choose and Raff does not send it. “Clear history” does not touch it.
- Import adds; it deletes and replaces nothing. An old unencrypted file can still be imported, and Raff tells you it is unencrypted.

## Deleting, and what remains

| What you do | Deleted | Remains |
| --- | --- | --- |
| Delete an item | The item, and its image after the undo window or at next launch | A copy in the undo record until the window ends |
| “Clear clipboard history” | All history and its images | Pins, racks, templates, transforms, settings, copies of damaged files |
| “Clear learning data” | Counters and dismissed suggestions | The content |
| “Empty” a rack | That rack’s content | Other racks |
| Retention period | History rows older than it | Pins, racks, copies of damaged files |

- **There is no single button that deletes everything.** To do it: quit Raff, delete the `com.raff.app` folder yourself, and delete any backup you exported.
- **If a file cannot be read**, Raff copies or moves it aside (`.corrupt`, `.unreadable` or `racks-unreadable-…`) so it is not lost. These copies may hold content and images. History copies and delete-journal copies (`history.json…corrupt` and `pending-delete.json…corrupt`) are deleted by “Clear history”, and by the retention period once they were written longer ago than it, together with their images that nothing else names. The other copies stay until you delete them; “Clear history” and retention do not touch them. (“Empty racks on restart” deletes the rack copies.)
- Deletion is ordinary file deletion, not secure erasure.

## Local logs

Release builds create no log file and write error messages to standard error. They may include file paths containing your account name, and the error for a damaged file may quote some of its content.

## Network

1. **Updates, only when you ask:** a request to the repository’s releases page on GitHub carrying the updater’s name and version, not Raff’s version or an identifier for you. GitHub sees your IP address. The downloaded package’s signature is verified.
2. **A report**, after you preview it and press **Send** (below).

Links to the repository, this policy and system settings open outside Raff. Raff never opens a link from your clipboard content.

## Reporting a problem

The preview shows the report before sending, and nothing is sent until you press **Send**.

### What is sent

- **What you write:** the type, the area if you choose one, and the description (up to 1000 characters). **Do not write what you do not want sent.**
- **App and Mac:** `product`, Raff’s version, macOS and its version, architecture, and the report language (currently always sent as “ar”, even with the English interface).
- **One optional picture** from a file or pasted, rewritten from its pixels so its metadata (including location) and name are dropped, up to 3 MB. What is visible in the picture is sent as is.
- **Diagnostics:** build type, Accessibility permission state, capture state and pause type, general settings (capacity, retention, appearance, open at login, learning, ignoring secrets, excluded count, whether the shortcut is the default), rack settings (counts, kinds and options, not content or names), history and pin counts, whether a storage layer was unreadable, the last ten operation results, and uptime.
- **A random key** that stops the report being recorded twice. Development builds add a “test” mark.

Raff adds no clipboard content, search text, app names, paths or permanent identifier for you or your Mac.

### Where it goes

To `app-reports.isultantf.workers.dev`, a server on Cloudflare run by Raff’s developer.

### On the server

The server’s code is outside this repository, so the following is the developer’s description and cannot be checked from Raff’s code: the report and its picture are stored as an issue in a private GitHub repository, the IP address is used only to limit the number of reports and kept hashed for the limit window, and reports are not deleted automatically.

### Asking for deletion

Open an issue on the [Raff issues page](https://github.com/iSltanX/Raff/issues) with **the report number only**; issues there are public.

## Contact

Questions: the [Raff issues page](https://github.com/iSltanX/Raff/issues). Do not attach private content.
