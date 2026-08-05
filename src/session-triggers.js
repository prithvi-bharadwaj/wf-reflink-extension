// Decides *what starts and stops a capture session* and owns every input
// source that can do it:
//
//   log mode (preferred) — tail Wispr Flow's main.log and mirror its real
//     dictation state machine. Exact, immune to tap-vs-hold guessing, and
//     catches dictations started any way at all. Requires the log to exist.
//
//   hotkeys mode (fallback) — infer sessions from key presses: bindings
//     synced from Wispr's config (or a manually recorded key), tap/hold
//     auto-detection, and the fn-watcher helper for the Fn key.
//
// settings.triggerSource: 'auto' picks log mode when available; 'hotkeys'
// forces the fallback.

const fs = require('fs');
const wisprConfig = require('./wispr-config');
const { WisprLogWatcher } = require('./wispr-log');
const { FnWatcher } = require('./fn-watcher');
const settingsStore = require('./settings');

class SessionTriggers {
  constructor({ keyListener, session, getSettings, notify, onChange }) {
    this.keyListener = keyListener;
    this.session = session;
    this.getSettings = getSettings;
    this.notify = notify;
    this.onChange = onChange || (() => {});

    this.mode = 'hotkeys';
    // What the hotkey layer is matching right now, for the tray menu.
    this.hotkeyStatus = { source: 'manual', labels: [], signature: '' };
    this.fnWatcher = null;
    this.logWatcher = new WisprLogWatcher();
    this._syncNotified = false;
    this._fnNotified = false;
    this._unsupportedNotified = '';

    // Key events only drive the session in hotkeys mode — in log mode the
    // log is authoritative and double-driving would reintroduce guessing.
    keyListener.on('key:down', () => { if (this.mode === 'hotkeys') session.keyDown(); });
    keyListener.on('key:up', () => { if (this.mode === 'hotkeys') session.keyUp(); });

    this.logWatcher.on('status', (s) => this._onDictationStatus(s));
  }

  start() {
    this.apply();
    // Wispr rewrites its config on any settings change; re-sync bindings when
    // that happens. apply() no-ops unless something actually changed.
    fs.watchFile(wisprConfig.configPath(), { interval: 2000 }, () => this.apply());
    // Periodic re-evaluation so a transient hiccup (log briefly missing
    // during rotation, Wispr freshly installed) can't strand us in the
    // wrong mode until the next config change. apply() no-ops otherwise.
    this.reapplyTimer = setInterval(() => this.apply(), 10_000);
  }

  stop() {
    this.logWatcher.stop();
    this.fnWatcher?.stop();
    fs.unwatchFile(wisprConfig.configPath());
    if (this.reapplyTimer) { clearInterval(this.reapplyTimer); this.reapplyTimer = null; }
  }

  status() {
    return { mode: this.mode, source: this.hotkeyStatus.source, labels: this.hotkeyStatus.labels };
  }

  resetNotices() {
    this._syncNotified = false;
    this._fnNotified = false;
  }

  apply(force = false) {
    const wantLog = this.getSettings().triggerSource !== 'hotkeys' && this.logWatcher.available();
    if (wantLog && this.logWatcher.start()) this._applyLogMode(force);
    else this._applyHotkeysMode(force);
  }

  // Wispr's normal cycle: initializing → listening → stopping → processing
  // → idle (~20ms between initializing and listening). Everything here is
  // synchronous, so a short dictation whose statuses arrive in one poll
  // chunk still lands in the right final state.
  _onDictationStatus(status) {
    if (this.mode !== 'log') return;
    const s = this.session;
    switch (status) {
      case 'initializing':
        // Recording is starting — a leftover session (e.g. armed forever
        // because an empty dictation never produced a transcription) is
        // stale by definition. Ending it here is what lets back-to-back
        // dictations each get a fresh session instead of piling onto a
        // zombie whose arm timer keeps getting refreshed.
        if (s.active) s.end();
        s.start();
        break;
      case 'listening':
        // Normally a no-op ('initializing' just started us); safety net for
        // a missed initializing (e.g. log rotation mid-dictation).
        if (s.armed) { s.end(); s.start(); }
        else if (!s.active) s.start();
        break;
      case 'stopping':
      case 'processing':
        s.arm();
        break;
      case 'dismissed':
      case 'error':
        s.end();
        break;
      // 'idle' deliberately ignored: it can land in the same instant as the
      // transcription paste, and ending there would race the clipboard poll.
    }
  }

