const { test } = require('node:test');
const assert = require('node:assert');
const { EventEmitter } = require('node:events');
const { SessionTriggers } = require('../src/session-triggers');
const { Session } = require('../src/session');
const { ReferenceQueue } = require('../src/reference-queue');

function makeRig() {
  const queue = new ReferenceQueue();
  const session = new Session({
    queue,
    detector: { check: (c) => (c.text && c.text.includes('inserted link') ? { text: c.text } : null) },
    replacer: { parse: (text, refs) => ({ segments: [], count: refs.length }) },
    paster: { paste: () => {} },
    getSettings: () => ({ holdThresholdMs: 350 }),
    isWisprRunning: async () => true,
  });
  const keyListener = new EventEmitter();
  keyListener.setHotkeys = () => {};
  const triggers = new SessionTriggers({
    keyListener,
    session,
    getSettings: () => ({ triggerSource: 'auto', hotkeySource: 'wispr' }),
    notify: () => {},
    onChange: () => {},
  });
  triggers.mode = 'log'; // drive statuses directly; no disk involved
  const feed = (...statuses) => statuses.forEach((s) => triggers._onDictationStatus(s));
  return { session, queue, triggers, feed };
}

test('normal dictation cycle: collecting then armed', () => {
  const { session, feed } = makeRig();
  feed('initializing', 'listening');
  assert.equal(session.active, true);
  assert.equal(session.armed, false);
  feed('stopping', 'processing');
  assert.equal(session.armed, true);
  session._clearArm();
});

test('back-to-back dictations each get a fresh session (zombie-chain regression)', () => {
  const { session, queue, feed } = makeRig();
  // Dictation 1: empty speech — no transcription ever arrives, session
  // stays armed. This used to block every following dictation, and each
  // one's 'stopping' refreshed the zombie's timer.
  feed('initializing', 'listening', 'stopping', 'processing');
  assert.equal(session.armed, true);

  // Dictation 2 begins 2s later — must start fresh and show as collecting.
  feed('initializing', 'listening');
  assert.equal(session.active, true);
  assert.equal(session.armed, false, 'new dictation must not inherit the stale armed state');
  assert.equal(queue.size(), 0);

  // And its own stop arms the NEW session.
  feed('stopping');
  assert.equal(session.armed, true);
  session._clearArm();
});

test('statuses batched into one poll chunk still land correctly', () => {
  const { session, feed } = makeRig();
  feed('initializing', 'listening', 'stopping', 'processing', 'idle');
  assert.equal(session.active, true);
  assert.equal(session.armed, true, 'short dictation read in a single chunk must end armed');
  session._clearArm();
});

test('cancelled dictation ends the session immediately', () => {
  const { session, feed } = makeRig();
  feed('initializing', 'listening');
  assert.equal(session.active, true);
  feed('dismissed');
  assert.equal(session.active, false);
  // Stray dismissed after idle (Wispr UI dismissal) is a no-op.
  feed('dismissed');
  assert.equal(session.active, false);
});

test('missed initializing: listening alone starts, and rescues a stale armed session', () => {
  const { session, feed } = makeRig();
  feed('listening');
  assert.equal(session.active, true);
  feed('stopping');
  assert.equal(session.armed, true);
  feed('listening');
  assert.equal(session.armed, false, 'listening on an armed session restarts it');
  assert.equal(session.active, true);
  session._end();
});

test('statuses are ignored outside log mode', () => {
  const { session, triggers, feed } = makeRig();
  triggers.mode = 'hotkeys';
  feed('initializing', 'listening');
  assert.equal(session.active, false);
});
