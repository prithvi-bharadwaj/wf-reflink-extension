const { BrowserWindow, ipcMain, screen, shell, systemPreferences } = require('electron');
const path = require('path');
const { recordHotkey } = require('./recorder-window');

const CARD_W = 660;
const CARD_H = 560;
const PILL_W = 430;
const PILL_H = 96;
const PILL_MARGIN = 24;

// Non-prompting accessibility check. Falls back to the key listener's state
// on platforms without the API (dev on non-mac is theoretical, but cheap).
function axGranted(keyListener) {
  if (process.platform === 'darwin' && systemPreferences.isTrustedAccessibilityClient) {
    return systemPreferences.isTrustedAccessibilityClient(false);
  }
  return !!keyListener.started;
}

// Small transparent, click-through window that sits just under the REAL tray
// icon and points at it. Anchoring to tray.getBounds() (global screen coords)
// is what keeps the pointer honest — no faux menu bar guessing.
function createSpotlight(tray) {
  let bounds = null;
  try {
    const b = tray?.getBounds?.();
    if (b && b.width) bounds = b;
  } catch (_) { /* tray not laid out yet */ }
  if (!bounds) return null;

  const w = 220;
  const h = 170;
  const display = screen.getDisplayNearestPoint({ x: bounds.x, y: bounds.y });
  const trayCenterX = bounds.x + bounds.width / 2;
  const x = Math.round(Math.min(
    Math.max(trayCenterX - w / 2, display.bounds.x + 8),
    display.bounds.x + display.bounds.width - w - 8
  ));
  // Overlap the menu bar so the halo can ring the actual icon. The window is
  // click-through, so the real tray icon stays clickable underneath.
  const y = Math.round(bounds.y);

  const win = new BrowserWindow({
    x, y, width: w, height: h,
    frame: false,
    transparent: true,
    hasShadow: false,
    resizable: false,
    movable: false,
    focusable: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    backgroundColor: '#00000000',
    webPreferences: { nodeIntegration: true, contextIsolation: false },
  });
  win.setAlwaysOnTop(true, 'screen-saver');
  win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  win.setIgnoreMouseEvents(true);
  // The arrow inside the page points at the tray icon's center; pass the
  // offset of that center within this little window.
  const targetX = trayCenterX - x;
  win.loadFile(path.join(__dirname, 'onboarding-spotlight.html'), {
    query: {
      targetX: String(Math.round(targetX)),
      trayW: String(Math.round(bounds.width)),
      trayH: String(Math.round(bounds.height)),
    },
  });
  return win;
}

function centeredBounds() {
  const { workArea } = screen.getPrimaryDisplay();
  return {
    x: Math.round(workArea.x + (workArea.width - CARD_W) / 2),
    y: Math.round(workArea.y + (workArea.height - CARD_H) / 2),
    width: CARD_W,
    height: CARD_H,
  };
}

function pillBounds() {
  const { workArea } = screen.getPrimaryDisplay();
  return {
    x: Math.round(workArea.x + workArea.width - PILL_W - PILL_MARGIN),
    y: Math.round(workArea.y + workArea.height - PILL_H - PILL_MARGIN),
    width: PILL_W,
    height: PILL_H,
  };
}

function openOnboarding({ keyListener, tray, getSettings, onHotkeySet, onAccessibilityChange }) {
  return new Promise((resolve) => {
    const win = new BrowserWindow({
      ...centeredBounds(),
      frame: false,
      transparent: true,
      hasShadow: false,
      resizable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      alwaysOnTop: true,
      skipTaskbar: true,
      focusable: true,
      show: false,
      backgroundColor: '#00000000',
      webPreferences: {
        nodeIntegration: true,
        contextIsolation: false,
      },
    });
    win.setMenu(null);
    win.setAlwaysOnTop(true, 'floating');
    win.loadFile(path.join(__dirname, 'onboarding.html'));
    win.once('ready-to-show', () => win.show());

    let spotlight = null;
    let axTimer = null;
    let pillMode = false;

    const closeSpotlight = () => {
      if (spotlight && !spotlight.isDestroyed()) spotlight.close();
      spotlight = null;
    };

    const stopAxPoll = () => {
      if (axTimer) clearInterval(axTimer);
      axTimer = null;
    };

    const sendAx = (granted) => {
      if (!win.isDestroyed()) win.webContents.send('onboarding:ax-state', { granted });
    };

    const checkAx = () => {
      const granted = axGranted(keyListener);
      if (granted && !keyListener.started) keyListener.start();
      onAccessibilityChange?.(keyListener.started);
      return granted;
    };

    const startAxPoll = () => {
      if (axTimer) return;
      axTimer = setInterval(() => {
        const granted = checkAx();
        sendAx(granted);
        if (granted) {
          stopAxPoll();
          if (pillMode) restoreFromPill();
        }
      }, 800);
    };

    const shrinkToPill = () => {
      if (pillMode || win.isDestroyed()) return;
      pillMode = true;
      win.setBounds(pillBounds());
      win.webContents.send('onboarding:mode', { pill: true });
    };

    const restoreFromPill = () => {
      if (!pillMode || win.isDestroyed()) return;
      pillMode = false;
      win.setBounds(centeredBounds());
      win.webContents.send('onboarding:mode', { pill: false });
      win.show();
      win.focus();
    };

    const handlers = {};
    const on = (channel, fn) => {
      handlers[channel] = fn;
      ipcMain.on(channel, fn);
    };

    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      stopAxPoll();
      closeSpotlight();
      Object.entries(handlers).forEach(([ch, fn]) => ipcMain.off(ch, fn));
      if (!win.isDestroyed()) win.close();
      resolve();
    };

    on('onboarding:close', finish);

    // Step 1 shows/hides the tray spotlight.
    on('onboarding:spotlight', (_e, { show }) => {
      if (show) {
        if (!spotlight) spotlight = createSpotlight(tray);
        if (!spotlight && !win.isDestroyed()) {
          // Tray bounds unavailable — tell the renderer so it can describe
          // the location in words instead of pointing at nothing.
          win.webContents.send('onboarding:spotlight-unavailable');
        }
      } else {
        closeSpotlight();
      }
    });

    on('onboarding:open-accessibility', () => {
      shell.openExternal('x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility');
      // Get out of the way: shrink to a corner pill and let System Settings
      // take the foreground. Keep polling — we snap back once granted.
      shrinkToPill();
      startAxPoll();
    });

    on('onboarding:check-accessibility', () => {
      sendAx(checkAx());
      startAxPoll();
    });

    on('onboarding:ax-step-left', stopAxPoll);

    on('onboarding:restore', restoreFromPill);

    on('onboarding:record-hotkey', async () => {
      if (!keyListener.started) {
        sendAx(false);
        return;
      }
      if (!win.isDestroyed()) win.hide();
      const result = await recordHotkey({ keyListener });
      if (!win.isDestroyed()) win.show();
      if (result) {
        onHotkeySet?.(result);
        if (!win.isDestroyed()) {
          win.webContents.send('onboarding:hotkey-captured', { label: result.label });
        }
      }
    });

    win.webContents.once('did-finish-load', () => {
      const s = getSettings();
      win.webContents.send('onboarding:init', {
        hotkeyLabel: s.hotkey.label,
        axGranted: axGranted(keyListener),
      });
    });

    win.on('closed', finish);
  });
}

module.exports = { openOnboarding };
