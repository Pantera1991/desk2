//! AppKit sends Apple Event, Dock and logout quit requests to the application delegate.
//! Tao's will-terminate notification is too late to defer termination.
use core_foundation::base::TCFType;
use core_foundation::date::CFDate;
use core_foundation::runloop::{
    CFRunLoop, CFRunLoopTimer, CFRunLoopTimerContext, CFRunLoopTimerRef, kCFRunLoopCommonModes,
};
use core_foundation::string::CFString;
use objc2::rc::Retained;
use objc2::runtime::{AnyObject, Imp, Sel};
use objc2::{ClassType, MainThreadMarker, class, msg_send, sel};
use objc2_app_kit::{NSApplication, NSApplicationTerminateReply as Reply};
use std::ffi::c_void;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager};

const RESPONSE_TIME: Duration = Duration::from_secs(45);
const RETRY_WINDOW: Duration = Duration::from_secs(30);

static APP: OnceLock<AppHandle> = OnceLock::new();
static REQUEST: Mutex<QuitRequest> = Mutex::new(QuitRequest {
    next: 0,
    pending: None,
    retry_until: None,
    restarting: false,
    flushing: false,
});

#[derive(Clone, Copy)]
struct Pending {
    id: usize,
    shown: bool,
}

struct QuitRequest {
    next: usize,
    pending: Option<Pending>,
    retry_until: Option<Instant>,
    restarting: bool,
    flushing: bool,
}

#[derive(Clone, Copy)]
enum LockState {
    Open,
    Locked,
    LockedAtSessionEnd,
}

#[derive(Debug, PartialEq, Eq)]
enum Decision {
    Quit,
    Cancel,
    Waiting,
    Ask(usize),
}

impl QuitRequest {
    fn request(
        &mut self,
        now: Instant,
        lock: LockState,
        needs_dialog: bool,
        has_window: bool,
    ) -> Decision {
        if self.restarting {
            return Decision::Cancel;
        }
        if self.pending.is_some() || self.flushing {
            return Decision::Waiting;
        }
        match lock {
            LockState::Open => {}
            // Nobody quits a locked Desk, but it must not hold up a logout or shutdown when nothing is lost.
            LockState::LockedAtSessionEnd if !needs_dialog => return Decision::Quit,
            LockState::Locked | LockState::LockedAtSessionEnd => return Decision::Cancel,
        }
        if !needs_dialog || !has_window || self.retry_until.take().is_some_and(|until| now < until)
        {
            return Decision::Quit;
        }
        self.next += 1;
        self.pending = Some(Pending {
            id: self.next,
            shown: false,
        });
        Decision::Ask(self.next)
    }

    fn finish(&mut self, id: usize, timed_out: bool, now: Instant) -> bool {
        let Some(pending) = self.pending.filter(|pending| pending.id == id) else {
            return false;
        };
        self.pending = None;
        self.retry_until = (timed_out && !pending.shown).then(|| now + RETRY_WINDOW);
        true
    }
}

pub(crate) fn install(app: &AppHandle) {
    let Some(main) = MainThreadMarker::new() else {
        return;
    };
    let native = NSApplication::sharedApplication(main);
    let Some(delegate) = native.delegate() else {
        return;
    };
    let delegate_object: &AnyObject = (*delegate).as_ref();
    let _ = APP.set(app.clone());
    // Extend Tao's existing delegate without replacing its other callbacks. AppKit expects
    // NSUInteger applicationShouldTerminate:(NSApplication *) on both supported Mac targets.
    let callback: unsafe extern "C-unwind" fn(&AnyObject, Sel, &NSApplication) -> Reply =
        should_terminate;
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
    // While AppKit waits for the answer, a second `terminate:` ends the process without asking the delegate again
    // (probes/mac-quit/overlap.swift). Tao's own class inherits the method, so Desk can add its guard there.
    let guard: unsafe extern "C-unwind" fn(&NSApplication, Sel, *mut AnyObject) = terminate;
    let object: &AnyObject = (*native).as_ref();
    let guarded = unsafe {
        objc2::ffi::class_addMethod(
            (object.class() as *const objc2::runtime::AnyClass).cast_mut(),
            sel!(terminate:),
            std::mem::transmute::<_, Imp>(guard),
            c"v@:@".as_ptr(),
        )
    };
    if !guarded.as_bool() {
        eprintln!("Desk could not guard against a second quit request");
    }
}