  _applyLogMode(force) {
    if (!force && this.mode === 'log') return;
    // A session driven by the old source would never receive its stop event.
    if (this.mode !== 'log') this.session.end();
    this.mode = 'log';
    this.keyListener.setHotkeys([]);
    this.fnWatcher?.stop();
    this.hotkeyStatus = { source: 'log', labels: ['Wispr Flow app events'], signature: 'log' };
    this.onChange();
  }

  _applyHotkeysMode(force) {
    const settings = this.getSettings();
    this.logWatcher.stop();
    const wasLog = this.mode === 'log';
    if (wasLog) this.session.end(); // same: don't strand a log-driven session
    this.mode = 'hotkeys';

    let next = null;
    if (settings.hotkeySource === 'wispr') {
      const { ok, bindings } = wisprConfig.readDictationBindings();
      const usable = bindings.filter((b) => b.binding);
      if (ok && usable.length > 0) {
        next = {
          source: 'wispr',
          uiohook: usable.filter((b) => !b.binding.fnOnly).map((b) => b.binding),
          needsFn: usable.some((b) => b.binding.fnOnly),
          labels: usable.map((b) => b.binding.label),
          unsupported: bindings.filter((b) => !b.binding).map((b) => b.combo),
        };
      } else if (!this._syncNotified) {
        this._syncNotified = true;
        this.notify('WisprFlow Clipboard Injector', 'Could not read Wispr Flow hotkeys — using the manual hotkey instead.');
      }
    }

    if (!next) {
      next = {
        source: 'manual',
        uiohook: [settings.hotkey],
        needsFn: false,
        labels: [settingsStore.hotkeyLabel(settings.hotkey)],
        unsupported: [],
      };
    }

    const signature = JSON.stringify([next.source, next.uiohook, next.needsFn]);
    if (!force && !wasLog && signature === this.hotkeyStatus.signature) {
      // Bindings unchanged, but a crashed fn-watcher still needs a respawn
      // attempt — this is the path the 10s reapply timer takes.
      if (next.needsFn) this._startFnWatcher();
      return;
    }

    this.keyListener.setHotkeys(next.uiohook);
    if (next.needsFn) this._startFnWatcher();
    else this.fnWatcher?.stop();
    this.hotkeyStatus = { source: next.source, labels: next.labels, signature };
    const unsupported = next.unsupported.join(', ');
    if (unsupported && unsupported !== this._unsupportedNotified) {
      this._unsupportedNotified = unsupported;
      this.notify('WisprFlow Clipboard Injector', `Some Wispr Flow shortcuts use keys WisprFlow Clipboard Injector can't watch (Fn combos) — skipped: ${unsupported}`);
    }
    this.onChange();
  }

  _startFnWatcher() {
    if (!this.fnWatcher) {
      this.fnWatcher = new FnWatcher();
      // The Fn key and the uiohook keys drive the same session; guard against
      // firing while we're synthesizing pastes or recording a hotkey.
      const guarded = (fn) => () => {
        if (this.mode !== 'hotkeys') return;
        if (this.keyListener.suspended || this.keyListener.recording) return;
        fn();
      };
      this.fnWatcher.on('key:down', guarded(() => this.session.keyDown()));
      this.fnWatcher.on('key:up', guarded(() => this.session.keyUp()));
      this.fnWatcher.on('failed', () => {
        if (this._fnNotified) return;
        this._fnNotified = true;
        this.notify('WisprFlow Clipboard Injector', 'Fn-key helper failed to start — check Accessibility permission, or record a manual hotkey.');
      });
    }
    // start() returns false when the compiled helper is missing entirely
    // (dev checkout without `npm run build`) — that emits no 'failed' event,
    // so surface it here instead of leaving the Fn key silently inert.
    if (!this.fnWatcher.start() && !this._fnNotified) {
      this._fnNotified = true;
      this.notify('WisprFlow Clipboard Injector', 'Fn-key helper missing — run `npm run build`, or record a manual hotkey.');
    }
  }
}

module.exports = { SessionTriggers };
