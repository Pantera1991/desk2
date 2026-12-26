//! Does a real browser extension work in the web view that Desk uses?
//!
//! Opens two tabs with wry, the way `native_browser.rs` does it, but with a `WKWebExtensionController` in their
//! configuration, and loads an unpacked extension into it. Everything is then driven over HTTP on this computer, so one
//! build answers many questions. See README.md for the commands.

#[cfg(not(target_os = "macos"))]
fn main() {
    eprintln!("WKWebExtension exists only on macOS 15.4 and newer.");
}

#[cfg(target_os = "macos")]
fn main() {
    mac::run();
}

#[cfg(target_os = "macos")]
mod host;

#[cfg(target_os = "macos")]
mod server;

#[cfg(target_os = "macos")]
mod mac {
    use std::sync::mpsc::Sender;

    use objc2::MainThreadMarker;
    use tao::dpi::LogicalSize;
    use tao::event::{Event, WindowEvent};
    use tao::event_loop::{ControlFlow, EventLoopBuilder};
    use tao::platform::macos::{ActivationPolicy, EventLoopExtMacOS};
    use tao::window::WindowBuilder;

    use crate::{host::Host, server};

    /// One HTTP request, answered on the main thread.
    pub struct Ask {
        pub path: String,
        pub query: Vec<(String, String)>,
        pub body: String,
        pub answer: Sender<Vec<u8>>,
    }

    impl Ask {
        pub fn get(&self, name: &str) -> Option<&str> {
            self.query.iter().find(|(key, _)| key == name).map(|(_, value)| value.as_str())
        }
    }

    pub fn run() {
        let args: Vec<String> = std::env::args().skip(1).collect();
        let option = |name: &str| args.iter().find_map(|a| a.strip_prefix(&format!("--{name}=")).map(str::to_string));
        let port: u16 = option("port").and_then(|p| p.parse().ok()).unwrap_or(8899);

        let mut events = EventLoopBuilder::<Ask>::with_user_event().build();
        // The probe must not take the keyboard from the person who works on this Mac.
        events.set_activation_policy(ActivationPolicy::Accessory);
        events.set_activate_ignoring_other_apps(false);
        let window = WindowBuilder::new()
            .with_title("web extension probe")
            .with_inner_size(LogicalSize::new(1000.0, 760.0))
            .with_focused(false)
            .build(&events)
            .expect("window");

        let key = server::start(port, events.create_proxy());
        let mtm = MainThreadMarker::new().expect("main thread");
        let host = Host::new(mtm, window, port, option("agent").as_deref() != Some("plain"));
        println!("ready on http://127.0.0.1:{port} key {key}");

        events.run(move |event, _, flow| {
            *flow = ControlFlow::Wait;
            match event {
                Event::UserEvent(ask) if ask.path == "/quit" => {
                    let _ = ask.answer.send(b"bye".to_vec());
                    *flow = ControlFlow::Exit;
                }
                Event::UserEvent(ask) => host.answer(ask),
                Event::WindowEvent { event: WindowEvent::CloseRequested, .. } => *flow = ControlFlow::Exit,
                _ => {}
            }
        });
    }
}
