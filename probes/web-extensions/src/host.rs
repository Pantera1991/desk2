//! The part a browser has to play for WebKit's extensions: tabs, a window, the button's popup and the permissions.

use std::cell::{Cell, RefCell};
use std::ptr::{NonNull, null_mut};
use std::rc::Rc;
use std::sync::mpsc::Sender;

use block2::{DynBlock, RcBlock};
use objc2::rc::Retained;
use objc2::runtime::{AnyObject, Bool, NSObject, NSObjectProtocol, ProtocolObject};
use objc2::{AllocAnyThread, DefinedClass, MainThreadMarker, MainThreadOnly, define_class, msg_send, sel};
use objc2_app_kit::{NSBitmapImageFileType, NSBitmapImageRep, NSEvent, NSEventModifierFlags, NSEventType, NSImage, NSView};
use objc2_foundation::{
    NSArray, NSBundle, NSData, NSDate, NSDictionary, NSError, NSPoint, NSRect, NSRectEdge, NSSet, NSSize, NSString, NSTimer, NSURL,
    NSUUID, ns_string,
};
use objc2_web_kit::*;
use tao::window::Window;
use wry::{WebView, WebViewBuilder, WebViewBuilderExtDarwin, WebViewBuilderExtMacos, WebViewExtMacOS};

use crate::mac::Ask;

type Context = Retained<WKWebExtensionContext>;

/// Fixed, so that the data of an extension is found again after a restart.
const EXTENSIONS: [u8; 16] = *b"desk-probe-ext-1";
/// Desk gives sessions their own cookies, so the two tabs of the probe have them too.
const TAB_STORES: [[u8; 16]; 2] = [*b"desk-probe-tab-1", *b"desk-probe-tab-2"];

pub struct TabIvars {
    view: Retained<WKWebView>,
    window: RefCell<Option<Retained<BrowserWindow>>>,
}

define_class!(
    // SAFETY: NSObject has no rules for subclasses, and the class has no Drop.
    #[unsafe(super(NSObject))]
    #[thread_kind = MainThreadOnly]
    #[ivars = TabIvars]
    pub struct Tab;

    unsafe impl NSObjectProtocol for Tab {}

    unsafe impl WKWebExtensionTab for Tab {
        #[unsafe(method_id(webViewForWebExtensionContext:))]
        fn web_view(&self, _context: &WKWebExtensionContext) -> Option<Retained<WKWebView>> {
            Some(self.ivars().view.clone())
        }

        #[unsafe(method_id(windowForWebExtensionContext:))]
        fn window(&self, _context: &WKWebExtensionContext) -> Option<Retained<ProtocolObject<dyn WKWebExtensionWindow>>> {
            self.ivars().window.borrow().clone().map(ProtocolObject::from_retained)
        }
    }
);

#[derive(Default)]
pub struct WindowIvars {
    tabs: RefCell<Vec<Retained<Tab>>>,
    active: Cell<usize>,
}

define_class!(
    // SAFETY: as above.
    #[unsafe(super(NSObject))]
    #[thread_kind = MainThreadOnly]
    #[ivars = WindowIvars]
    pub struct BrowserWindow;

    unsafe impl NSObjectProtocol for BrowserWindow {}

    unsafe impl WKWebExtensionWindow for BrowserWindow {
        #[unsafe(method_id(tabsForWebExtensionContext:))]
        fn tabs(&self, _context: &WKWebExtensionContext) -> Retained<NSArray<ProtocolObject<dyn WKWebExtensionTab>>> {
            let tabs: Vec<_> = self.ivars().tabs.borrow().iter().cloned().map(ProtocolObject::from_retained).collect();
            NSArray::from_retained_slice(&tabs)
        }

        #[unsafe(method_id(activeTabForWebExtensionContext:))]
        fn active(&self, _context: &WKWebExtensionContext) -> Option<Retained<ProtocolObject<dyn WKWebExtensionTab>>> {
            self.active_tab().map(ProtocolObject::from_retained)
        }
    }
);

impl BrowserWindow {
    fn active_tab(&self) -> Option<Retained<Tab>> {
        self.ivars().tabs.borrow().get(self.ivars().active.get()).cloned()
    }
}

pub struct DelegateIvars {
    window: Retained<BrowserWindow>,
    popup: RefCell<Option<Retained<WKWebExtensionAction>>>,
    log: Rc<RefCell<Vec<String>>>,
}

