const { app, Tray, Menu, Notification, shell } = require('electron');
const fs = require('fs');
const { ClipboardEngine } = require('./clipboard-engine');
const { ReferenceQueue } = require('./reference-queue');
const { TranscriptionDetector } = require('./transcription-detector');
const { ReferenceReplacer } = require('./reference-replacer');
const { Paster } = require('./paster');
const { KeyListener } = require('./key-listener');
const { Session } = require('./session');
const { recordHotkey } = require('./recorder-window');
const { openOnboarding } = require('./onboarding-window');
const { openTriggerManager } = require('./trigger-window');
const counterWindow = require('./counter-window');
const wispr = require('./wispr-process');
const wisprConfig = require('./wispr-config');
const { FnWatcher } = require('./fn-watcher');
const settingsStore = require('./settings');
const { makeIdleIcon, makeActiveIcon, makeWaitingFrames } = require('./icons');

let tray = null;
let engine = null;
let queue = null;
let detector = null;
let replacer = null;
let paster = null;
let keyListener = null;
let session = null;
let settings = settingsStore.DEFAULTS;
let idleIcon = null;
let activeIcon = null;
let waitingFrames = [];
let waitingTimer = null;
let waitingFrameIdx = 0;
let wisprRunning = false;
let wisprPollTimer = null;
let fnWatcher = null;
// What the listener layer is actually matching right now, for the tray menu.
let hotkeyStatus = { source: 'manual', labels: [], signature: '' };
let syncFailureNotified = false;
let fnFailureNotified = false;

app.dock?.hide();
// Auto-start at login so RefLink is always up when Wispr Flow is. Only from
// the packaged .app — in dev this would register the bare Electron binary.
if (app.isPackaged) {
  app.setLoginItemSettings({ openAtLogin: true, openAsHidden: true });
}

app.whenReady().then(() => {
  settings = settingsStore.load();

  queue = new ReferenceQueue();
  detector = new TranscriptionDetector(settings.triggers);
  replacer = new ReferenceReplacer(settings.triggers);
  paster = new Paster({ replacer });

  engine = new ClipboardEngine({
    intervalMs: 100,
    onClipboardChange: (content) => session.handleClipboardChange(content),
  });
  paster.engine = engine;

  keyListener = new KeyListener();
  paster.keyListener = keyListener;

  session = new Session({
    queue,
    detector,
    replacer,
    paster,
    getSettings: () => settings,
    onStateChange: updateTray,
    onSessionStart: () => engine.resync(),
  });

  keyListener.on('key:down', () => session.keyDown());
  keyListener.on('key:up', () => session.keyUp());
  applyHotkeys();

  createTray();
  engine.start();
  keyListener.start();

  pollWispr();
  wisprPollTimer = setInterval(pollWispr, 1500);

  // Wispr rewrites its config on any settings change; re-sync our bindings
  // when that happens. applyHotkeys() no-ops unless the shortcuts changed.
  fs.watchFile(wisprConfig.configPath(), { interval: 2000 }, () => applyHotkeys());

  if (!settings.onboardingShown) {
    runOnboarding(true);
  } else if (!keyListener.started) {
    notify('RefLink', 'Needs Accessibility permission. Open menu → Grant access.');
  }
});

// Point the listener layer at the right bindings for the current source.
// 'wispr' reads Wispr Flow's config; anything it can't parse (or a missing
// config) falls back to the manually recorded hotkey.
function applyHotkeys(force = false) {
  let next = null;

  if (settings.hotkeySource === 'wispr') {
    const { ok, bindings } = wisprConfig.readDictationBindings();
    const usable = bindings.filter((b) => b.binding);
    if (ok && usable.length > 0) {
      next = {
        source: 'wispr',
        uiohook: usable.filter((b) => !b.binding.fnOnly).map((b) => b.binding),
        needsFn: usable.some((b) => b.binding.fnOnly),
        labels: usable.map((b) => b.binding.label),
        unsupported: bindings.filter((b) => !b.binding).map((b) => b.combo),
      };
    } else if (!syncFailureNotified) {
      syncFailureNotified = true;
      notify('RefLink', 'Could not read Wispr Flow hotkeys — using the manual hotkey instead.');
    }
  }

  if (!next) {
    next = {
      source: 'manual',
      uiohook: [settings.hotkey],
      needsFn: false,
      labels: [settingsStore.hotkeyLabel(settings.hotkey)],
      unsupported: [],
    };
  }

  const signature = JSON.stringify([next.source, next.uiohook, next.needsFn]);
  if (!force && signature === hotkeyStatus.signature) return;

  keyListener.setHotkeys(next.uiohook);
  if (next.needsFn) startFnWatcher();
  else fnWatcher?.stop();
  hotkeyStatus = { source: next.source, labels: next.labels, signature };
  if (next.unsupported.length > 0) {
    notify('RefLink', `Some Wispr Flow shortcuts use keys RefLink can't watch (Fn combos) — skipped: ${next.unsupported.join(', ')}`);
  }
  updateTray();
}

