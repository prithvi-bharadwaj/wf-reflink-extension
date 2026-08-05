// Reads Wispr Flow's own settings so WisprFlow Clipboard Injector can adopt the same hotkeys.
//
// Wispr Flow (an Electron app) keeps a plain-JSON config at
//   ~/Library/Application Support/Wispr Flow/config.json
// with shortcuts under prefs.user.shortcuts as { "<combo>": "<action>" },
// where <combo> is macOS virtual keycodes joined by "+", e.g.
//   "63"      → Fn                  (action "ptt": hold to dictate)
//   "49+58"   → ⌥ Space             (action "popo": press once / press once)
//   "55+59+9" → ⌘ ⌃ V
//
// We only care about the dictation actions. Everything else (lens, copy
// last text, …) is ignored.
//
// The Fn key needs special handling: uiohook never sees it (macOS delivers
// it only as a flagsChanged event, which libuiohook doesn't map), so an
// Fn-only combo is returned as { fnOnly: true } and session-triggers.js
// routes it to the fn-watcher helper instead of the uiohook listener.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { UiohookKey } = require('uiohook-napi');
const { buildLabel } = require('./hotkey-label');

const DICTATION_ACTIONS = Object.freeze(['ptt', 'popo']);

const FN_KVK = 63;

// macOS virtual keycode → modifier role. Left/right variants collapse to
// the same flag, matching how uiohook reports altKey/ctrlKey/… on events.
const KVK_MODIFIERS = Object.freeze({
  54: 'meta', 55: 'meta',
  56: 'shift', 60: 'shift',
  58: 'alt', 61: 'alt',
  59: 'ctrl', 62: 'ctrl',
  63: 'fn',
});

// For a combo that is *just* a modifier (e.g. dictate on plain ⌃), match the
// modifier's own uiohook keycode — uiohook synthesizes key events for these.
const KVK_MODIFIER_KEYCODES = Object.freeze({
  54: UiohookKey.MetaRight, 55: UiohookKey.Meta,
  56: UiohookKey.Shift, 60: UiohookKey.ShiftRight,
  58: UiohookKey.Alt, 61: UiohookKey.AltRight,
  59: UiohookKey.Ctrl, 62: UiohookKey.CtrlRight,
});

// macOS virtual keycode → uiohook keycode, for main (non-modifier) keys.
// Derived from libuiohook's darwin keycode_scancode_table.
const KVK_TO_UIOHOOK = Object.freeze({
  0: UiohookKey.A, 1: UiohookKey.S, 2: UiohookKey.D, 3: UiohookKey.F,
  4: UiohookKey.H, 5: UiohookKey.G, 6: UiohookKey.Z, 7: UiohookKey.X,
  8: UiohookKey.C, 9: UiohookKey.V, 11: UiohookKey.B, 12: UiohookKey.Q,
  13: UiohookKey.W, 14: UiohookKey.E, 15: UiohookKey.R, 16: UiohookKey.Y,
  17: UiohookKey.T, 18: UiohookKey['1'], 19: UiohookKey['2'], 20: UiohookKey['3'],
  21: UiohookKey['4'], 22: UiohookKey['6'], 23: UiohookKey['5'], 24: UiohookKey.Equal,
  25: UiohookKey['9'], 26: UiohookKey['7'], 27: UiohookKey.Minus, 28: UiohookKey['8'],
  29: UiohookKey['0'], 30: UiohookKey.BracketRight, 31: UiohookKey.O, 32: UiohookKey.U,
  33: UiohookKey.BracketLeft, 34: UiohookKey.I, 35: UiohookKey.P, 36: UiohookKey.Enter,
  37: UiohookKey.L, 38: UiohookKey.J, 39: UiohookKey.Quote, 40: UiohookKey.K,
  41: UiohookKey.Semicolon, 42: UiohookKey.Backslash, 43: UiohookKey.Comma,
  44: UiohookKey.Slash, 45: UiohookKey.N, 46: UiohookKey.M, 47: UiohookKey.Period,
  48: UiohookKey.Tab, 49: UiohookKey.Space, 50: UiohookKey.Backquote,
  51: UiohookKey.Backspace, 53: UiohookKey.Escape,
  65: UiohookKey.NumpadDecimal, 67: UiohookKey.NumpadMultiply, 69: UiohookKey.NumpadAdd,
  75: UiohookKey.NumpadDivide, 76: UiohookKey.NumpadEnter, 78: UiohookKey.NumpadSubtract,
  82: UiohookKey.Numpad0, 83: UiohookKey.Numpad1, 84: UiohookKey.Numpad2,
  85: UiohookKey.Numpad3, 86: UiohookKey.Numpad4, 87: UiohookKey.Numpad5,
  88: UiohookKey.Numpad6, 89: UiohookKey.Numpad7, 91: UiohookKey.Numpad8,
  92: UiohookKey.Numpad9,
  96: UiohookKey.F5, 97: UiohookKey.F6, 98: UiohookKey.F7, 99: UiohookKey.F3,
  100: UiohookKey.F8, 101: UiohookKey.F9, 103: UiohookKey.F11, 105: UiohookKey.F13,
  107: UiohookKey.F14, 109: UiohookKey.F10, 111: UiohookKey.F12, 113: UiohookKey.F15,
  114: UiohookKey.Insert, 115: UiohookKey.Home, 116: UiohookKey.PageUp,
  117: UiohookKey.Delete, 118: UiohookKey.F4, 119: UiohookKey.End,
  120: UiohookKey.F2, 121: UiohookKey.PageDown, 122: UiohookKey.F1,
  123: UiohookKey.ArrowLeft, 124: UiohookKey.ArrowRight,
  125: UiohookKey.ArrowDown, 126: UiohookKey.ArrowUp,
});

