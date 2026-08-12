// Polls NSPasteboard.general.changeCount and prints "changed" whenever it
// moves. changeCount is a plain counter read — unlike reading pasteboard
// contents, it copies no data, so polling it at 10Hz costs ~nothing. The
// Electron side only reads actual clipboard contents when we report a change.
//
// Protocol (stdout, line-based): "ready" once at startup, then "changed" per
// pasteboard mutation. Exits when stdin hits EOF so it can never outlive the
// app, even if Electron crashes without killing us.

import AppKit
import Foundation

DispatchQueue.global().async {
  while readLine(strippingNewline: false) != nil {}
  exit(0)
}

let pasteboard = NSPasteboard.general
var lastCount = pasteboard.changeCount

print("ready")
fflush(stdout)

while true {
  usleep(100_000)
  let count = pasteboard.changeCount
  if count != lastCount {
    lastCount = count
    print("changed")
    fflush(stdout)
  }
}
