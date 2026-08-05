# WisprFlow Clipboard Injector

**Clipboard reference injector for [Wispr Flow](https://wisprflow.ai).** Copy links and images while you dictate — WisprFlow Clipboard Injector swaps them into your transcription wherever you say "inserted link" or "embedded image."

Say this:

> "Check out **inserted link** — I love the header on **inserted link**. Here's a screenshot: **embedded image**."

Get this:

> "Check out https://github.com/x/y — I love the header on https://stripe.com. Here's a screenshot: 🖼️"

## Why I built this

I dictate almost everything now — Slack messages, PR descriptions, notes to myself. [Wispr Flow](https://wisprflow.ai) is great at turning my voice into text, but the moment I needed to drop a *link* or a *screenshot* into what I was saying, the flow broke. I'd dictate a sentence, stop, reach for the mouse, paste the URL, find my place again, keep going. Every reference was a little context switch, and I do this dozens of times a day.

What I actually wanted was to keep talking and just *say* where the link goes — "check out **inserted link**" — and have the real URL show up there when the transcription lands. So I built it. WisprFlow Clipboard Injector watches what I copy while I'm dictating, queues it up, and swaps each trigger phrase for the thing I copied, in order. I keep my hands off the mouse and my train of thought intact.

It's a small thing that removes a paper cut I hit constantly. Sharing it in case you hit the same one.

## Features

- **Auto-capture** — follows Wispr Flow's own recording state, so a session starts the moment you start dictating, no extra clicks
- **Links + images** — each `Cmd+C` during a session becomes a numbered reference
- **Two paste modes**
  - *Segmented* — references land inline, exactly where you said the trigger word
  - *Batch* — text first, images appended at the end (fallback for stubborn apps)
- **One hotkey, both press styles** — record your Wispr Flow key once; tap-to-toggle and press-and-hold are auto-detected, just like Wispr itself
- **Menu-bar only** — no Dock icon. The tray glyph is `[ ]` while idle; the dot pulses while waiting for a copy and stays solid once the queue has refs
- **Tunable paste delay** — adjust timing if an app drops keystrokes

## Requirements

- macOS (Apple Silicon)
- Node.js 18+
- [Wispr Flow](https://wisprflow.ai) installed and running
- Accessibility permission (macOS prompts on first run)

## Install & Run

```bash
npm install
npm start
```

Grant Accessibility access when macOS prompts: `System Settings → Privacy & Security → Accessibility`. Then click **Retry after granting** in the tray menu.

## Build a real `.app`

```bash
npm run install:app
# builds → quits any running copy → installs /Applications/WisprFlow Clipboard Injector.app → launches it
```

(Or `npm run build` for just the bundle in `dist/WisprFlow Clipboard Injector-darwin-arm64/`.) The installed app auto-registers as a login item on first launch (hidden, menu-bar only) — so it's always running when Wispr Flow is — and runs the welcome tour the first time. Login-item registration only happens from the packaged app, never from `npm run dev`.

The build pipeline regenerates `icon.icns` from [scripts/make-icon.js](scripts/make-icon.js) every time, so the bracket-dot identity stays in sync with the tray glyph.

## Distribute to friends

This is unsigned and unnotarized — the recipient gets a Gatekeeper warning the first time and has to right-click → Open. That's the cost of skipping a $99/year Apple Developer account; it's totally fine for personal sharing.

```bash
npm run release
# → dist/WisprFlow-Clipboard-Injector-arm64.zip
```

Upload `dist/WisprFlow-Clipboard-Injector-arm64.zip` to a [GitHub release](https://github.com/prithvi-bharadwaj/wf-reflink-extension/releases). Recipients:

1. Download and unzip — Finder reveals `WisprFlow Clipboard Injector.app`.
2. Drag it to `/Applications`.
3. **First launch:** right-click `WisprFlow Clipboard Injector.app` → **Open** → confirm. (After that, normal launch works.)
4. Grant Accessibility when prompted (`System Settings → Privacy & Security → Accessibility`).
5. The welcome tour explains the trigger phrases; everything else is automatic. Done.

Apple Silicon Macs only.

## How it works

1. WisprFlow Clipboard Injector tails Wispr Flow's own log (`~/Library/Logs/Wispr Flow/main.log`) and mirrors its dictation state machine, so sessions start and stop exactly when Wispr's recording does — however you triggered it. (If the log isn't there, it falls back to watching your hotkeys.)
2. When recording starts *and* Wispr Flow is running, a capture session starts — the tray dot starts pulsing.
3. Every `Cmd+C` during the session gets queued as a reference.
4. Dictate naturally, using trigger phrases where you want each reference inserted.
5. When Wispr Flow pastes its transcription, WisprFlow Clipboard Injector intercepts the clipboard, swaps trigger phrases for queued references, and repastes.

Copies made *before* the session are ignored. One queue per session.

## Privacy

WisprFlow Clipboard Injector needs invasive-sounding permissions (a global key hook and clipboard polling) to do its job, so to be explicit about what it does with them:

- **Everything stays on your Mac.** WisprFlow Clipboard Injector makes no network requests — no telemetry, no analytics, no update pings. There is no server component.
- **Clipboard contents are held in memory only**, for the duration of a capture session, and only while a session is active. Nothing is written to disk except your settings (hotkey, paste mode, delay).
- **The key listener only matches your configured hotkey.** Keystrokes are not logged or stored.

Don't take my word for it — it's ~5k lines of plain JavaScript; [src/](src/) is a quick read.

## Hotkeys

Hotkeys are the *fallback* trigger — normally sessions follow Wispr's log directly (see How it works) and no key watching happens at all. When the log isn't available (or you pick "Hotkeys only" under tray → Session trigger), the following applies.

**By default, WisprFlow Clipboard Injector reads Wispr Flow's own settings** (`~/Library/Application Support/Wispr Flow/config.json`) and follows its dictation hotkeys — both the push-to-talk key and the hands-free key — re-syncing automatically whenever you change them in Wispr Flow. No setup, no mismatch.

Both press styles work on every synced key:

- **Tap** — quick press starts hands-free recording; press again to stop.
- **Press and hold** — dictate while held, release to end.

WisprFlow Clipboard Injector tells them apart by press duration. The cutoff defaults to 350ms; if WisprFlow Clipboard Injector ever disagrees with Wispr about which style you used, adjust **Tap vs hold cutoff** in the tray menu.

Prefer a dedicated key? Tray → **Hotkey source** → **Record manual hotkey…** switches to manual mode (press `Esc` in the recorder to cancel); switch back to **Sync with Wispr Flow** any time.

**The Fn/Globe key** (Wispr's default) is invisible to normal key hooks — macOS only reports it as a modifier-flags change. WisprFlow Clipboard Injector ships a tiny Swift helper (`bin/wisprflow-clipboard-injector-fn-watcher`, built from [scripts/fn-watcher.swift](scripts/fn-watcher.swift) during `npm run build`) that watches Fn through a listen-only event tap. It runs as a child process and reuses WisprFlow Clipboard Injector's Accessibility grant.

Known limitations of hotkey-fallback mode (none apply in the default log mode): `Fn`+`<other key>` combos can't be watched and are skipped with a notification (bare `Fn` is fine); Fn chords like `Fn`+`←` register as a plain Fn press; and if Wispr's tap-vs-hold judgement disagrees with the cutoff, a session can misalign until the next press.

## Architecture

```
WisprLogWatcher (tails Wispr's main.log — primary trigger)
   │
   ├── status: initializing ──→ Session.start (ends any stale session first)
   ├── status: stopping ──────→ Session.arm()  (transcription incoming, ≤15s)
   └── status: dismissed/error → Session.end() (cancelled — no transcription)

KeyListener (uiohook-napi) + FnWatcher — fallback trigger when no log
   │
   ├── key-down (idle) ──→ Session.startIfWisprRunning
   ├── key-up after long hold ──→ Session.arm()   (push-to-talk release)
   ├── key-up after quick tap ──→ keep collecting (hands-free started)
   └── key-down (collecting) ──→ Session.arm()    (hands-free stop tap)

ClipboardEngine (100ms poll)
   │
   └── on change → Session.handleClipboardChange
         ├─ inactive → ignore
         ├─ looks like transcription → ReferenceReplacer swaps triggers,
         │    Paster writes modified clipboard and synthesizes Cmd+V
         └─ else → push to reference queue
```

### Source layout

| File | Role |
|------|------|
| [src/main.js](src/main.js) | Electron entry, tray menu, settings persistence |
| [src/session.js](src/session.js) | Session orchestration (start, arm, end) |
| [src/session-triggers.js](src/session-triggers.js) | Picks what starts/stops sessions: log mode vs hotkey fallback |
| [src/wispr-log.js](src/wispr-log.js) | Tails Wispr Flow's log for its dictation state machine |
| [src/wispr-config.js](src/wispr-config.js) | Reads Wispr Flow's config to adopt its hotkeys |
| [src/fn-watcher.js](src/fn-watcher.js) | Spawns the Swift Fn/Globe key helper ([scripts/fn-watcher.swift](scripts/fn-watcher.swift)) |
| [src/clipboard-engine.js](src/clipboard-engine.js) | 100ms clipboard polling loop |
| [src/key-listener.js](src/key-listener.js) | Global hotkey binding via uiohook |
| [src/reference-queue.js](src/reference-queue.js) | FIFO queue of captured references |
| [src/reference-replacer.js](src/reference-replacer.js) | Trigger-phrase → reference swap logic |
| [src/paster.js](src/paster.js) | Segmented & batch paste engines |
| [src/transcription-detector.js](src/transcription-detector.js) | Distinguishes Wispr output from user copies |
| [src/wispr-process.js](src/wispr-process.js) | Detects whether Wispr Flow is running |
| [src/settings.js](src/settings.js) | Persistent preferences |
| [src/icons.js](src/icons.js) | Bracket-dot tray icon renderer (idle / waiting / active) |
| [src/onboarding-window.js](src/onboarding-window.js) | First-run welcome tour |
| [src/counter-window.js](src/counter-window.js) | Floating queue counter pill |
| [scripts/make-icon.js](scripts/make-icon.js) | Generates `icon.icns` for the `.app` bundle |

## Status

Early, working, vibe-coded. Apple Silicon only. Unsigned — distribute via `npm run release` + GitHub releases for now; auto-update and Apple notarization aren't wired.

See [CHANGELOG.md](CHANGELOG.md) for what changed in each release.