define_class!(
    // SAFETY: as above.
    #[unsafe(super(NSObject))]
    #[thread_kind = MainThreadOnly]
    #[ivars = DelegateIvars]
    pub struct Delegate;

    unsafe impl NSObjectProtocol for Delegate {}

    unsafe impl WKWebExtensionControllerDelegate for Delegate {
        #[unsafe(method_id(webExtensionController:openWindowsForExtensionContext:))]
        fn windows(
            &self,
            _controller: &WKWebExtensionController,
            _context: &WKWebExtensionContext,
        ) -> Retained<NSArray<ProtocolObject<dyn WKWebExtensionWindow>>> {
            NSArray::from_retained_slice(&[ProtocolObject::from_retained(self.ivars().window.clone())])
        }

        #[unsafe(method_id(webExtensionController:focusedWindowForExtensionContext:))]
        fn focused(
            &self,
            _controller: &WKWebExtensionController,
            _context: &WKWebExtensionContext,
        ) -> Option<Retained<ProtocolObject<dyn WKWebExtensionWindow>>> {
            Some(ProtocolObject::from_retained(self.ivars().window.clone()))
        }

        #[unsafe(method(webExtensionController:openNewTabUsingConfiguration:forExtensionContext:completionHandler:))]
        fn new_tab(
            &self,
            _controller: &WKWebExtensionController,
            wanted: &WKWebExtensionTabConfiguration,
            _context: &WKWebExtensionContext,
            done: &DynBlock<dyn Fn(*mut ProtocolObject<dyn WKWebExtensionTab>, *mut NSError)>,
        ) {
            // SAFETY: a getter; a null tab means "not opened" to WebKit.
            let url = unsafe { wanted.url() };
            self.say(format!("wants a new tab: {}", address(url)));
            done.call((null_mut(), null_mut()));
        }

        #[unsafe(method(webExtensionController:promptForPermissions:inTab:forExtensionContext:completionHandler:))]
        fn ask_permissions(
            &self,
            _controller: &WKWebExtensionController,
            permissions: &NSSet<WKWebExtensionPermission>,
            _tab: Option<&ProtocolObject<dyn WKWebExtensionTab>>,
            _context: &WKWebExtensionContext,
            done: &DynBlock<dyn Fn(NonNull<NSSet<WKWebExtensionPermission>>, *mut NSDate)>,
        ) {
            self.say(format!("asks for permissions: {}", names(permissions)));
            done.call((NonNull::from(&*NSSet::new()), null_mut()));
        }

        #[unsafe(method(webExtensionController:promptForPermissionToAccessURLs:inTab:forExtensionContext:completionHandler:))]
        fn ask_addresses(
            &self,
            _controller: &WKWebExtensionController,
            urls: &NSSet<NSURL>,
            _tab: Option<&ProtocolObject<dyn WKWebExtensionTab>>,
            _context: &WKWebExtensionContext,
            done: &DynBlock<dyn Fn(NonNull<NSSet<NSURL>>, *mut NSDate)>,
        ) {
            self.say(format!("asks for pages: {:?}", urls.iter().map(|u| address(Some(u))).collect::<Vec<_>>()));
            done.call((NonNull::from(&*NSSet::new()), null_mut()));
        }

        #[unsafe(method(webExtensionController:presentPopupForAction:forExtensionContext:completionHandler:))]
        fn show_popup(
            &self,
            _controller: &WKWebExtensionController,
            action: &WKWebExtensionAction,
            _context: &WKWebExtensionContext,
            done: &DynBlock<dyn Fn(*mut NSError)>,
        ) {
            self.say("popup is ready to be shown".into());
            *self.ivars().popup.borrow_mut() = Some(objc2::Message::retain(action));
            // SAFETY: AppKit calls on the main thread, with a view that is in a window.
            unsafe {
                if let Some(popup) = action.popupWebView() {
                    stay_awake(&popup);
                }
                if let (Some(popover), Some(tab)) = (action.popupPopover(), self.ivars().window.active_tab()) {
                    let view: &NSView = &tab.ivars().view;
                    let corner = NSRect::new(NSPoint::new(900.0, 20.0), NSSize::new(24.0, 24.0));
                    popover.showRelativeToRect_ofView_preferredEdge(corner, view, NSRectEdge::MaxY);
                }
            }
            done.call((null_mut(),));
        }

        #[unsafe(method(webExtensionController:sendMessage:toApplicationWithIdentifier:forExtensionContext:replyHandler:))]
        fn message_to_app(
            &self,
            _controller: &WKWebExtensionController,
            message: &AnyObject,
            app: Option<&NSString>,
            _context: &WKWebExtensionContext,
            reply: &DynBlock<dyn Fn(*mut AnyObject, *mut NSError)>,
        ) {
            // SAFETY: a dictionary answers this with a value or nothing.
            let command: Option<Retained<AnyObject>> = unsafe { msg_send![message, valueForKey: ns_string!("command")] };
            let command = command.and_then(|c| c.downcast_ref::<NSString>().map(ToString::to_string)).unwrap_or_default();
            if command == "sleep" {
                // Bitwarden asks for this again and again to keep its background awake, and its own app for Safari
                // answers after ten seconds. An answer at once turns it into a loop that takes a whole processor.
                let reply = reply.copy();
                let later = RcBlock::new(move |_: NonNull<NSTimer>| reply.call((null_mut(), null_mut())));
                // SAFETY: the timer runs on this, the main, thread.
                unsafe { NSTimer::scheduledTimerWithTimeInterval_repeats_block(10.0, false, &later) };
                return;
            }
            self.say(format!("message to the app {}: {command}", app.map(ToString::to_string).unwrap_or_default()));
            reply.call((null_mut(), null_mut()));
        }

        #[unsafe(method(webExtensionController:connectUsingMessagePort:forExtensionContext:completionHandler:))]
        fn connect_app(
            &self,
            _controller: &WKWebExtensionController,
            port: &WKWebExtensionMessagePort,
            _context: &WKWebExtensionContext,
            done: &DynBlock<dyn Fn(*mut NSError)>,
        ) {
            // SAFETY: a getter.
            let app = unsafe { port.applicationIdentifier() };
            self.say(format!("wants to connect to the app {app:?}"));
            // SAFETY: the domain is a constant string and there is no dictionary.
            let refused = unsafe { NSError::errorWithDomain_code_userInfo(ns_string!("desk-probe"), 1, None) };
            done.call((Retained::as_ptr(&refused).cast_mut(),));
        }
    }
);