function configPath() {
  return path.join(os.homedir(), 'Library', 'Application Support', 'Wispr Flow', 'config.json');
}

// "49+58" → binding, or null if the combo can't be matched by any of our
// listeners. Returns { fnOnly: true, label } for the bare Fn key.
function parseCombo(combo) {
  const parts = String(combo).split('+').map((s) => s.trim());
  // Strictly digits — Number('') is 0, which would silently bind key A.
  if (parts.some((p) => !/^\d+$/.test(p))) return null;
  const codes = parts.map(Number);

  const modifiers = { alt: false, ctrl: false, meta: false, shift: false };
  let fn = false;
  const mainKeys = [];
  for (const code of codes) {
    const role = KVK_MODIFIERS[code];
    if (role === 'fn') fn = true;
    else if (role) modifiers[role] = true;
    else mainKeys.push(code);
  }

  if (fn) {
    // Fn is invisible to uiohook; only the bare Fn key is supported, via the
    // fn-watcher helper. Fn+<key> combos can't be matched at all.
    if (codes.length !== 1) return null;
    return { fnOnly: true, keycode: null, ...modifiers, label: 'Fn (Globe)' };
  }

  if (mainKeys.length > 1) return null;

  let keycode;
  if (mainKeys.length === 1) {
    keycode = KVK_TO_UIOHOOK[mainKeys[0]];
    if (keycode == null) return null;
  } else {
    // Modifier-only combo: match the (last) modifier's own keycode.
    const modCode = codes[codes.length - 1];
    keycode = KVK_MODIFIER_KEYCODES[modCode];
    if (keycode == null) return null;
  }

  const hotkey = { keycode, ...modifiers };
  hotkey.label = buildLabel(hotkey);
  return hotkey;
}

// Pull the dictation bindings out of a parsed config object.
function extractDictationBindings(config) {
  const shortcuts = config?.prefs?.user?.shortcuts;
  if (!shortcuts || typeof shortcuts !== 'object') return [];
  const bindings = [];
  for (const [combo, action] of Object.entries(shortcuts)) {
    if (!DICTATION_ACTIONS.includes(action)) continue;
    const parsed = parseCombo(combo);
    bindings.push({ action, combo, binding: parsed });
  }
  return bindings;
}

// Read + parse from disk. Never throws.
function readDictationBindings() {
  try {
    const raw = fs.readFileSync(configPath(), 'utf8');
    const bindings = extractDictationBindings(JSON.parse(raw));
    return { ok: true, bindings };
  } catch (err) {
    return { ok: false, bindings: [], error: err.message };
  }
}

module.exports = { configPath, parseCombo, extractDictationBindings, readDictationBindings };
