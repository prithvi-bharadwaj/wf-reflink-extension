// Watches the Fn (Globe) key via the compiled Swift helper, because uiohook
// cannot see Fn at all (macOS reports it only as a flagsChanged event).
//
// Emits the same events as KeyListener so main.js can treat both sources
// identically:
//   'key:down' / 'key:up'

const { EventEmitter } = require('events');
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

// In the packaged app this file lives inside app.asar, but a child process
// can only be spawned from a real file — the packager unpacks bin/ alongside
// the archive (--asar.unpackDir=bin). No-op in dev.
const BINARY = path
  .join(__dirname, '..', 'bin', 'reflink-fn-watcher')
  .replace('app.asar', 'app.asar.unpacked');

class FnWatcher extends EventEmitter {
  constructor() {
    super();
    this.proc = null;
    this.ready = false;
    this.failed = false;
  }

  available() {
    return fs.existsSync(BINARY);
  }

  start() {
    if (this.proc) return true;
    if (!this.available()) { this.failed = true; return false; }

    this.failed = false;
    this.proc = spawn(BINARY, [], { stdio: ['ignore', 'pipe', 'pipe'] });

    let buf = '';
    this.proc.stdout.on('data', (chunk) => {
      buf += chunk.toString();
      let idx;
      while ((idx = buf.indexOf('\n')) !== -1) {
        const line = buf.slice(0, idx).trim();
        buf = buf.slice(idx + 1);
        if (line === 'down') this.emit('key:down');
        else if (line === 'up') this.emit('key:up');
        else if (line === 'ready') { this.ready = true; this.emit('ready'); }
      }
    });

    this.proc.on('error', () => this._died());
    this.proc.on('exit', () => this._died());
    return true;
  }

  _died() {
    // "tap-failed" exit (no Accessibility) or crash. Don't respawn-loop;
    // main.js re-calls start() whenever hotkeys are re-applied.
    this.proc = null;
    this.ready = false;
    this.failed = true;
    this.emit('failed');
  }

  stop() {
    if (!this.proc) return;
    const p = this.proc;
    this.proc = null; // clear first so the 'exit' handler doesn't flag failure
    p.removeAllListeners('exit');
    p.removeAllListeners('error');
    try { p.kill(); } catch { /* ignore */ }
    this.ready = false;
  }
}

module.exports = { FnWatcher, BINARY };
