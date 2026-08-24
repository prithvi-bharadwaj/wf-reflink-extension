// Finds the display Wispr Flow's dictation widget is on, via the compiled
// Swift widget-locator helper (CGWindowList). Wispr bottom-centers its
// floating bar on the display with the active text field — which is not
// necessarily the primary display — so anything that wants to sit next to it
// must ask, not assume.

const { execFile } = require('child_process');
const fs = require('fs');
const path = require('path');

const BINARY = path
  .join(__dirname, '..', 'bin', 'wisprflow-clipboard-injector-widget-locator')
  .replace('app.asar', 'app.asar.unpacked');

// Resolves to the widget window's bounds {x, y, width, height} in Electron's
// screen coordinates, or null (helper missing, timed out, or no floating
// Wispr window on screen). Never rejects.
function locateWidget() {
  return new Promise((resolve) => {
    if (!fs.existsSync(BINARY)) { resolve(null); return; }
    execFile(BINARY, [], { timeout: 500 }, (err, stdout) => {
      if (err) { resolve(null); return; }
      let windows;
      try { windows = JSON.parse(stdout); } catch { resolve(null); return; }
      if (!Array.isArray(windows) || windows.length === 0) { resolve(null); return; }
      // The widget is the bottom-most floating window (Wispr can also float
      // popovers; the bar hugs a display's bottom edge).
      windows.sort((a, b) => (b.y + b.height) - (a.y + a.height));
      const w = windows[0];
      return resolve({
        x: Math.round(w.x),
        y: Math.round(w.y),
        width: Math.round(w.width),
        height: Math.round(w.height),
      });
    });
  });
}

module.exports = { locateWidget };