impl Delegate {
    fn say(&self, line: String) {
        println!("{line}");
        self.ivars().log.borrow_mut().push(line);
    }
}

fn address(url: Option<Retained<NSURL>>) -> String {
    url.and_then(|u| u.absoluteString()).map(|s| s.to_string()).unwrap_or_default()
}

fn names(permissions: &NSSet<WKWebExtensionPermission>) -> String {
    let mut names: Vec<String> = permissions.iter().map(|p| p.to_string()).collect();
    names.sort();
    names.join(", ")
}

pub struct Host {
    mtm: MainThreadMarker,
    controller: Retained<WKWebExtensionController>,
    delegate: Retained<Delegate>,
    browser: Retained<BrowserWindow>,
    context: Rc<RefCell<Option<Context>>>,
    webviews: Vec<WebView>,
    _window: Window,
}

impl Host {
    /// `safari`: extension pages say they are Safari, as the tabs of Desk do.
    pub fn new(mtm: MainThreadMarker, window: Window, port: u16, safari: bool) -> Self {
        // SAFETY: WebKit objects made and set up on the main thread, each with the types from Apple's headers.
        let (controller, delegate, browser) = unsafe {
            let setup = WKWebExtensionControllerConfiguration::configurationWithIdentifier(&NSUUID::from_bytes(EXTENSIONS), mtm);
            if safari {
                setup.webViewConfiguration().setApplicationNameForUserAgent(Some(ns_string!("Version/27.2 Safari/605.1.15")));
            }
            let controller = WKWebExtensionController::initWithConfiguration(mtm.alloc(), &setup);
            let browser: Retained<BrowserWindow> =
                msg_send![super(BrowserWindow::alloc(mtm).set_ivars(WindowIvars::default())), init];
            let ivars = DelegateIvars { window: browser.clone(), popup: RefCell::default(), log: Rc::default() };
            let delegate: Retained<Delegate> = msg_send![super(Delegate::alloc(mtm).set_ivars(ivars)), init];
            controller.setDelegate(Some(ProtocolObject::from_ref(&*delegate)));
            (controller, delegate, browser)
        };

        let mut webviews = Vec::new();
        for store in TAB_STORES {
            // SAFETY: as above. wry takes the data store from a configuration it is given, so it is set here.
            let config = unsafe {
                let config = WKWebViewConfiguration::new(mtm);
                config.setWebsiteDataStore(&WKWebsiteDataStore::dataStoreForIdentifier(&NSUUID::from_bytes(store), mtm));
                config.setWebExtensionController(Some(&controller));
                config
            };
            let view = WebViewBuilder::new()
                .with_webview_configuration(config)
                .with_data_store_identifier(store)
                .with_user_agent("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.2 Safari/605.1.15")
                .with_url(format!("http://localhost:{port}/login"))
                .with_focused(false)
                .with_visible(webviews.is_empty())
                .with_bounds(wry::Rect {
                    position: wry::dpi::LogicalPosition::new(0.0, 0.0).into(),
                    size: wry::dpi::LogicalSize::new(1000.0, 760.0).into(),
                })
                .build_as_child(&window)
                .expect("web view");
            let page = Retained::into_super(view.webview());
            stay_awake(&page);
            let tab = Tab::alloc(mtm).set_ivars(TabIvars { view: page, window: RefCell::new(Some(browser.clone())) });
            // SAFETY: init of NSObject.
            let tab: Retained<Tab> = unsafe { msg_send![super(tab), init] };
            browser.ivars().tabs.borrow_mut().push(tab);
            webviews.push(view);
        }
        Self { mtm, controller, delegate, browser, context: Rc::default(), webviews, _window: window }
    }

