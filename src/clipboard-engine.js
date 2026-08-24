const { clipboard } = require('electron');
const { PasteboardWatcher } = require('./pasteboard-watcher');

// Detects clipboard changes without hammering the pasteboard. The naive
// approach — readImage() + toDataURL() on every poll — PNG-encodes the whole
// clipboard image 10×/sec whenever one is present, pinning a core (and
// pboard) until the next copy. Instead:
//
//  - Normal path: the Swift helper polls NSPasteboard.changeCount (a plain
//    counter read, no data copied) and we read contents once per actual copy.
//  - Fallback (helper not built — dev runs — or died): poll a cheap
//    signature (available formats + text) and only touch image bytes when it
//    moves. Known gap: two consecutive image-only copies with identical text
//    produce the same signature and the second is missed; the helper path
//    doesn't have this gap.
class ClipboardEngine {
  constructor({ intervalMs = 100, onClipboardChange, watcher } = {}) {
    this.intervalMs = intervalMs;
    this.onClipboardChange = onClipboardChange;
    this.timer = null;
    this.running = false;
    this.watcherUp = false;
    this.lastText = clipboard.readText();
    this.lastImage = clipboard.readImage()?.toDataURL() || '';
    this.lastSig = this._signature();

    this.watcher = watcher !== undefined ? watcher : new PasteboardWatcher();
    this.watcher?.on('changed', () => {
      // changeCount is authoritative: someone *wrote* to the pasteboard. Pass
      // trusted=true so content identical to our baseline still counts — a
      // ⌘X of text that was already on the clipboard (cut back something you
      // pasted earlier) is a real copy the user expects to become a ref.
      if (this.running) this._check(true);
    });
    this.watcher?.on('failed', () => {
      this.watcherUp = false;
      if (this.running && !this.timer) this._startTimer();
    });
  }

  start() {
    if (this.running) return;
    this.running = true;
    // Echo guard for the paster's stop → write clipboard → resync → start
    // cycle: the helper notices those writes up to a poll tick (~100ms) after
    // we resume, and such an event must not become a phantom ref. Guarding
    // here — not in resync() — matters: session start resyncs WITHOUT writing
    // the clipboard, and a real cut in the first 250ms of a session must
    // still count.
    this._resumedAt = Date.now();
    if (!this.watcherUp) this.watcherUp = !!this.watcher?.start();
    if (!this.watcherUp) this._startTimer();
  }

  // Pause only: the helper process stays alive so the per-paste stop/start
  // cycle in paster.js doesn't respawn it. Callers resync() before restarting.
  stop() {
    this.running = false;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  // Full teardown for app quit.
  shutdown() {
    this.stop();
    this.watcher?.stop();
    this.watcherUp = false;
  }

  // Reset the baseline to match the current system clipboard. Call this after
  // anything that may have changed the clipboard behind our back (e.g. a
  // session start that cleared it) so the next real user copy fires a change.
  resync() {
    this.lastText = clipboard.readText();
    this.lastImage = clipboard.readImage()?.toDataURL() || '';
    this.lastSig = this._signature();
  }

  _startTimer() {
    if (this.timer) return;
    this.timer = setInterval(() => this._pollFallback(), this.intervalMs);
  }

  // Cheap change detector for the fallback path: the format list and text are
  // small pasteboard queries; neither touches image bytes.
  _signature() {
    return clipboard.availableFormats().join(',') + '\u0000' + clipboard.readText();
  }

  _pollFallback() {
    const sig = this._signature();
    if (sig === this.lastSig) return;
    this.lastSig = sig;
    this._check();
  }

  // Read the clipboard for real and emit. Only runs when a cheap signal said
  // something changed. `trusted` means the signal was a changeCount bump —
  // a guaranteed pasteboard write — so identical content still fires (⌘X of
  // text that already matched the clipboard). The fallback poll can't tell a
  // rewrite from no-op, so it keeps requiring the content to differ.
  _check(trusted = false) {
    // Right after resuming from a paster pause, an event matching the fresh
    // baseline is our own paste echo, not a user copy — fall back to the
    // content compare for it.
    if (trusted && Date.now() - (this._resumedAt || 0) < 250) trusted = false;

    const text = clipboard.readText();
    const image = clipboard.readImage();
    const imageData = image && !image.isEmpty() ? image.toDataURL() : '';

    const textChanged = text && (trusted || text !== this.lastText);
    const imageChanged = imageData && (trusted || imageData !== this.lastImage);

    if (!textChanged && !imageChanged) return;

    // Image changes take priority. Browsers (and many apps) write the image
    // URL as text alongside the image bytes when you "Copy image"; without
    // this we'd store the copy as a text ref and lose the picture.
    if (imageChanged) {
      this.lastText = text;
      this.lastImage = imageData;
      this.onClipboardChange({ type: 'image', text, imageData });
      return;
    }

    this.lastText = text;
    this.lastImage = imageData;
    this.onClipboardChange({ type: 'text', text, imageData });
  }
}

module.exports = { ClipboardEngine };