function startFnWatcher() {
  if (!fnWatcher) {
    fnWatcher = new FnWatcher();
    // The Fn key and the uiohook keys drive the same session; guard against
    // firing while we're synthesizing pastes or recording a hotkey.
    fnWatcher.on('key:down', () => { if (!keyListener.suspended && !keyListener.recording) session.keyDown(); });
    fnWatcher.on('key:up', () => { if (!keyListener.suspended && !keyListener.recording) session.keyUp(); });
    fnWatcher.on('failed', () => {
      if (fnFailureNotified) return;
      fnFailureNotified = true;
      notify('RefLink', 'Fn-key helper failed to start — check Accessibility permission, or record a manual hotkey.');
    });
  }
  fnWatcher.start();
}

function runOnboarding(markShown) {
  openOnboarding({
    keyListener,
    tray,
    getSettings: () => settings,
    onHotkeySet: (hotkey) => {
      settings = settingsStore.setHotkey(settings, hotkey);
      settings = settingsStore.setField(settings, 'hotkeySource', 'manual');
      applyHotkeys(true);
    },
    onAccessibilityChange: () => updateTray(),
  }).then(() => {
    if (markShown && !settings.onboardingShown) {
      settings = settingsStore.setField(settings, 'onboardingShown', true);
    }
    updateTray();
  });
}

function createTray() {
  idleIcon = makeIdleIcon();
  activeIcon = makeActiveIcon();
  waitingFrames = makeWaitingFrames();
  tray = new Tray(idleIcon);
  updateTray();
}

function startWaitingAnim() {
  if (waitingTimer) return;
  waitingFrameIdx = 0;
  waitingTimer = setInterval(() => {
    waitingFrameIdx = (waitingFrameIdx + 1) % waitingFrames.length;
    tray?.setImage(waitingFrames[waitingFrameIdx]);
  }, 180);
}

function stopWaitingAnim() {
  if (!waitingTimer) return;
  clearInterval(waitingTimer);
  waitingTimer = null;
}

function updateTray() {
  if (!tray) return;
  const refs = queue ? queue.getAll() : [];
  const texts = refs.filter((r) => r.type === 'text').length;
  const imgs = refs.filter((r) => r.type === 'image').length;
  const active = session?.active;

  if (!active) {
    stopWaitingAnim();
    tray.setImage(idleIcon);
  } else if (refs.length === 0) {
    startWaitingAnim();
  } else {
    stopWaitingAnim();
    tray.setImage(activeIcon);
  }
  tray.setTitle('');

  counterWindow.update({ texts, imgs, visible: !!active && wisprRunning });

  const started = keyListener?.started;
  const armed = session?.armed;
  const status = !started
    ? 'Needs Accessibility permission'
    : !active
      ? 'Waiting for Wispr Flow'
      : armed
        ? `Armed — waiting for transcription  |  ${texts} text  ${imgs} img`
        : `Collecting  |  ${texts} text  ${imgs} img`;
  const items = [
    { label: status, enabled: false },
    { type: 'separator' },
  ];

  if (!started) {
    items.push(
      { label: 'Grant Accessibility access…', click: openAccessibilitySettings },
      { label: 'Retry after granting', click: retryKeyListener },
      { type: 'separator' }
    );
  }

  const hotkeySummary = hotkeyStatus.labels.join(' · ') || '(none)';
  items.push(
    {
      label: hotkeyStatus.source === 'wispr'
        ? `Hotkeys: ${hotkeySummary} — synced from Wispr Flow`
        : `Hotkey: ${hotkeySummary}  (manual)`,
      enabled: false,
    },
    { label: 'Hotkey source', submenu: buildHotkeySourceSubmenu(started) },
    { label: `Tap vs hold cutoff: ${settings.holdThresholdMs}ms`, submenu: buildHoldThresholdSubmenu() },
    { type: 'separator' },
    { label: 'Paste mode', submenu: buildPasteModeSubmenu() },
    { label: `Paste delay: ${settings.pasteDelayMs}ms`, submenu: buildPasteDelaySubmenu() },
    { label: `Trigger phrases (${settings.triggers.length})…`, click: openTriggerEditor },
    { label: 'Reset triggers to defaults', click: resetTriggers },
    { type: 'separator' },
    { label: 'Clear queue', click: () => { queue.clear(); updateTray(); } },
    { type: 'separator' },
    { label: 'Welcome tour…', click: () => runOnboarding(false) },
  );

  if (app.isPackaged) {
    items.push({
      label: 'Start at login',
      type: 'checkbox',
      checked: app.getLoginItemSettings().openAtLogin,
      click: (item) => {
        app.setLoginItemSettings({ openAtLogin: item.checked, openAsHidden: true });
        updateTray();
      },
    });
  }

  items.push({ label: 'Quit', click: () => app.quit() });

  tray.setContextMenu(Menu.buildFromTemplate(items));
}