    pub fn answer(&self, ask: Ask) {
        let done = ask.answer.clone();
        let say = |text: &str| drop(done.send(text.as_bytes().to_vec()));
        // SAFETY: everything here runs on the main thread, on objects that this struct keeps alive.
        unsafe {
            match ask.path.as_str() {
                "/load" => self.load(&ask),
                "/unload" => {
                    let context = self.context.borrow_mut().take();
                    let result = context.map(|c| self.controller.unloadExtensionContext_error(&c));
                    say(&format!("{result:?}"));
                }
                "/state" => say(&self.state()),
                "/action" => {
                    let tab = self.browser.active_tab();
                    if let Some(context) = &*self.context.borrow() {
                        context.performActionForTab(tab.as_deref().map(ProtocolObject::from_ref));
                    }
                    say("ok");
                }
                "/close-popup" => {
                    if let Some(action) = self.delegate.ivars().popup.borrow_mut().take() {
                        action.closePopup();
                    }
                    say("ok");
                }
                "/tab" => {
                    let index = ask.get("n").and_then(|n| n.parse().ok()).unwrap_or(0).min(self.webviews.len() - 1);
                    let before = self.browser.active_tab();
                    self.browser.ivars().active.set(index);
                    for (i, view) in self.webviews.iter().enumerate() {
                        let _ = view.set_visible(i == index);
                    }
                    if let Some(tab) = self.browser.active_tab() {
                        let before = before.as_deref().map(ProtocolObject::from_ref);
                        self.controller.didActivateTab_previousActiveTab(ProtocolObject::from_ref(&*tab), before);
                    }
                    say("ok");
                }
                "/command" => {
                    let wanted = ask.get("id").unwrap_or_default();
                    let context = self.context.borrow();
                    let commands = context.as_ref().map(|c| c.commands().to_vec()).unwrap_or_default();
                    match commands.iter().find(|c| c.identifier().to_string() == wanted) {
                        Some(command) => {
                            context.as_ref().expect("has commands").performCommand(command);
                            say("ok");
                        }
                        None => say(&format!("{:?}", commands.iter().map(|c| c.identifier().to_string()).collect::<Vec<_>>())),
                    }
                }
                "/js" | "/picture" | "/click" => {
                    let Some(view) = self.view(ask.get("in").unwrap_or("page")) else { return say("there is no such view") };
                    match ask.path.as_str() {
                        "/js" => self.script(&view, &ask),
                        "/picture" => picture(&view, ask.get("file").unwrap_or("/dev/null").to_string(), done),
                        _ => {
                            let at = |name| ask.get(name).and_then(|v| v.parse().ok()).unwrap_or(0.0);
                            click(&view, at("x"), at("y"));
                            say("ok");
                        }
                    }
                }
                _ => say("unknown command"),
            }
        }
    }

