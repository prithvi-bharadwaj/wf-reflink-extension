// Tails Wispr Flow's main.log and emits its dictation state machine.
//
// Wispr logs `updateDictationStatus: <status>` at every transition, within
// milliseconds of the actual event:
//
//   initializing → listening → stopping → processing → idle    (normal)
//                            → dismissed                       (cancelled)
//                            → error / retrying                (failures)
//
// This is the authoritative signal for when recording starts and stops —
// far better than inferring it from hotkey press timing, which can disagree
// with Wispr's own tap-vs-hold detection and leave sessions dangling.
//
// Emits: 'status' with the raw status string.
//
// Tailing details: we poll stat() on an interval (cheap; no FSEvents
// flakiness), read only appended bytes, start from EOF so old sessions are
// never replayed, and handle log rotation (main.log → main.old.log + fresh
// file) by watching for inode changes or shrinkage.

const { EventEmitter } = require('events');
const fs = require('fs');
const os = require('os');
const path = require('path');

const STATUS_RE = /updateDictationStatus: (\w+)/g;
const POLL_MS = 150;
// Never slurp more than this per poll; if the file jumped further (huge
// rotation replacement, first read of a giant file), skip to near the end —
// only near-real-time statuses matter.
const MAX_READ_BYTES = 512 * 1024;
const SKIP_TO_TAIL_BYTES = 64 * 1024;
const MAX_TAIL_CHARS = 8 * 1024; // a real status line is <200 chars

function defaultLogPath() {
  return path.join(os.homedir(), 'Library', 'Logs', 'Wispr Flow', 'main.log');
}

class WisprLogWatcher extends EventEmitter {
  constructor({ logPath, pollMs } = {}) {
    super();
    this.logPath = logPath || defaultLogPath();
    this.pollMs = pollMs || POLL_MS;
    this.timer = null;
    this.offset = 0;
    this.ino = null;
    this.tail = ''; // partial last line between reads
  }

  available() {
    try { return fs.statSync(this.logPath).isFile(); }
    catch { return false; }
  }

  start() {
    if (this.timer) return true;
    try {
      const st = fs.statSync(this.logPath);
      this.offset = st.size; // start at EOF — never replay history
      this.ino = st.ino;
    } catch {
      return false;
    }
    this.tail = '';
    this.timer = setInterval(() => this._poll(), this.pollMs);
    return true;
  }

  stop() {
    if (!this.timer) return;
    clearInterval(this.timer);
    this.timer = null;
  }

  _poll() {
    let st;
    try { st = fs.statSync(this.logPath); }
    catch { return; } // rotation in progress / file briefly missing — retry next tick

    // Rotated (new inode) or truncated: new file, read it from the top.
    if (st.ino !== this.ino || st.size < this.offset) {
      this.ino = st.ino;
      this.offset = 0;
      this.tail = '';
    }
    if (st.size === this.offset) return;

    if (st.size - this.offset > MAX_READ_BYTES) {
      this.offset = st.size - SKIP_TO_TAIL_BYTES;
      this.tail = '';
    }

    let chunk;
    try {
      const fd = fs.openSync(this.logPath, 'r');
      try {
        const len = st.size - this.offset;
        const buf = Buffer.alloc(len);
        const read = fs.readSync(fd, buf, 0, len, this.offset);
        this.offset += read;
        chunk = buf.toString('utf8', 0, read);
      } finally {
        fs.closeSync(fd);
      }
    } catch {
      return;
    }

    const data = this.tail + chunk;
    const lastNewline = data.lastIndexOf('\n');
    if (lastNewline === -1) { this.tail = data.slice(-MAX_TAIL_CHARS); return; }
    this.tail = data.slice(lastNewline + 1).slice(-MAX_TAIL_CHARS);

    for (const status of extractStatuses(data.slice(0, lastNewline + 1))) {
      this.emit('status', status);
    }
  }
}

// Pull every dictation status out of a blob of complete log lines, in order.
function extractStatuses(text) {
  const out = [];
  let m;
  STATUS_RE.lastIndex = 0;
  while ((m = STATUS_RE.exec(text)) !== null) out.push(m[1]);
  return out;
}

module.exports = { WisprLogWatcher, extractStatuses };
