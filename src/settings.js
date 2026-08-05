const { app } = require('electron');
const fs = require('fs');
const path = require('path');

// Hotkey shape: { keycode: number|null, alt: bool, ctrl: bool, meta: bool, shift: bool, label: string }
// keycode=null means unbound.

const PASTE_MODES = Object.freeze(['segmented', 'batch']);
const PASTE_DELAY_OPTIONS = Object.freeze([50, 100, 150, 200, 300, 500]);
// A press shorter than this is a hands-free tap; longer is push-to-talk.
// Should roughly match Wispr Flow's own tap/hold cutoff.
const HOLD_THRESHOLD_OPTIONS = Object.freeze([200, 300, 350, 500, 700]);

// Matches the old hardcoded regex `/(?:inserted|embedded|insert|embed)\s+(?:links?|images?)/i`.
const DEFAULT_TRIGGERS = Object.freeze([
  'insert link', 'insert links', 'insert image', 'insert images',
  'embed link', 'embed links', 'embed image', 'embed images',
  'inserted link', 'inserted links', 'inserted image', 'inserted images',
  'embedded link', 'embedded links', 'embedded image', 'embedded images',
]);

const HOTKEY_SOURCES = Object.freeze(['wispr', 'manual']);
const TRIGGER_SOURCES = Object.freeze(['auto', 'hotkeys']);

const DEFAULTS = Object.freeze({
  // 'auto' = drive sessions from Wispr Flow's own log (exact recording
  // state) when available, falling back to hotkeys; 'hotkeys' = always
  // infer sessions from key presses.
  triggerSource: 'auto',
  // 'wispr' = read Wispr Flow's own config and adopt its dictation hotkeys;
  // 'manual' = use the recorded `hotkey` below.
  hotkeySource: 'wispr',
  hotkey: Object.freeze({ keycode: 57, alt: true, ctrl: false, meta: false, shift: false, label: '⌥ Space' }),
  holdThresholdMs: 350,
  pasteMode: 'segmented',
  pasteDelayMs: 250,
  triggers: DEFAULT_TRIGGERS,
  onboardingShown: false,
  loginItemRegistered: false,
});

// Pre-0.2 settings had separate `hold` and `toggle` bindings. Fold them into
// the single hotkey: prefer whichever was actually bound (hold wins).
// keycode 0 is VC_UNDEFINED — the artifact of trying to record a key uiohook
// can't see (Fn) — so treat it as unbound.
function bound(h) {
  return h && h.keycode != null && h.keycode !== 0;
}

function migrateHotkey(parsed) {
  if (bound(parsed.hotkey)) return parsed.hotkey;
  if (bound(parsed.hold)) return parsed.hold;
  if (bound(parsed.toggle)) return parsed.toggle;
  return DEFAULTS.hotkey;
}

function filePath() {
  return path.join(app.getPath('userData'), 'settings.json');
}

function load() {
  try {
    const raw = fs.readFileSync(filePath(), 'utf8');
    const parsed = JSON.parse(raw);
    const pasteMode = PASTE_MODES.includes(parsed.pasteMode) ? parsed.pasteMode : DEFAULTS.pasteMode;
    const pasteDelayMs = PASTE_DELAY_OPTIONS.includes(parsed.pasteDelayMs) ? parsed.pasteDelayMs : DEFAULTS.pasteDelayMs;
    const holdThresholdMs = HOLD_THRESHOLD_OPTIONS.includes(parsed.holdThresholdMs) ? parsed.holdThresholdMs : DEFAULTS.holdThresholdMs;
    const triggers = Array.isArray(parsed.triggers)
      ? Object.freeze(normalizeTriggers(parsed.triggers))
      : DEFAULTS.triggers;
    return Object.freeze({
      triggerSource: TRIGGER_SOURCES.includes(parsed.triggerSource) ? parsed.triggerSource : DEFAULTS.triggerSource,
      hotkeySource: HOTKEY_SOURCES.includes(parsed.hotkeySource) ? parsed.hotkeySource : DEFAULTS.hotkeySource,
      hotkey: Object.freeze({ ...DEFAULTS.hotkey, ...migrateHotkey(parsed) }),
      holdThresholdMs,
      pasteMode,
      pasteDelayMs,
      triggers,
      onboardingShown: !!parsed.onboardingShown,
      loginItemRegistered: !!parsed.loginItemRegistered,
    });
  } catch {
    return DEFAULTS;
  }
}

function setField(settings, key, value) {
  const next = Object.freeze({ ...settings, [key]: value });
  save(next);
  return next;
}

function save(settings) {
  fs.writeFileSync(filePath(), JSON.stringify(settings, null, 2), 'utf8');
}

function setHotkey(settings, hotkey) {
  const next = Object.freeze({
    ...settings,
    hotkey: Object.freeze({ ...hotkey }),
  });
  save(next);
  return next;
}

function hotkeyLabel(h) {
  if (h.keycode == null) return '(unbound)';
  return h.label || '(recorded)';
}

// Trim, lowercase, drop empties and dupes. Triggers match case-insensitive
// downstream; storing them canonical keeps the UI deduping obvious.
function normalizeTriggers(list) {
  const seen = new Set();
  const out = [];
  for (const raw of list) {
    if (typeof raw !== 'string') continue;
    const phrase = raw.trim().toLowerCase().replace(/\s+/g, ' ');
    if (!phrase) continue;
    if (seen.has(phrase)) continue;
    seen.add(phrase);
    out.push(phrase);
  }
  return out;
}

module.exports = {
  load, save, setHotkey, setField, hotkeyLabel,
  normalizeTriggers,
  DEFAULTS, PASTE_MODES, PASTE_DELAY_OPTIONS, HOLD_THRESHOLD_OPTIONS, DEFAULT_TRIGGERS,
};
