const { EventEmitter } = require('events');
const { uIOhook } = require('uiohook-napi');

// Emits:
//   'key:down'  when the configured hotkey goes down (auto-repeat suppressed)
//   'key:up'    when the configured hotkey is released
//   'record'    (recording mode only) — raw event for the recorder UI
//
// The session layer decides what a press *means* (tap vs hold), mirroring
// Wispr Flow's own single-hotkey semantics.
//
// Modifier keys (Shift/Ctrl/Alt/Meta) are not considered "main" keys on their
// own — we only emit when the event's keycode is a non-modifier AND the
// required modifiers match. Matching a plain modifier-only hotkey (e.g. Fn
// with no other key) works by using that modifier's own keycode if libuiohook
// emits it.

const MODIFIER_KEYCODES = new Set([
  29, 3613, // Ctrl, CtrlRight
  56, 3640, // Alt, AltRight
  42, 54,   // Shift, ShiftRight
  3675, 3676, // Meta, MetaRight
]);

function matches(hotkey, e) {
  if (!hotkey || hotkey.keycode == null) return false;
  if (hotkey.keycode !== e.keycode) return false;
  if (!!hotkey.alt !== !!e.altKey) return false;
  if (!!hotkey.ctrl !== !!e.ctrlKey) return false;
  if (!!hotkey.meta !== !!e.metaKey) return false;
  if (!!hotkey.shift !== !!e.shiftKey) return false;
  return true;
}

class KeyListener extends EventEmitter {
  constructor() {
    super();
    this.hotkey = null;
    this.recording = false;
    this.suspended = false; // ignore events while we're synthesizing Cmd+V etc.
    this._held = false;

    uIOhook.on('keydown', (e) => this._onDown(e));
    uIOhook.on('keyup', (e) => this._onUp(e));
  }

  // Returns true on success. On macOS this fails until the user grants
  // Accessibility permission — we surface that to the caller so the UI can
  // show a nudge rather than crash.
  start() {
    try { uIOhook.start(); this.started = true; return true; }
    catch (err) { this.started = false; this.startError = err; return false; }
  }

  stop() {
    if (!this.started) return;
    try { uIOhook.stop(); } catch { /* ignore */ }
    this.started = false;
  }

  setHotkey(hotkey) {
    this.hotkey = hotkey;
    // Reset any in-flight press state when the binding changes.
    this._held = false;
  }

  beginRecording() { this.recording = true; }
  endRecording() { this.recording = false; }

  _onDown(e) {
    if (this.suspended) return;
    if (this.recording) {
      // Ignore pure modifier taps in recording — wait for a real key.
      if (MODIFIER_KEYCODES.has(e.keycode)) return;
      this.emit('record', e);
      return;
    }

    if (matches(this.hotkey, e)) {
      if (!this._held) {
        this._held = true;
        this.emit('key:down');
      }
      // else: OS auto-repeat while held — ignore.
    }
  }

  _onUp(e) {
    if (this.suspended) return;
    if (this.recording) return;
    // Match keyup by keycode alone: if the hotkey has modifiers (⌥ Space) and
    // the user releases the modifier first, the main key's keyup arrives with
    // altKey=false and a strict match would leave us stuck "held".
    if (this._held && this.hotkey && this.hotkey.keycode === e.keycode) {
      this._held = false;
      this.emit('key:up');
    }
  }
}

module.exports = { KeyListener, MODIFIER_KEYCODES };