    unsafe fn view(&self, name: &str) -> Option<Retained<WKWebView>> {
        unsafe {
            match name {
                "page" => self.browser.active_tab().map(|t| t.ivars().view.clone()),
                "popup" => {
                    let tab = self.browser.active_tab();
                    let context = self.context.borrow().clone()?;
                    context.actionForTab(tab.as_deref().map(ProtocolObject::from_ref))?.popupWebView()
                }
                "background" => {
                    // Private, and only for looking inside: Desk does not need it.
                    let context = self.context.borrow().clone()?;
                    let known: Bool = msg_send![&*context, respondsToSelector: sel!(_backgroundWebView)];
                    if known.as_bool() { msg_send![&*context, _backgroundWebView] } else { None }
                }
                _ => None,
            }
        }
    }

    /// `dir`: the unpacked extension. `grant=no`: nothing is allowed, as before the person says yes. `also`: optional
    /// permissions to allow as well, with commas.
    unsafe fn load(&self, ask: &Ask) {
        let url = NSURL::fileURLWithPath(&NSString::from_str(ask.get("dir").unwrap_or_default()));
        let id = ask.get("id").unwrap_or("probe-extension").to_string();
        let grant = ask.get("grant") != Some("no");
        let also: Vec<String> = ask.get("also").unwrap_or_default().split(',').filter(|p| !p.is_empty()).map(Into::into).collect();
        let (controller, kept, answer) = (self.controller.clone(), self.context.clone(), ask.answer.clone());
        let ready = RcBlock::new(move |extension: *mut WKWebExtension, error: *mut NSError| {
            let say = |text: String| drop(answer.send(text.into_bytes()));
            // SAFETY: WebKit gives an extension or an error, on the main thread.
            unsafe {
                let Some(extension) = extension.as_ref() else { return say(format!("not an extension: {:?}", error.as_ref())) };
                let context = WKWebExtensionContext::contextForExtension(extension);
                context.setUniqueIdentifier(&NSString::from_str(&id));
                context.setInspectable(true);
                if grant {
                    for permission in extension.requestedPermissions().iter() {
                        context.setPermissionStatus_forPermission(WKWebExtensionContextPermissionStatus::GrantedExplicitly, &permission);
                    }
                    for permission in &also {
                        let permission = NSString::from_str(permission);
                        context.setPermissionStatus_forPermission(WKWebExtensionContextPermissionStatus::GrantedExplicitly, &permission);
                    }
                    for pattern in extension.allRequestedMatchPatterns().iter() {
                        context.setPermissionStatus_forMatchPattern(WKWebExtensionContextPermissionStatus::GrantedExplicitly, &pattern);
                    }
                }
                let loaded = controller.loadExtensionContext_error(&context);
                let answer = answer.clone();
                *kept.borrow_mut() = Some(context.clone());
                if loaded.is_err() || !extension.hasBackgroundContent() {
                    return say(format!("loaded: {loaded:?}, no background"));
                }
                context.loadBackgroundContentWithCompletionHandler(&RcBlock::new(move |error: *mut NSError| {
                    let _ = answer.send(format!("loaded: {loaded:?}, background error: {:?}", error.as_ref()).into_bytes());
                }));
            }
        });
        // SAFETY: a file address and a block with the types from Apple's header.
        unsafe {
            // An extension for Safari comes inside a Mac app, as a signed bundle.
            match ask.get("dir").filter(|dir| dir.ends_with(".appex")).and_then(|_| NSBundle::bundleWithURL(&url)) {
                Some(bundle) => WKWebExtension::extensionWithAppExtensionBundle_completionHandler(&bundle, &ready, self.mtm),
                None => WKWebExtension::extensionWithResourceBaseURL_completionHandler(&url, &ready, self.mtm),
            }
        };
    }