unsafe extern "C-unwind" fn terminate(native: &NSApplication, _: Sel, sender: *mut AnyObject) {
    let waits = {
        let req = REQUEST.lock().unwrap();
        req.pending.is_some() || req.flushing
    };
    if waits {
        if let Some(window) = APP.get().and_then(crate::main_window) {
            let _ = window.show();
            let _ = window.set_focus();
        }
        return;
    }
    let _: () = unsafe { msg_send![super(native, NSApplication::class()), terminate: sender] };
}

/// Logout, restart and shutdown name themselves in the quit event; "Quit" in the Dock and other apps do not.
fn session_ends() -> bool {
    const QUIT_REASON: u32 = u32::from_be_bytes(*b"why?");
    unsafe {
        let manager: Retained<AnyObject> = msg_send![class!(NSAppleEventManager), sharedAppleEventManager];
        let event: Option<Retained<AnyObject>> = msg_send![&*manager, currentAppleEvent];
        let reason: Option<Retained<AnyObject>> =
            event.and_then(|event| msg_send![&*event, attributeDescriptorForKeyword: QUIT_REASON]);
        reason.is_some()
    }
}

unsafe extern "C-unwind" fn should_terminate(_: &AnyObject, _: Sel, _: &NSApplication) -> Reply {
    let Some(app) = APP.get() else {
        return Reply::TerminateNow;
    };
    {
        let request = REQUEST.lock().unwrap();
        if request.restarting {
            return Reply::TerminateCancel;
        }
        if request.pending.is_some() || request.flushing {
            return Reply::TerminateLater;
        }
    }
    let lock = match app.state::<crate::lock::Lock>().is_locked() {
        false => LockState::Open,
        true if session_ends() => LockState::LockedAtSessionEnd,
        true => LockState::Locked,
    };
    let state = app.state::<crate::App>();
    let window = crate::main_window(app);
    let persistent = state.sessions.persistent();
    let drafts = crate::unsaved_files();
    let live_sessions = if !persistent && drafts == 0 && window.is_some() {
        let chats = app.state::<crate::chat::Chats>();
        state.tiles(&chats).len()
    } else {
        0
    };
    let needs_dialog = crate::should_confirm_quit(persistent, live_sessions, drafts);
    let decision =
        REQUEST
            .lock()
            .unwrap()
            .request(Instant::now(), lock, needs_dialog, window.is_some());

    match decision {
        Decision::Quit => {
            if crate::chat_history::recently_flushed(app) {
                return Reply::TerminateNow;
            }
            REQUEST.lock().unwrap().flushing = true;
            let app = app.clone();
            std::thread::spawn(move || {
                crate::chat_history::flush_on_exit(&app);
                let _ = app.run_on_main_thread(move || {
                    REQUEST.lock().unwrap().flushing = false;
                    if let Some(main) = MainThreadMarker::new() {
                        NSApplication::sharedApplication(main).replyToApplicationShouldTerminate(true);
                    }
                });
            });
            Reply::TerminateLater
        }
        Decision::Cancel => Reply::TerminateCancel,
        Decision::Waiting => Reply::TerminateLater,
        Decision::Ask(id) => {
            schedule_deadline(id);
            if let Some(window) = window {
                crate::show_quit_dialog_for(&window, "system-quit");
            }
            Reply::TerminateLater
        }
    }
}

fn schedule_deadline(id: usize) {
    extern "C" fn expire(_: CFRunLoopTimerRef, info: *mut c_void) {
        let id = info as usize;
        if reply(id, false, true) {
            if let Some(window) = APP.get().and_then(crate::main_window) {
                let _ = window.emit("shortcut", "system-quit-expired");
            }
        }
    }
    // The info field returns this integer token unchanged. It never refers to memory.
    let mut context = CFRunLoopTimerContext {
        version: 0,
        info: id as *mut c_void,
        retain: None,
        release: None,
        copyDescription: None,
    };
    let timer = CFRunLoopTimer::new(
        CFDate::now().abs_time() + RESPONSE_TIME.as_secs_f64(),
        0.0,
        0,
        0,
        expire,
        &mut context,
    );
    let main = CFRunLoop::get_main();
    // The watchdog must work even when the webpage and Tao's event queue stop responding.
    let modal = CFString::new("NSModalPanelRunLoopMode");
    unsafe { main.add_timer(&timer, kCFRunLoopCommonModes) };
    main.add_timer(&timer, modal.as_concrete_TypeRef());
}

