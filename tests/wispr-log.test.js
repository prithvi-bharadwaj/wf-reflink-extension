const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { WisprLogWatcher, extractStatuses } = require('../src/wispr-log');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const LINE = (status) =>
  `[2026-08-04 20:34:09.107] [info]  updateDictationStatus: ${status} { customAttributes: { uuid: 'x' } }\n`;

test('extractStatuses pulls every status in order', () => {
  const blob = LINE('initializing') + '[2026-08-04] [info] unrelated line\n' + LINE('listening') + LINE('stopping');
  assert.deepEqual(extractStatuses(blob), ['initializing', 'listening', 'stopping']);
});

test('watcher starts at EOF, emits appended statuses, survives rotation', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'reflink-log-'));
  const logPath = path.join(dir, 'main.log');
  fs.writeFileSync(logPath, LINE('listening')); // history — must NOT be replayed

  const watcher = new WisprLogWatcher({ logPath, pollMs: 25 });
  const seen = [];
  watcher.on('status', (s) => seen.push(s));
  assert.equal(watcher.start(), true);

  await sleep(60);
  assert.deepEqual(seen, [], 'history before start must not replay');

  // Append in two writes, the second split mid-line to exercise buffering.
  fs.appendFileSync(logPath, LINE('listening'));
  const stopLine = LINE('stopping');
  fs.appendFileSync(logPath, stopLine.slice(0, 30));
  await sleep(60);
  fs.appendFileSync(logPath, stopLine.slice(30));
  await sleep(60);
  assert.deepEqual(seen, ['listening', 'stopping']);

  // Rotate: rename away, write a fresh file — watcher should pick it up
  // from the top.
  fs.renameSync(logPath, path.join(dir, 'main.old.log'));
  fs.writeFileSync(logPath, LINE('dismissed'));
  await sleep(80);
  assert.deepEqual(seen, ['listening', 'stopping', 'dismissed']);

  watcher.stop();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('start() fails cleanly when the log is missing', () => {
  const watcher = new WisprLogWatcher({ logPath: '/nonexistent/nope.log' });
  assert.equal(watcher.available(), false);
  assert.equal(watcher.start(), false);
});