    unsafe fn state(&self) -> String {
        let mut out = Vec::new();
        if let Some(context) = &*self.context.borrow() {
            // SAFETY: getters.
            unsafe {
                let extension = context.webExtension();
                let text = |s: Option<Retained<NSString>>| s.map(|s| s.to_string()).unwrap_or_default();
                out.push(format!(
                    "extension: {} {} (manifest {}), loaded: {}, base: {}",
                    text(extension.displayName()),
                    text(extension.displayVersion()),
                    extension.manifestVersion(),
                    context.isLoaded(),
                    address(Some(context.baseURL())),
                ));
                out.push(format!("requested: {}", names(&extension.requestedPermissions())));
                out.push(format!("optional: {}", names(&extension.optionalPermissions())));
                out.push(format!("granted: {}", names(&context.currentPermissions())));
                out.push(format!("all hosts: {}, content scripts: {}", context.hasAccessToAllHosts(), context.hasInjectedContent()));
                for error in extension.errors().iter().chain(context.errors().iter()) {
                    out.push(format!("error: {}", error.localizedDescription()));
                }
                let tab = self.browser.active_tab();
                if let Some(action) = context.actionForTab(tab.as_deref().map(ProtocolObject::from_ref)) {
                    let icon = action.iconForSize(NSSize::new(19.0, 19.0)).is_some();
                    out.push(format!("button: '{}', badge '{}', icon: {icon}, popup: {}", action.label(), action.badgeText(), action.presentsPopup()));
                }
            }
        }
        out.extend(self.delegate.ivars().log.borrow().iter().map(|line| format!("log: {line}")));
        out.join("\n")
    }

    /// The body is the inside of an async function that returns text.
    unsafe fn script(&self, view: &WKWebView, ask: &Ask) {
        let answer = ask.answer.clone();
        let done = RcBlock::new(move |value: *mut AnyObject, error: *mut NSError| {
            // SAFETY: WebKit gives a value or an error.
            let text = match unsafe { (value.as_ref(), error.as_ref()) } {
                (_, Some(error)) => format!("error: {} {:?}", error.localizedDescription(), error.userInfo()),
                (Some(value), None) => value.downcast_ref::<NSString>().map_or_else(|| format!("{value:?}"), |s| s.to_string()),
                (None, None) => "nothing".into(),
            };
            let _ = answer.send(text.into_bytes());
        });
        // SAFETY: main thread; the page's own world, as the scripts of the page itself.
        unsafe {
            view.callAsyncJavaScript_arguments_inFrame_inContentWorld_completionHandler(
                &NSString::from_str(&ask.body),
                None,
                None,
                &WKContentWorld::pageWorld(self.mtm),
                Some(&done),
            );
        }
    }
}

/// Pages keep running behind the windows of other apps, as `watch_occlusion` in `native_browser.rs` does it.
fn stay_awake(view: &WKWebView) {
    // SAFETY: a private setter with one BOOL, asked for first.
    unsafe {
        let known: Bool = msg_send![view, respondsToSelector: sel!(_setWindowOcclusionDetectionEnabled:)];
        if known.as_bool() {
            let _: () = msg_send![view, _setWindowOcclusionDetectionEnabled: Bool::NO];
        }
    }
}

/// A click that the page takes for a real one, without the pointer of the person who works on this Mac.
unsafe fn click(view: &WKWebView, x: f64, y: f64) {
    let Some(window) = view.window() else { return };
    let spot = view.convertPoint_toView(NSPoint::new(x, y), None);
    for kind in [NSEventType::LeftMouseDown, NSEventType::LeftMouseUp] {
        let event = NSEvent::mouseEventWithType_location_modifierFlags_timestamp_windowNumber_context_eventNumber_clickCount_pressure(
            kind,
            spot,
            NSEventModifierFlags::empty(),
            0.0,
            window.windowNumber(),
            None,
            0,
            1,
            1.0,
        );
        if let Some(event) = event {
            if kind == NSEventType::LeftMouseDown { view.mouseDown(&event) } else { view.mouseUp(&event) }
        }
    }
}

unsafe fn picture(view: &WKWebView, file: String, answer: Sender<Vec<u8>>) {
    let done = RcBlock::new(move |image: *mut NSImage, error: *mut NSError| {
        // SAFETY: WebKit gives a picture or an error.
        let png: Option<Retained<NSData>> = unsafe { image.as_ref() }
            .and_then(|image| image.TIFFRepresentation())
            .and_then(|tiff| NSBitmapImageRep::initWithData(NSBitmapImageRep::alloc(), &tiff))
            // SAFETY: no properties are given.
            .and_then(|bits| unsafe { bits.representationUsingType_properties(NSBitmapImageFileType::PNG, &NSDictionary::new()) });
        let text = match png {
            Some(png) => format!("{:?} {} bytes", std::fs::write(&file, png.to_vec()), png.len()),
            None => format!("no picture: {:?}", unsafe { error.as_ref() }),
        };
        let _ = answer.send(text.into_bytes());
    });
    // SAFETY: main thread, no special configuration.
    unsafe { view.takeSnapshotWithConfiguration_completionHandler(None, &done) };
}
