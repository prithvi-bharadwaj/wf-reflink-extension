// Session phases:
//
//   IDLE        — Wispr not in use. Ignore all clipboard activity.
//   COLLECTING  — user is dictating (hotkey held / between toggle taps).
//                 Every clipboard change becomes a queued ref; the transcription
//                 detector is deliberately *not* run here, so a user copy that
//                 happens to contain a trigger phrase can never fire an inject.
//   ARMED       — user stopped recording. We're waiting for Wispr to write
//                 its transcription. Only the detector runs.
//
// Two drivers, owned by session-triggers.js:
//   log mode (default)  — Wispr's own dictation log calls start()/arm()/end()
//                         directly; key events are ignored entirely.
//   hotkeys (fallback)  — one hotkey mirrors Wispr Flow's press semantics:
//     quick tap            → hands-free recording starts (COLLECTING)
//     press while active   → recording stops (ARMED)
//     hold past threshold  → push-to-talk; release stops recording (ARMED)
//
// Transitions:
//   IDLE → COLLECTING   start() from the log, or key down (if Wispr running)
//   COLLECTING → ARMED  arm() from the log ('stopping'), key up after a long
//                       hold, or the next press
//   ARMED → IDLE        detector match (inject fires), non-matching
//                       transcription with an empty queue, end() from the
//                       log ('dismissed'/'error'), or 15 s timeout
//   ARMED → COLLECTING  new recording begins (log 'initializing' / key down)

const { isRunning } = require('./wispr-process');

const ARM_TIMEOUT_MS = 15_000;

class Session {
  constructor({ queue, detector, replacer, paster, getSettings, onStateChange, onSessionStart, isWisprRunning }) {
    this.queue = queue;
    this.detector = detector;
    this.replacer = replacer;
    this.paster = paster;
    this.getSettings = getSettings || (() => ({}));
    this.onStateChange = onStateChange || (() => {});
    this.onSessionStart = onSessionStart || (() => {});
    this.isWisprRunning = isWisprRunning || isRunning;
    this.active = false;
    this.armed = false;
    this.ignoreNext = false;
    this.armTimer = null;
    this._downAt = 0;
    this._pressStartedSession = false;
  }

  async keyDown() {
    if (this.active && !this.armed) {
      // COLLECTING: this press is the "stop" tap of hands-free mode.
      this._pressStartedSession = false;
      this.arm();
      return;
    }
    // IDLE, or ARMED (user is dictating again before the old transcription
    // landed / timed out) — start fresh. The stale ARMED session would
    // otherwise block new dictations for up to 15 s.
    if (this.armed) this._end();
    this._pressStartedSession = true;
    this._downAt = Date.now();
    await this.startIfWisprRunning();
  }

  keyUp() {
    if (!this._pressStartedSession) return; // release of a "stop" tap
    this._pressStartedSession = false;
    if (!this.active) return; // Wispr wasn't running
    const heldMs = Date.now() - this._downAt;
    const { holdThresholdMs = 350 } = this.getSettings();
    // Long hold = push-to-talk: release means recording stopped.
    // Quick tap = hands-free toggle-on: keep collecting until the next press.
    if (heldMs >= holdThresholdMs) this.arm();
  }

  async startIfWisprRunning() {
    if (this.active) return;
    if (!(await this.isWisprRunning())) return;
    this.start();
  }

  // Start unconditionally and synchronously — for callers that already know
  // Wispr is recording (the log watcher). No async gap a concurrent arm()
  // could fall into.
  start() {
    if (this.active) return;
    // Resync the engine's clipboard baseline so whatever's currently on the
    // pasteboard becomes our reference point. This prevents pre-session
    // content (or residue from a previous session's paster) from firing as a
    // phantom "change" on the next poll and getting pushed as a stale ref.
    // Note: we deliberately do NOT clipboard.clear() — pre-session copies
    // are *ignored*, not *deleted* (see README).
    this.onSessionStart();
    this.queue.clear();
    this.active = true;
    this.armed = false;
    this.ignoreNext = false;
    this._clearArm();
    this.onStateChange();
  }

  arm() {
    if (!this.active) return;
    this.armed = true;
    this._clearArm();
    this.armTimer = setTimeout(() => this._end(), ARM_TIMEOUT_MS);
    this.onStateChange();
  }

  // Hard stop with no inject — the dictation was cancelled or errored, so no
  // transcription is coming.
  end() {
    if (!this.active) return;
    this._end();
  }

  handleClipboardChange(content) {
    if (!this.active) return;
    if (this.ignoreNext) { this.ignoreNext = false; return; }

    if (!this.armed) {
      // COLLECTING: every copy is a ref. Never run detector here.
      this.queue.push(content);
      this.onStateChange();
      return;
    }

    // ARMED: only Wispr's transcription should arrive.
    const detected = this.detector.check(content, this.queue);
    if (!detected) {
      // With an empty queue there is nothing to inject — this is almost
      // certainly a transcription with no trigger phrases, so end now
      // instead of sitting armed until the timeout. With refs queued, keep
      // waiting: a stray copy must not cost us the inject.
      if (this.queue.getAll().length === 0) this._end();
      return;
    }

    const refs = this.queue.getAll();
    const { segments, count } = this.replacer.parse(detected.text, refs);
    if (count > 0) {
      this.ignoreNext = true;
      const { pasteMode, pasteDelayMs } = this.getSettings();
      this.paster.paste({ segments, mode: pasteMode, delayMs: pasteDelayMs });
    }
    this._end();
  }

  _end() {
    this.active = false;
    this.armed = false;
    this.ignoreNext = false;
    this.queue.clear();
    this._clearArm();
    this.onStateChange();
  }

  _clearArm() {
    if (this.armTimer) { clearTimeout(this.armTimer); this.armTimer = null; }
  }
}

module.exports = { Session };