fn reply(id: usize, confirmed: bool, timed_out: bool) -> bool {
    let Some(main) = MainThreadMarker::new() else {
        return false;
    };
    if !REQUEST
        .lock()
        .unwrap()
        .finish(id, timed_out, Instant::now())
    {
        return false;
    }
    NSApplication::sharedApplication(main).replyToApplicationShouldTerminate(confirmed);
    true
}

pub(crate) fn dialog_shown() {
    if let Some(pending) = REQUEST.lock().unwrap().pending.as_mut() {
        pending.shown = true;
    }
}

/// Tao's proxy source and its dispatch observer both run in the common modes, including AppKit's modal panel mode.
pub(crate) fn resolve(app: &AppHandle, confirmed: bool) -> bool {
    let id = REQUEST.lock().unwrap().pending.map(|pending| pending.id);
    id.is_some_and(|id| {
        app.run_on_main_thread(move || {
            reply(id, confirmed, false);
        })
        .is_ok()
    })
}

/// The updater already saved the conversations and obtained confirmation before requesting the restart.
pub(crate) fn prepare_restart(app: &AppHandle) {
    REQUEST.lock().unwrap().restarting = true;
    resolve(app, false);
}

#[cfg(test)]
mod tests {
    use super::*;

    fn request() -> QuitRequest {
        QuitRequest {
            next: 0,
            pending: None,
            retry_until: None,
            restarting: false,
            flushing: false,
        }
    }

    #[test]
    fn duplicate_quit_shares_one_request_and_a_stale_timer_cannot_finish_a_new_request() {
        let now = Instant::now();
        let mut state = request();
        assert_eq!(state.request(now, LockState::Open, true, true), Decision::Ask(1));
        assert_eq!(state.request(now, LockState::Open, true, true), Decision::Waiting);
        assert!(state.finish(1, false, now));
        assert_eq!(state.request(now, LockState::Open, true, true), Decision::Ask(2));
        assert!(!state.finish(1, true, now));
        assert_eq!(state.request(now, LockState::Open, true, true), Decision::Waiting);
    }

    #[test]
    fn an_unanswered_renderer_cancels_the_os_request_and_permits_an_immediate_retry() {
        let now = Instant::now();
        let mut state = request();
        assert_eq!(state.request(now, LockState::Open, true, true), Decision::Ask(1));
        assert!(state.finish(1, true, now + RESPONSE_TIME));
        assert_eq!(
            state.request(now + RESPONSE_TIME, LockState::Open, true, true),
            Decision::Quit
        );
        assert_eq!(
            state.request(now + RESPONSE_TIME, LockState::Open, true, false),
            Decision::Quit
        );
    }

    #[test]
    fn a_shown_dialog_still_protects_drafts_after_the_timeout_and_restart_does_not_prompt() {
        let now = Instant::now();
        let mut state = request();
        assert_eq!(state.request(now, LockState::Open, true, true), Decision::Ask(1));
        state.pending.as_mut().unwrap().shown = true;
        assert!(state.finish(1, true, now + RESPONSE_TIME));
        assert_eq!(
            state.request(now + RESPONSE_TIME, LockState::Open, true, true),
            Decision::Ask(2)
        );
        state.restarting = true;
        assert!(state.finish(2, false, now + RESPONSE_TIME));
        assert_eq!(
            state.request(now + RESPONSE_TIME, LockState::Open, true, true),
            Decision::Cancel
        );
    }

    #[test]
    fn a_locked_desk_refuses_to_quit_but_lets_the_mac_log_out_when_nothing_is_lost() {
        let now = Instant::now();
        let mut state = request();
        assert_eq!(state.request(now, LockState::Locked, false, true), Decision::Cancel);
        assert_eq!(state.request(now, LockState::LockedAtSessionEnd, false, true), Decision::Quit);
        assert_eq!(state.request(now, LockState::LockedAtSessionEnd, true, true), Decision::Cancel);
    }

    #[test]
    fn quit_waits_while_history_flush_is_in_progress() {
        let now = Instant::now();
        let mut state = request();
        state.flushing = true;
        assert_eq!(state.request(now, LockState::Open, false, true), Decision::Waiting);
        state.flushing = false;
        assert_eq!(state.request(now, LockState::Open, false, true), Decision::Quit);
    }
}
