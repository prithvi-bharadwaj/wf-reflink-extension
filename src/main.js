const { app, Tray, Menu, Notification, shell } = require('electron');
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
const { SessionTriggers } = require('./session-triggers');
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
let triggers = null;

app.dock?.hide();

app.whenReady().then(() => {
  settings = settingsStore.load();

  // Auto-register as a login item on FIRST packaged launch only, so the
  // tray's "Start at login" toggle actually sticks when turned off. Dev runs
  // never register (that would pin the bare Electron binary to login).
  if (app.isPackaged && !settings.loginItemRegistered) {
    app.setLoginItemSettings({ openAtLogin: true, openAsHidden: true });
    settings = settingsStore.setField(settings, 'loginItemRegistered', true);
  }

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

  triggers = new SessionTriggers({
    keyListener,
    session,
    getSettings: () => settings,
    notify,
    onChange: updateTray,
  });
  triggers.start();

  createTray();
  engine.start();
  keyListener.start();

  pollWispr();
  wisprPollTimer = setInterval(pollWispr, 1500);

  if (!settings.onboardingShown) {
    runOnboarding(true);
  } else if (!keyListener.started) {
    notify('WisprFlow Clipboard Injector', 'Needs Accessibility permission. Open menu → Grant access.');
  }
});

let onboardingOpen = false;

function runOnboarding(markShown) {
  if (onboardingOpen) return;
  onboardingOpen = true;
  openOnboarding({
    keyListener,
    tray,
    getSettings: () => settings,
    onHotkeySet: (hotkey) => {
      settings = settingsStore.setHotkey(settings, hotkey);
      settings = settingsStore.setField(settings, 'hotkeySource', 'manual');
      triggers.apply(true);
    },
    onAccessibilityChange: () => updateTray(),
  }).then(() => {
    onboardingOpen = false;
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

  // Hide the pill the moment recording stops (armed = waiting for the
  // transcription) — lingering there was pure noise.
  counterWindow.update({ texts, imgs, visible: !!active && !session.armed && wisprRunning });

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

  const trig = triggers ? triggers.status() : { mode: 'hotkeys', source: 'manual', labels: [] };
  const trigSummary = trig.mode === 'log'
    ? 'Trigger: Wispr Flow app events (auto)'
    : trig.source === 'wispr'
      ? `Trigger: hotkeys ${trig.labels.join(' · ')} — synced from Wispr Flow`
      : `Trigger: hotkey ${trig.labels.join(' · ') || '(none)'}  (manual)`;
  items.push(
    { label: trigSummary, enabled: false },
    { label: 'Session trigger', submenu: buildTriggerSourceSubmenu() },
    { label: 'Hotkey source (fallback)', submenu: buildHotkeySourceSubmenu(started) },
    { label: `Tap vs hold cutoff (hotkey fallback): ${settings.holdThresholdMs}ms`, submenu: buildHoldThresholdSubmenu() },
    { type: 'separator' },
    { label: 'Paste mode', submenu: buildPasteModeSubmenu() },
    { label: `Paste delay: ${settings.pasteDelayMs}ms`, submenu: buildPasteDelaySubmenu() },
    { label: `Trigger phrases (${settings.triggers.length})…`, click: openTriggerEditor },
    { label: 'Reset triggers to defaults', click: resetTriggers },
    { type: 'separator' },
    { label: 'Clear queue', click: () => { queue.clear(); updateTray(); } },
    { type: 'separator' },
    { label: 'Replay onboarding…', click: () => runOnboarding(false) },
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

function buildTriggerSourceSubmenu() {
  return [
    {
      label: 'Follow Wispr Flow app events (recommended)',
      type: 'radio',
      checked: settings.triggerSource !== 'hotkeys',
      click: () => { setSetting('triggerSource', 'auto'); triggers.apply(true); },
    },
    {
      label: 'Hotkeys only',
      type: 'radio',
      checked: settings.triggerSource === 'hotkeys',
      click: () => { setSetting('triggerSource', 'hotkeys'); triggers.apply(true); },
    },
  ];
}

function buildHotkeySourceSubmenu(started) {
  return [
    {
      label: 'Sync with Wispr Flow (automatic)',
      type: 'radio',
      checked: settings.hotkeySource === 'wispr',
      click: () => { setSetting('hotkeySource', 'wispr'); triggers.resetNotices(); triggers.apply(true); },
    },
    {
      label: `Manual: ${settingsStore.hotkeyLabel(settings.hotkey)}`,
      type: 'radio',
      checked: settings.hotkeySource === 'manual',
      click: () => { setSetting('hotkeySource', 'manual'); triggers.apply(true); },
    },
    { type: 'separator' },
    { label: 'Record manual hotkey…', click: changeHotkey, enabled: !!started },
    { label: 'Re-sync from Wispr Flow now', click: () => { triggers.resetNotices(); triggers.apply(true); } },
  ];
}

function buildHoldThresholdSubmenu() {
  const items = settingsStore.HOLD_THRESHOLD_OPTIONS.map((ms) => ({
    label: `${ms}ms${ms === 350 ? '  (default)' : ''}`,
    type: 'radio',
    checked: settings.holdThresholdMs === ms,
    click: () => setSetting('holdThresholdMs', ms),
  }));
  return [
    { label: 'Presses held longer than this count as hold-to-talk', enabled: false },
    { type: 'separator' },
    ...items,
  ];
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
  notify('WisprFlow Clipboard Injector', 'Triggers reset to defaults.');
}

function openAccessibilitySettings() {
  shell.openExternal('x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility');
}

function retryKeyListener() {
  const ok = keyListener.start();
  if (ok) notify('WisprFlow Clipboard Injector', 'Listening for hotkeys.');
  else notify('WisprFlow Clipboard Injector', 'Still no access. Toggle WisprFlow Clipboard Injector in System Settings.');
  triggers.resetNotices();
  triggers.apply(true); // fresh grant → give the fn-watcher another shot too
  updateTray();
}

async function changeHotkey() {
  const result = await recordHotkey({ keyListener });
  if (!result) return;
  settings = settingsStore.setHotkey(settings, result);
  settings = settingsStore.setField(settings, 'hotkeySource', 'manual');
  triggers.apply(true);
  notify('WisprFlow Clipboard Injector', `Hotkey set to ${result.label} — tap or hold, like Wispr Flow`);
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
  triggers?.stop();
  engine?.shutdown();
  counterWindow.destroy();
  if (wisprPollTimer) clearInterval(wisprPollTimer);
});

app.on('window-all-closed', (e) => e.preventDefault());
