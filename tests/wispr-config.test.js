const { test } = require('node:test');
const assert = require('node:assert');
const { UiohookKey } = require('uiohook-napi');
const { parseCombo, extractDictationBindings } = require('../src/wispr-config');

test('bare Fn combo is flagged for the fn-watcher', () => {
  const b = parseCombo('63');
  assert.equal(b.fnOnly, true);
  assert.equal(b.keycode, null);
});

test('⌥ Space (49+58) maps to uiohook Space with alt', () => {
  const b = parseCombo('49+58');
  assert.equal(b.keycode, UiohookKey.Space);
  assert.equal(b.alt, true);
  assert.equal(b.meta, false);
  assert.equal(b.fnOnly, undefined);
  assert.equal(b.label, '⌥ Space');
});

test('⌘⌃V (55+59+9) maps main key V with meta+ctrl', () => {
  const b = parseCombo('55+59+9');
  assert.equal(b.keycode, UiohookKey.V);
  assert.equal(b.meta, true);
  assert.equal(b.ctrl, true);
  assert.equal(b.shift, false);
});

test('modifier-only combo matches the modifier key itself', () => {
  const b = parseCombo('59'); // plain Control
  assert.equal(b.keycode, UiohookKey.Ctrl);
  assert.equal(b.ctrl, true);
});

test('Fn+key combos are unsupported (uiohook cannot see Fn)', () => {
  assert.equal(parseCombo('59+63'), null);
});

test('unknown keycodes and junk are rejected', () => {
  assert.equal(parseCombo('999'), null);
  assert.equal(parseCombo('banana'), null);
  assert.equal(parseCombo(''), null, "empty combo must not bind key A via Number('') === 0");
  assert.equal(parseCombo('49+'), null);
});

test('extractDictationBindings keeps only ptt/popo actions', () => {
  const config = {
    prefs: {
      user: {
        shortcuts: {
          '53': 'dismiss',
          '63': 'ptt',
          '59+63': 'lens',
          '49+58': 'popo',
          '55+59+9': 'paste_last_text',
        },
      },
    },
  };
  const out = extractDictationBindings(config);
  assert.deepEqual(out.map((b) => b.action).sort(), ['popo', 'ptt']);
  const ptt = out.find((b) => b.action === 'ptt');
  const popo = out.find((b) => b.action === 'popo');
  assert.equal(ptt.binding.fnOnly, true);
  assert.equal(popo.binding.keycode, UiohookKey.Space);
});

test('missing shortcuts section yields empty list', () => {
  assert.deepEqual(extractDictationBindings({}), []);
  assert.deepEqual(extractDictationBindings({ prefs: { user: {} } }), []);
});
