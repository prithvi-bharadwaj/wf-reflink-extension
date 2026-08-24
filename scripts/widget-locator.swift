// One-shot: prints the on-screen Wispr Flow floating windows (layer > 0) as a
// JSON array of {x, y, width, height, layer} in global screen points, origin
// at the primary display's top-left — the same coordinate space Electron's
// `screen` module uses on macOS. The dictation widget lives in one of these
// (layer ~1000, bottom-centered on whichever display Wispr is targeting);
// Wispr's main app windows are layer 0 and excluded.
//
// Window *bounds* and owner names need no special permission — only window
// titles would require Screen Recording, and we never read those.

import CoreGraphics
import Foundation

var out: [[String: Double]] = []
if let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly], kCGNullWindowID) as? [[String: Any]] {
  for w in list {
    guard (w[kCGWindowOwnerName as String] as? String) == "Wispr Flow" else { continue }
    let layer = w[kCGWindowLayer as String] as? Int ?? 0
    guard layer > 0 else { continue }
    guard let b = w[kCGWindowBounds as String] as? [String: Double] else { continue }
    out.append([
      "x": b["X"] ?? 0,
      "y": b["Y"] ?? 0,
      "width": b["Width"] ?? 0,
      "height": b["Height"] ?? 0,
      "layer": Double(layer),
    ])
  }
}
let data = try! JSONSerialization.data(withJSONObject: out)
print(String(data: data, encoding: .utf8)!)
