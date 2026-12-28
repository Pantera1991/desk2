// Build with swiftc probe.swift -o /tmp/desk-mac-quit-probe.
// Then run the probe with cancel and quit. It creates no windows and never activates.
import AppKit
import CoreFoundation
import WebKit

final class Probe: NSObject, NSApplicationDelegate, WKScriptMessageHandler, WKNavigationDelegate {
    private let confirm = CommandLine.arguments.last == "quit"
    private let lock = NSLock()
    private var replyQueued = false
    private var sent = false
    private var finished = false
    private var web: WKWebView!
    private var wakeup: CFRunLoopSource!

    func applicationDidFinishLaunching(_ notification: Notification) {
        let config = WKWebViewConfiguration()
        config.userContentController.add(self, name: "ipc")
        web = WKWebView(frame: .zero, configuration: config)
        web.navigationDelegate = self
        web.loadHTMLString("<html><body></body></html>", baseURL: nil)

        let watchdog = Timer(timeInterval: 8, repeats: false) { _ in
            print("Timed out waiting for the common-mode observer, WK IPC, or AppKit reply")
            exit(2)
        }
        RunLoop.main.add(watchdog, forMode: .common)
        RunLoop.main.add(watchdog, forMode: .modalPanel)
    }

    func webView(_ view: WKWebView, didFinish navigation: WKNavigation!) {
        // Leave the WebKit callback before entering AppKit's nested run loop.
        Timer.scheduledTimer(withTimeInterval: 0.1, repeats: false) { _ in NSApp.terminate(nil) }
    }

    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        let loop = CFRunLoopGetMain()!
        // Match Tao's cross-thread proxy: a common-mode source wakes the run loop,
        // then the common-mode before-wait observer drains the next task.
        var context = CFRunLoopSourceContext()
        context.perform = { _ in }
        wakeup = CFRunLoopSourceCreate(nil, CFIndex.max - 1, &context)
        CFRunLoopAddSource(loop, wakeup, CFRunLoopMode.commonModes)
        let observer = CFRunLoopObserverCreateWithHandler(nil, CFRunLoopActivity.beforeWaiting.rawValue, true, 0) { _, _ in
            let mode = String(describing: CFRunLoopCopyCurrentMode(loop))
            guard mode.contains(RunLoop.Mode.modalPanel.rawValue) else { exit(3) }
            if !self.sent {
                self.sent = true
                print("Common-mode observer ran inside the modal panel loop")
                self.web.evaluateJavaScript("window.webkit.messageHandlers.ipc.postMessage('answer'); true")
            }
            self.lock.lock()
            let answer = self.replyQueued
            self.replyQueued = false
            self.lock.unlock()
            if answer {
                self.finished = true
                NSApp.reply(toApplicationShouldTerminate: self.confirm)
                if !self.confirm { print("AppKit accepted cancellation"); exit(0) }
            }
        }!
        CFRunLoopAddObserver(loop, observer, CFRunLoopMode.commonModes)
        return .terminateLater
    }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        let mode = String(describing: CFRunLoopCopyCurrentMode(CFRunLoopGetMain()))
        guard message.body as? String == "answer", mode.contains(RunLoop.Mode.modalPanel.rawValue) else { exit(4) }
        print("WK IPC arrived inside the modal panel loop")
        DispatchQueue.global().async {
            self.lock.lock()
            self.replyQueued = true
            self.lock.unlock()
            CFRunLoopSourceSignal(self.wakeup)
            CFRunLoopWakeUp(CFRunLoopGetMain())
        }
    }

    func applicationWillTerminate(_ notification: Notification) {
        if !finished { exit(5) }
        print("AppKit accepted confirmation")
    }
}

// Tauri's full event loop is not in this probe. It exercises the native WebKit
// message and the equivalent cross-thread source/observer used by Tao.
let app = NSApplication.shared
app.setActivationPolicy(.prohibited)
let delegate = Probe()
app.delegate = delegate
app.run()
