const { test } = require('node:test');
const assert = require('node:assert');
const { Session } = require('../src/session');
const { ReferenceQueue } = require('../src/reference-queue');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Threshold is tiny so "hold" tests stay fast.
const HOLD_MS = 40;

function makeSession({ wisprRunning = true } = {}) {
  const queue = new ReferenceQueue();
  const pastes = [];
  const session = new Session({
    queue,
    detector: {
      // Fake transcription detector: matches anything containing "inserted link".
      check: (content) => (content.text && content.text.includes('inserted link') ? { text: content.text } : null),
    },
    replacer: {
      parse: (text, refs) => ({ segments: [{ type: 'text', content: text }], count: refs.length }),
    },
    paster: { paste: (args) => pastes.push(args) },
    getSettings: () => ({ holdThresholdMs: HOLD_MS, pasteMode: 'segmented', pasteDelayMs: 0 }),
    isWisprRunning: async () => wisprRunning,
  });
  return { session, queue, pastes };
}

test('quick tap starts hands-free collecting; next press arms', async () => {
  const { session } = makeSession();
  await session.keyDown();
  session.keyUp(); // released well under HOLD_MS
  assert.equal(session.active, true);
  assert.equal(session.armed, false);

  await session.keyDown(); // stop tap
  assert.equal(session.armed, true);
  session.keyUp(); // release of the stop tap must not restart anything
  assert.equal(session.armed, true);
  session._clearArm();
});

test('press-and-hold arms on release', async () => {
  const { session } = makeSession();
  await session.keyDown();
  await sleep(HOLD_MS + 20);
  session.keyUp();
  assert.equal(session.active, true);
  assert.equal(session.armed, true);
  session._clearArm();
});

test('does nothing when Wispr is not running', async () => {
  const { session } = makeSession({ wisprRunning: false });
  await session.keyDown();
  session.keyUp();
  assert.equal(session.active, false);
});

test('key down while armed restarts a fresh session', async () => {
  const { session, queue } = makeSession();
  await session.keyDown();
  queue.push({ type: 'text', text: 'stale ref' });
  await sleep(HOLD_MS + 20);
  session.keyUp();
  assert.equal(session.armed, true);

  await session.keyDown(); // new dictation before the old one resolved
  assert.equal(session.active, true);
  assert.equal(session.armed, false);
  assert.equal(queue.size(), 0);
  session._end();
});

test('armed + non-matching transcription with empty queue ends the session', async () => {
  const { session } = makeSession();
  await session.keyDown();
  await sleep(HOLD_MS + 20);
  session.keyUp();
  session.handleClipboardChange({ type: 'text', text: 'no triggers here' });
  assert.equal(session.active, false);
});

test('armed + non-matching change with refs queued keeps waiting for the transcription', async () => {
  const { session, queue, pastes } = makeSession();
  await session.keyDown();
  session.handleClipboardChange({ type: 'text', text: 'https://example.com' });
  assert.equal(queue.size(), 1);
  await session.keyDown(); // hands-free stop tap → armed

  session.handleClipboardChange({ type: 'text', text: 'stray copy' });
  assert.equal(session.active, true, 'stray copy must not end an armed session with refs');

  session.handleClipboardChange({ type: 'text', text: 'check out inserted link' });
  assert.equal(pastes.length, 1);
  assert.equal(session.active, false);
});
