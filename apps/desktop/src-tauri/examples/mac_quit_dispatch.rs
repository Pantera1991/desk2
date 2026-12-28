//! Windowless check of Tauri's actual run_on_main_thread during NSTerminateLater.
//! Run this example with `cancel` and `quit`. The process has no Desk setup or windows.
#[cfg(target_os = "macos")]
mod mac {
    use core_foundation::date::CFDate;
    use core_foundation::runloop::{
        CFRunLoop, CFRunLoopTimer, CFRunLoopTimerRef, kCFRunLoopCommonModes,
    };
    use objc2::runtime::{AnyClass, AnyObject, Imp, Sel};
    use objc2::{ClassType, MainThreadMarker, msg_send, sel};
    use objc2_app_kit::{NSApplication, NSApplicationTerminateReply as Reply};
    use std::ffi::c_void;
    use std::sync::OnceLock;
    use std::sync::atomic::{AtomicUsize, Ordering::SeqCst};
    use tauri::{AppHandle, Manager, RunEvent};

    static APP: OnceLock<AppHandle> = OnceLock::new();
    static WAITS: AtomicUsize = AtomicUsize::new(0);
    static HELD_BACK: AtomicUsize = AtomicUsize::new(0);

    /// The guard of `mac_quit.rs`, on the same class of Tao.
    unsafe extern "C-unwind" fn guard(native: &NSApplication, _: Sel, sender: *mut AnyObject) {
        if WAITS.load(SeqCst) > 0 {
            HELD_BACK.fetch_add(1, SeqCst);
            return;
        }
        let _: () = unsafe { msg_send![super(native, NSApplication::class()), terminate: sender] };
    }

    unsafe extern "C-unwind" fn should_terminate(
        _: &AnyObject,
        _: Sel,
        _: &NSApplication,
    ) -> Reply {
        WAITS.fetch_add(1, SeqCst);
        let handle = APP.get().unwrap().clone();
        std::thread::spawn(move || {
            handle
                .run_on_main_thread(|| {
                    let mode = CFRunLoop::get_current().current_mode().unwrap();
                    assert_eq!(mode, "NSModalPanelRunLoopMode");
                    let confirm = std::env::args().nth(1).as_deref() == Some("quit");
                    let native = NSApplication::sharedApplication(MainThreadMarker::new().unwrap());
                    println!(
                        "Tauri dispatched {} in {mode}",
                        if confirm { "quit" } else { "cancel" }
                    );
                    native.terminate(None);
                    assert_eq!((WAITS.load(SeqCst), HELD_BACK.load(SeqCst)), (1, 1));
                    println!("A second terminate: was held back");
                    native.replyToApplicationShouldTerminate(confirm);
                    if !confirm {
                        std::process::exit(0);
                    }
                })
                .unwrap();
        });
        Reply::TerminateLater
    }

    fn install(handle: &AppHandle) {
        assert!(handle.webview_windows().is_empty());
        APP.set(handle.clone()).unwrap();
        let native = NSApplication::sharedApplication(MainThreadMarker::new().unwrap());
        let delegate = native.delegate().unwrap();
        let object: &AnyObject = (*delegate).as_ref();
        let callback: unsafe extern "C-unwind" fn(&AnyObject, Sel, &NSApplication) -> Reply =
            should_terminate;
        assert!(
            unsafe {
                objc2::ffi::class_addMethod(
                    (object.class() as *const AnyClass).cast_mut(),
                    sel!(applicationShouldTerminate:),
                    std::mem::transmute::<_, Imp>(callback),
                    c"Q@:@".as_ptr(),
                )
            }
            .as_bool()
        );
        let object: &AnyObject = (*native).as_ref();
        let callback: unsafe extern "C-unwind" fn(&NSApplication, Sel, *mut AnyObject) = guard;
        assert!(
            unsafe {
                objc2::ffi::class_addMethod(
                    (object.class() as *const AnyClass).cast_mut(),
                    sel!(terminate:),
                    std::mem::transmute::<_, Imp>(callback),
                    c"v@:@".as_ptr(),
                )
            }
            .as_bool()
        );
        native.setDelegate(None);
        native.setDelegate(Some(&delegate));

        extern "C" fn terminate(_: CFRunLoopTimerRef, _: *mut c_void) {
            NSApplication::sharedApplication(MainThreadMarker::new().unwrap()).terminate(None);
        }
        // Enter the modal loop from a native source, as an external quit does.
        let timer = CFRunLoopTimer::new(
            CFDate::now().abs_time() + 0.1,
            0.0,
            0,
            0,
            terminate,
            std::ptr::null_mut(),
        );
        unsafe { CFRunLoop::get_main().add_timer(&timer, kCFRunLoopCommonModes) };
    }

    pub fn run() {
        let mut context = tauri::generate_context!();
        context.config_mut().app.windows.clear();
        let mut app = tauri::Builder::default().build(context).unwrap();
        app.set_activation_policy(tauri::ActivationPolicy::Prohibited);
        app.run(|handle, event| {
            if let RunEvent::Ready = event {
                install(handle);
            }
        });
    }
}

fn main() {
    #[cfg(target_os = "macos")]
    mac::run();
}