function buildPasteModeSubmenu() {
  const modes = [
    { value: 'segmented', label: 'Segmented (inline text + images)' },
    { value: 'batch', label: 'Batch (text first, images at end)' },
  ];
  return modes.map((m) => ({
    label: m.label,
    type: 'radio',
    checked: settings.pasteMode === m.value,
    click: () => setSetting('pasteMode', m.value),
  }));
}

function buildPasteDelaySubmenu() {
  return settingsStore.PASTE_DELAY_OPTIONS.map((ms) => ({
    label: `${ms}ms`,
    type: 'radio',
    checked: settings.pasteDelayMs === ms,
    click: () => setSetting('pasteDelayMs', ms),
  }));
}

function buildHotkeySourceSubmenu(started) {
  return [
    {
      label: 'Sync with Wispr Flow (automatic)',
      type: 'radio',
      checked: settings.hotkeySource === 'wispr',
      click: () => { setSetting('hotkeySource', 'wispr'); syncFailureNotified = false; applyHotkeys(true); },
    },
    {
      label: `Manual: ${settingsStore.hotkeyLabel(settings.hotkey)}`,
      type: 'radio',
      checked: settings.hotkeySource === 'manual',
      click: () => { setSetting('hotkeySource', 'manual'); applyHotkeys(true); },
    },
    { type: 'separator' },
    { label: 'Record manual hotkey…', click: changeHotkey, enabled: !!started },
    { label: 'Re-sync from Wispr Flow now', click: () => { syncFailureNotified = false; applyHotkeys(true); } },
  ];
}

function buildHoldThresholdSubmenu() {
  return settingsStore.HOLD_THRESHOLD_OPTIONS.map((ms) => ({
    label: `${ms}ms — ${ms <= 300 ? 'short' : ms <= 350 ? 'default' : 'long'} press counts as hold`,
    type: 'radio',
    checked: settings.holdThresholdMs === ms,
    click: () => setSetting('holdThresholdMs', ms),
  }));
}

function setSetting(key, value) {
  settings = settingsStore.setField(settings, key, value);
  updateTray();
}

function openTriggerEditor() {
  openTriggerManager({
    initialTriggers: [...settings.triggers],
    onUpdate: (triggers) => {
      const normalized = Object.freeze(settingsStore.normalizeTriggers(triggers));
      settings = settingsStore.setField(settings, 'triggers', normalized);
      detector.setTriggers(normalized);
      replacer.setTriggers(normalized);
      updateTray();
    },
  });
}

function resetTriggers() {
  const normalized = settingsStore.DEFAULT_TRIGGERS;
  settings = settingsStore.setField(settings, 'triggers', normalized);
  detector.setTriggers(normalized);
  replacer.setTriggers(normalized);
  updateTray();
  notify('RefLink', 'Triggers reset to defaults.');
}

function openAccessibilitySettings() {
  shell.openExternal('x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility');
}

function retryKeyListener() {
  const ok = keyListener.start();
  if (ok) notify('RefLink', 'Listening for hotkeys.');
  else notify('RefLink', 'Still no access. Toggle RefLink in System Settings.');
  updateTray();
}

async function changeHotkey() {
  const result = await recordHotkey({ keyListener });
  if (!result) return;
  settings = settingsStore.setHotkey(settings, result);
  settings = settingsStore.setField(settings, 'hotkeySource', 'manual');
  applyHotkeys(true);
  notify('RefLink', `Hotkey set to ${result.label} — tap or hold, like Wispr Flow`);
}

function notify(title, body) {
  new Notification({ title, body, silent: true }).show();
}

async function pollWispr() {
  try {
    const now = await wispr.isRunning();
    if (now !== wisprRunning) {
      wisprRunning = now;
      updateTray();
    }
  } catch (_) { /* ignore transient ps errors */ }
}

app.on('will-quit', () => {
  stopWaitingAnim();
  keyListener?.stop();
  fnWatcher?.stop();
  engine?.stop();
  counterWindow.destroy();
  if (wisprPollTimer) clearInterval(wisprPollTimer);
  fs.unwatchFile(wisprConfig.configPath());
});

app.on('window-all-closed', (e) => e.preventDefault());
