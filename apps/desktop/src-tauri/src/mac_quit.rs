//! AppKit sends Apple Event, Dock and logout quit requests to the application delegate.
//! Tao's will-terminate notification is too late to defer termination.
use objc2::runtime::{AnyObject, Imp, Sel};
use objc2::{MainThreadMarker, sel};
use objc2_app_kit::{NSApplication, NSApplicationTerminateReply as Reply};
use std::sync::OnceLock;
use std::sync::atomic::{AtomicBool, Ordering};
use tauri::{AppHandle, Manager};

static APP: OnceLock<AppHandle> = OnceLock::new();
static PENDING: AtomicBool = AtomicBool::new(false);

pub(crate) fn install(app: &AppHandle) {
    let Some(main) = MainThreadMarker::new() else { return };
    let native = NSApplication::sharedApplication(main);
    let Some(delegate) = native.delegate() else { return };
    let delegate_object: &AnyObject = (*delegate).as_ref();
    let _ = APP.set(app.clone());
    // Extend Tao's existing delegate without replacing its other callbacks. AppKit expects
    // NSUInteger applicationShouldTerminate:(NSApplication *) on both supported Mac targets.
    let callback: unsafe extern "C-unwind" fn(&AnyObject, Sel, &NSApplication) -> Reply = should_terminate;
    let installed = unsafe {
        objc2::ffi::class_addMethod(
            (delegate_object.class() as *const objc2::runtime::AnyClass).cast_mut(),
            sel!(applicationShouldTerminate:),
            std::mem::transmute::<_, Imp>(callback),
            c"Q@:@".as_ptr(),
        )
    };
    if installed.as_bool() {
        // Refresh AppKit’s cache of optional delegate callbacks.
        native.setDelegate(None);
        native.setDelegate(Some(&delegate));
    } else {
        eprintln!("Desk could not register the AppKit quit confirmation");
    }
}

fn reply(locked: bool, persistent: bool, live_sessions: usize, unsaved: usize) -> Reply {
    if locked {
        Reply::TerminateCancel
    } else if crate::should_confirm_quit(persistent, live_sessions, unsaved) {
        Reply::TerminateLater
    } else {
        Reply::TerminateNow
    }
}

unsafe extern "C-unwind" fn should_terminate(_: &AnyObject, _: Sel, _: &NSApplication) -> Reply {
    let Some(app) = APP.get() else { return Reply::TerminateNow };
    let state = app.state::<crate::App>();
    let chats = app.state::<crate::chat::Chats>();
    let decision = reply(
        app.state::<crate::lock::Lock>().is_locked(),
        state.sessions.persistent(),
        state.tiles(&chats).len(),
        crate::unsaved_files(),
    );
    if decision == Reply::TerminateLater {
        let Some(window) = crate::main_window(app) else { return Reply::TerminateCancel };
        PENDING.store(true, Ordering::Release);
        crate::show_quit_dialog(&window);
    }
    decision
}

/// Resolve a native request on the main thread. The normal Desk exit path handles other quits.
pub(crate) fn resolve(app: &AppHandle, confirmed: bool) -> bool {
    if !PENDING.swap(false, Ordering::AcqRel) {
        return false;
    }
    app.run_on_main_thread(move || {
        if let Some(main) = MainThreadMarker::new() {
            NSApplication::sharedApplication(main).replyToApplicationShouldTerminate(confirmed);
        }
    }).is_ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn appkit_quit_waits_for_the_dialog_when_a_draft_or_session_would_be_lost() {
        assert_eq!(reply(false, true, 0, 1), Reply::TerminateLater);
        assert_eq!(reply(false, false, 1, 0), Reply::TerminateLater);
        assert_eq!(reply(false, true, 1, 0), Reply::TerminateNow);
        assert_eq!(reply(true, true, 0, 0), Reply::TerminateCancel);
    }
}
