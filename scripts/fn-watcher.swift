// Tiny helper that watches the Fn (Globe) key and prints "down"/"up" lines.
//
// WisprFlow Clipboard Injector's key hook (libuiohook) never sees Fn: macOS delivers it only as a
// kCGEventFlagsChanged event and libuiohook's darwin handler has no branch
// for kVK_Function. This helper fills that gap with a listen-only CGEventTap.
// It runs as a child process of WisprFlow Clipboard Injector, so it reuses WisprFlow Clipboard Injector's Accessibility
// grant (TCC attributes the tap to the responsible app).
//
// Build: swiftc -O scripts/fn-watcher.swift -o bin/wisprflow-clipboard-injector-fn-watcher

import CoreGraphics
import Foundation

let kVK_Function: Int64 = 63
var tapHolder: CFMachPort? = nil

func callback(proxy: CGEventTapProxy, type: CGEventType, event: CGEvent,
              refcon: UnsafeMutableRawPointer?) -> Unmanaged<CGEvent>? {
    if type == .tapDisabledByTimeout || type == .tapDisabledByUserInput {
        if let tap = tapHolder {
            CGEvent.tapEnable(tap: tap, enable: true)
        }
        return Unmanaged.passUnretained(event)
    }
    if type == .flagsChanged,
       event.getIntegerValueField(.keyboardEventKeycode) == kVK_Function {
        print(event.flags.contains(.maskSecondaryFn) ? "down" : "up")
        fflush(stdout)
    }
    return Unmanaged.passUnretained(event)
}

let mask = CGEventMask(1 << CGEventType.flagsChanged.rawValue)

guard let tap = CGEvent.tapCreate(
    tap: .cgSessionEventTap,
    place: .headInsertEventTap,
    options: .listenOnly,
    eventsOfInterest: mask,
    callback: callback,
    userInfo: nil
) else {
    // No Accessibility permission (or tap creation otherwise failed).
    FileHandle.standardError.write("tap-failed\n".data(using: .utf8)!)
    exit(1)
}
tapHolder = tap

let source = CFMachPortCreateRunLoopSource(kCFAllocatorDefault, tap, 0)
CFRunLoopAddSource(CFRunLoopGetCurrent(), source, .commonModes)
CGEvent.tapEnable(tap: tap, enable: true)

// If WisprFlow Clipboard Injector dies without killing us (crash, force-quit), we get reparented
// to launchd — exit rather than keep a zombie event tap around.
let orphanCheck = DispatchSource.makeTimerSource()
orphanCheck.schedule(deadline: .now() + 5, repeating: 5)
orphanCheck.setEventHandler { if getppid() == 1 { exit(0) } }
orphanCheck.resume()

print("ready")
fflush(stdout)
CFRunLoopRun()
