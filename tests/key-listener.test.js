const { test } = require('node:test');
const assert = require('node:assert');
const { KeyListener } = require('../src/key-listener');

const SPACE = 57;
const ALT_SPACE = { keycode: SPACE, alt: true, ctrl: false, meta: false, shift: false, label: '⌥ Space' };

function makeListener() {
  const kl = new KeyListener();
  kl.setHotkeys([ALT_SPACE]);
  const events = [];
  kl.on('key:down', () => events.push('down'));
  kl.on('key:up', () => events.push('up'));
  return { kl, events };
}

const down = (over = {}) => ({ keycode: SPACE, altKey: true, ctrlKey: false, metaKey: false, shiftKey: false, ...over });

test('matches binding and suppresses OS auto-repeat', () => {
  const { kl, events } = makeListener();
  kl._onDown(down());
  kl._onDown(down()); // auto-repeat while held
  kl._onUp(down());
  assert.deepEqual(events, ['down', 'up']);
});

test('releasing the modifier before the main key still releases (keyup matches by keycode)', () => {
  const { kl, events } = makeListener();
  kl._onDown(down());
  kl._onUp(down({ altKey: false })); // ⌥ already released
  assert.deepEqual(events, ['down', 'up']);
});

test('keyup swallowed during paste suspension clears held state so the next press is not eaten', () => {
  const { kl, events } = makeListener();
  kl._onDown(down());
  kl.suspended = true;
  kl._onUp(down()); // release lands mid-paste: no event, but state must clear
  kl.suspended = false;
  assert.deepEqual(events, ['down']);

  kl._onDown(down()); // next real press must register, not read as auto-repeat
  kl._onUp(down());
  assert.deepEqual(events, ['down', 'down', 'up']);
});

test('non-matching modifiers do not trigger', () => {
  const { kl, events } = makeListener();
  kl._onDown(down({ altKey: false }));
  kl._onDown(down({ metaKey: true }));
  assert.deepEqual(events, []);
});
