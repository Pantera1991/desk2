// Two quit requests at once, without windows. Build with swiftc overlap.swift -o /tmp/desk-mac-quit-overlap.
// Arguments: <plain|guard> <ae|call> <ae|call> <cancel|quit> [logout]. "ae" is an Apple Event sent to this process,
// "call" is terminate:. "plain call call cancel" ends at once: AppKit does not ask the delegate a second time.
import AppKit

let arguments = CommandLine.arguments
var pending = false

final class Guarded: NSApplication {
    override func terminate(_ sender: Any?) {
        if arguments[1] == "guard" && pending { print("Second terminate: was held back"); return }
        super.terminate(sender)
    }
}

final class Probe: NSObject, NSApplicationDelegate {
    private var asked = 0

    private func after(_ seconds: Double, _ run: @escaping () -> Void) {
        let timer = Timer(timeInterval: seconds, repeats: false) { _ in run() }
        RunLoop.main.add(timer, forMode: .common)
        RunLoop.main.add(timer, forMode: .modalPanel)
    }

    private func quit(_ how: String) {
        if how == "call" { NSApp.terminate(nil); return }
        let event = NSAppleEventDescriptor(
            eventClass: AEEventClass(kCoreEventClass), eventID: AEEventID(kAEQuitApplication),
            targetDescriptor: NSAppleEventDescriptor(processIdentifier: getpid()),
            returnID: AEReturnID(kAutoGenerateReturnID), transactionID: AETransactionID(kAnyTransactionID))
        if arguments.count > 5 {
            event.setAttribute(NSAppleEventDescriptor(enumCode: OSType(kAEReallyLogOut)), forKeyword: AEKeyword(kAEQuitReason))
        }
        _ = try? event.sendEvent(options: [.noReply], timeout: 1)
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        after(0.2) { self.quit(arguments[2]) }
        after(0.7) { self.quit(arguments[3]) }
        after(1.3) { pending = false; NSApp.reply(toApplicationShouldTerminate: arguments[4] == "quit") }
        after(1.8) {
            let mode = CFRunLoopCopyCurrentMode(CFRunLoopGetMain())!.rawValue as String
            print("Alive after one answer in \(mode), asked \(self.asked) time(s)")
            exit(0)
        }
    }

    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        asked += 1
        let event = NSAppleEventManager.shared().currentAppleEvent
        print("Asked, quit reason named: \(event?.attributeDescriptor(forKeyword: AEKeyword(kAEQuitReason)) != nil)")
        pending = true
        return .terminateLater
    }

    func applicationWillTerminate(_ notification: Notification) { print("Terminated, answered: \(!pending)") }
}

setvbuf(stdout, nil, _IONBF, 0)
let app = Guarded.shared
app.setActivationPolicy(.prohibited)
let delegate = Probe()
app.delegate = delegate
app.run()
