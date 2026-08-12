// Watches the macOS pasteboard via the compiled Swift helper, which polls
// NSPasteboard.changeCount — a cheap counter read that copies no clipboard
// data. Emits 'changed' whenever the counter moves, so the clipboard engine
// only pays for reading contents when something was actually copied.
//
// Emits:
//   'changed'  the pasteboard was mutated since the last tick
//   'failed'   helper missing, crashed, or exited — caller should fall back

const { EventEmitter } = require('events');
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

// Same packaging story as fn-watcher: unpacked from app.asar into bin/.
const BINARY = path
  .join(__dirname, '..', 'bin', 'wisprflow-clipboard-injector-pasteboard-watcher')
  .replace('app.asar', 'app.asar.unpacked');

class PasteboardWatcher extends EventEmitter {
  constructor() {
    super();
    this.proc = null;
  }

  available() {
    return fs.existsSync(BINARY);
  }

  start() {
    if (this.proc) return true;
    if (!this.available()) return false;

    // stdin is piped (not ignored) on purpose: the helper exits on stdin EOF,
    // so it dies with us even if we never get to kill it.
    this.proc = spawn(BINARY, [], { stdio: ['pipe', 'pipe', 'ignore'] });

    let buf = '';
    this.proc.stdout.on('data', (chunk) => {
      buf += chunk.toString();
      let idx;
      while ((idx = buf.indexOf('\n')) !== -1) {
        const line = buf.slice(0, idx).trim();
        buf = buf.slice(idx + 1);
        if (line === 'changed') this.emit('changed');
        // 'ready' and anything else: ignored
      }
    });

    this.proc.on('error', () => this._died());
    this.proc.on('exit', () => this._died());
    return true;
  }

  _died() {
    this.proc = null;
    this.emit('failed');
  }

  stop() {
    if (!this.proc) return;
    const p = this.proc;
    this.proc = null; // clear first so the 'exit' handler doesn't emit 'failed'
    p.removeAllListeners('exit');
    p.removeAllListeners('error');
    try { p.kill(); } catch { /* ignore */ }
  }
}

module.exports = { PasteboardWatcher };
