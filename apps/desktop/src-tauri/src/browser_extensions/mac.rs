//! The part of a browser that WebKit's extensions need: tabs, a window, the popup of the button and the permissions.
//! `probes/web-extensions` has the measurements behind the odd-looking parts.
//!
//! macOS before 15.4 has none of these classes: nothing here may touch one before `supported()` said yes.

use super::{Look, Record, ask, live, records, told};
use crate::native_browser::{self as pages, WindowConfig};
use crate::preview::Bounds;
use base64::Engine;
use block2::{DynBlock, RcBlock};
use objc2::rc::{Retained, Weak};
use objc2::runtime::{AnyClass, AnyObject, NSObject, NSObjectProtocol, ProtocolObject};
use objc2::{DefinedClass, MainThreadMarker, MainThreadOnly, Message, class, define_class, msg_send};
use objc2_app_kit::{NSImage, NSPasteboard, NSView};
use objc2_foundation::{
    NSArray, NSBundle, NSData, NSDate, NSDictionary, NSError, NSPoint, NSProcessInfo, NSRect, NSRectEdge, NSSet, NSSize, NSString, NSTimer, NSURL,
    NSUUID, ns_string,
};
use objc2_web_kit::*;
use std::cell::{Cell, RefCell};
use std::collections::{BTreeMap, HashMap};
use std::path::Path;
use std::ptr::{NonNull, null_mut};
use std::rc::Rc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc;
use std::time::Duration;
use tauri::{AppHandle, Manager, Url};
use tauri_plugin_dialog::DialogExt;

/// Fixed, so WebKit finds the data of the extensions after a restart.
const DATA: [u8; 16] = *b"desk2-extensions";
/// What the pages of the extensions themselves save. Apart from the sites the person visits.
const PAGES: [u8; 16] = *b"desk2-ext-pages.";
const PATIENCE: Duration = Duration::from_secs(20);
/// For the first start of the background of an extension.
const BACKGROUND: Duration = Duration::from_secs(5);

type Context = Retained<WKWebExtensionContext>;
type AnyTab = ProtocolObject<dyn WKWebExtensionTab>;
type AnyWindow = ProtocolObject<dyn WKWebExtensionWindow>;
type Done = DynBlock<dyn Fn(*mut NSError)>;

pub fn supported() -> bool {
    AnyClass::get(c"WKWebExtensionController").is_some()
}

pub fn system_version() -> String {
    let v = NSProcessInfo::processInfo().operatingSystemVersion();
    format!("{}.{}", v.majorVersion, v.minorVersion)
}

/// Runs `f` on the main thread (at once, when this is it) and waits for what it sends. An answer that comes only
/// later must not be waited for on the main thread.
fn on_main<T: Send + 'static>(app: &AppHandle, f: impl FnOnce(MainThreadMarker, mpsc::Sender<T>) + Send + 'static) -> Option<T> {
    on_main_within(PATIENCE, app, f)
}

fn on_main_within<T: Send + 'static>(patience: Duration, app: &AppHandle, f: impl FnOnce(MainThreadMarker, mpsc::Sender<T>) + Send + 'static) -> Option<T> {
    let (tx, rx) = mpsc::channel();
    app.run_on_main_thread(move || {
        if let Some(main) = MainThreadMarker::new() {
            f(main, tx);
        }
    })
    .ok()?;
    rx.recv_timeout(patience).ok()
}

fn late() -> String {
    tr!("system nie odpowiedział na czas", "the system did not answer in time").into()
}

fn said(error: *mut NSError) -> String {
    // SAFETY: WebKit gives an error that lives during the call, or nothing.
    unsafe { error.as_ref() }.map(|e| e.localizedDescription().to_string()).unwrap_or_default()
}

fn failed(text: &str) -> Retained<NSError> {
    let info = NSDictionary::from_slices(&[ns_string!("NSLocalizedDescription")], &[&*NSString::from_str(text) as &AnyObject]);
    // SAFETY: a domain of our own and the documented key with a text.
    unsafe { NSError::errorWithDomain_code_userInfo(ns_string!("desk.browser-extensions"), 1, Some(&info)) }
}

fn finish(done: &Done, result: Result<(), String>) {
    match result {
        Ok(()) => done.call((null_mut(),)),
        Err(text) => done.call((Retained::as_ptr(&failed(&text)).cast_mut(),)),
    }
}

fn address(url: &NSURL) -> String {
    url.absoluteString().map(|s| s.to_string()).unwrap_or_default()
}

// ── Reading an extension ────────────────────────────────────────────────────

/// The maker and the team of a signature that macOS accepts.
fn signature(path: &Path) -> Option<(String, String)> {
    let codesign = |args: &[&str]| crate::background::command("/usr/bin/codesign").args(args).arg(path).output().ok();
    // Signed under Apple's own certificate, and nothing changed since.
    if !codesign(&["--verify", "--strict", "-R=anchor apple generic"])?.status.success() {
        return None;
    }
    let said = String::from_utf8_lossy(&codesign(&["--display", "--verbose=2"])?.stderr).into_owned();
    let (maker, team) = signer(&said)?;
    // The App Store signs with its own name and writes the seller beside the app.
    let app = path.ancestors().find(|p| p.extension().is_some_and(|e| e == "app"));
    let seller = || {
        let out = crate::background::command("/usr/bin/xattr").args(["-p", "com.apple.appstore.vendor_name"]).arg(app?).output().ok()?;
        Some(String::from_utf8_lossy(&out.stdout).trim_matches(['\0', '\n', ' ']).to_string()).filter(|s| !s.is_empty())
    };
    Some((maker.or_else(seller).unwrap_or_else(|| team.clone()), team))
}

/// From the words of `codesign`: the name on the certificate, unless it is the App Store, and the team.
fn signer(said: &str) -> Option<(Option<String>, String)> {
    let line = |key: &str| said.lines().find_map(|l| l.strip_prefix(key)).map(str::trim);
    let team = line("TeamIdentifier=").filter(|t| *t != "not set")?.to_string();
    let maker = line("Authority=")
        .and_then(|a| a.split_once(": "))
        .map(|(_, name)| name.trim_end_matches(&format!(" ({team})")).trim().to_string());
    Some((maker, team))
}

pub fn look(app: &AppHandle, path: &Path) -> Result<Look, String> {
    let packed = path.extension().is_some_and(|e| e == "appex");
    let signed = if packed { signature(path) } else { None };
    let of_main = path.to_path_buf();
    let mut look = on_main(app, move |main, tx: mpsc::Sender<Result<Look, String>>| {
        make(&of_main, main, move |made| drop(tx.send(made.map(|extension| describe(&extension)))));
    })
    .unwrap_or_else(|| Err(late()))?;
    look.id = if packed { bundle_id(path).ok_or_else(late)? } else { super::folder_id(path) };
    if look.name.is_empty() {
        look.name = path.file_stem().unwrap_or_default().to_string_lossy().into_owned();
    }
    (look.maker, look.team) = signed.map_or((None, None), |(maker, team)| (Some(maker), Some(team)));
    Ok(look)
}

/// From the file: a bundle that was read once keeps its old words after an update.
fn bundle_id(path: &Path) -> Option<String> {
    let file = NSString::from_str(&path.join("Contents/Info.plist").to_string_lossy());
    // SAFETY: reads a property list; the value is a text or left out.
    let id: Option<Retained<AnyObject>> = unsafe {
        let info: Option<Retained<AnyObject>> = msg_send![class!(NSDictionary), dictionaryWithContentsOfFile: &*file];
        msg_send![&*info?, objectForKey: ns_string!("CFBundleIdentifier")]
    };
    Some(id?.downcast_ref::<NSString>()?.to_string()).filter(|id| !id.is_empty())
}

/// WebKit reads the files. An app's extension keeps its signature: WebKit then checks every file it loads.
fn make(path: &Path, main: MainThreadMarker, then: impl FnOnce(Result<Retained<WKWebExtension>, String>) + 'static) {
    let url = NSURL::fileURLWithPath(&NSString::from_str(&path.to_string_lossy()));
    let then = Cell::new(Some(then));
    let ready = RcBlock::new(move |extension: *mut WKWebExtension, error: *mut NSError| {
        if let Some(then) = then.take() {
            // SAFETY: WebKit gives an extension or an error, on the main thread.
            then(unsafe { Retained::retain(extension) }.ok_or_else(|| said(error)));
        }
    });
    // SAFETY: a file address and a block with the types of Apple's header.
    unsafe {
        match path.extension().filter(|e| *e == "appex").and_then(|_| NSBundle::bundleWithURL(&url)) {
            Some(bundle) => WKWebExtension::extensionWithAppExtensionBundle_completionHandler(&bundle, &ready, main),
            None => WKWebExtension::extensionWithResourceBaseURL_completionHandler(&url, &ready, main),
        }
    }
}

fn describe(extension: &WKWebExtension) -> Look {
    let text = |s: Option<Retained<NSString>>| s.map(|s| s.to_string()).unwrap_or_default();
    let sorted = |mut all: Vec<String>| {
        all.sort();
        all
    };
    // SAFETY: getters.
    unsafe {
        let wanted = extension.allRequestedMatchPatterns();
        let short = text(extension.displayShortName());
        Look {
            name: if short.is_empty() { text(extension.displayName()) } else { short },
            about: text(extension.displayDescription()),
            icon: extension.iconForSize(NSSize::new(64.0, 64.0)).and_then(|image| png(&image)),
            permissions: sorted(extension.requestedPermissions().iter().map(|p| p.to_string()).collect()),
            patterns: sorted(wanted.iter().map(|p| p.string().to_string()).collect()),
            all_sites: wanted.iter().any(|p| p.matchesAllHosts() || p.matchesAllURLs()),
            ..Default::default()
        }
    }
}

fn png(image: &NSImage) -> Option<String> {
    // SAFETY: NSImage -> TIFF -> bitmap -> PNG (type 4), each with its documented types.
    let data: Option<Retained<NSData>> = unsafe {
        let tiff: Option<Retained<NSData>> = msg_send![image, TIFFRepresentation];
        let bitmap: Option<Retained<AnyObject>> = msg_send![class!(NSBitmapImageRep), imageRepWithData: &*tiff?];
        let none: Retained<AnyObject> = msg_send![class!(NSDictionary), dictionary];
        msg_send![&*bitmap?, representationUsingType: 4usize, properties: &*none]
    };
    Some(format!("data:image/png;base64,{}", base64::engine::general_purpose::STANDARD.encode(data?.to_vec())))
}

// ── The browser that WebKit sees ────────────────────────────────────────────

struct TabIvars {
    app: AppHandle,
    id: String,
    /// Weak: a closed tab must not keep its page.
    view: Weak<WKWebView>,
    seen: RefCell<(String, String, bool)>,
}

define_class!(
    // SAFETY: NSObject has no requirements for subclasses and there is no Drop.
    #[unsafe(super(NSObject))]
    #[thread_kind = MainThreadOnly]
    #[name = "DeskExtensionTab"]
    #[ivars = TabIvars]
    struct Tab;

    unsafe impl NSObjectProtocol for Tab {}

    unsafe impl WKWebExtensionTab for Tab {
        #[unsafe(method_id(webViewForWebExtensionContext:))]
        fn web_view(&self, _context: &WKWebExtensionContext) -> Option<Retained<WKWebView>> {
            self.ivars().view.load()
        }

        #[unsafe(method_id(windowForWebExtensionContext:))]
        fn window(&self, _context: &WKWebExtensionContext) -> Option<Retained<AnyWindow>> {
            host().map(|host| ProtocolObject::from_retained(host.window.clone()))
        }

        #[unsafe(method(activateForWebExtensionContext:completionHandler:))]
        fn activate(&self, _context: &WKWebExtensionContext, done: &Done) {
            finish(done, pages::activate(&self.ivars().app, &self.ivars().id));
        }

        #[unsafe(method(closeForWebExtensionContext:completionHandler:))]
        fn close(&self, context: &WKWebExtensionContext, done: &Done) {
            // Its own pages only: the pages of the person are theirs to close.
            let own = pages::extension_of(&self.ivars().id).is_some_and(|id| id == id_of(context));
            finish(done, if own { Ok(()) } else { Err("Desk closes only the extension's own pages.".into()) });
            if own {
                let (app, id) = (self.ivars().app.clone(), self.ivars().id.clone());
                // Not at once: the script of the page still runs.
                tauri::async_runtime::spawn(async move { pages::close(&app, &id) });
            }
        }
    }
);

define_class!(
    // SAFETY: as above.
    #[unsafe(super(NSObject))]
    #[thread_kind = MainThreadOnly]
    #[name = "DeskExtensionWindow"]
    /// All pages that may have extensions, as one window. Its current tab is the one the person looks at.
    struct Window;

    unsafe impl NSObjectProtocol for Window {}

    unsafe impl WKWebExtensionWindow for Window {
        #[unsafe(method_id(tabsForWebExtensionContext:))]
        fn tabs(&self, _context: &WKWebExtensionContext) -> Retained<NSArray<AnyTab>> {
            let tabs: Vec<_> = host().map(|h| h.tabs.borrow().clone()).unwrap_or_default().into_iter().map(ProtocolObject::from_retained).collect();
            NSArray::from_retained_slice(&tabs)
        }

        #[unsafe(method_id(activeTabForWebExtensionContext:))]
        fn active(&self, _context: &WKWebExtensionContext) -> Option<Retained<AnyTab>> {
            host().and_then(|h| h.active_tab()).map(ProtocolObject::from_retained)
        }
    }
);

struct DelegateIvars {
    app: AppHandle,
}

define_class!(
    // SAFETY: as above.
    #[unsafe(super(NSObject))]
    #[thread_kind = MainThreadOnly]
    #[name = "DeskExtensionDelegate"]
    #[ivars = DelegateIvars]
    struct Delegate;

    unsafe impl NSObjectProtocol for Delegate {}

    unsafe impl WKWebExtensionControllerDelegate for Delegate {
        #[unsafe(method_id(webExtensionController:openWindowsForExtensionContext:))]
        fn windows(&self, _controller: &WKWebExtensionController, _context: &WKWebExtensionContext) -> Retained<NSArray<AnyWindow>> {
            let window: Vec<_> = host().map(|h| ProtocolObject::from_retained(h.window.clone())).into_iter().collect();
            NSArray::from_retained_slice(&window)
        }

        #[unsafe(method_id(webExtensionController:focusedWindowForExtensionContext:))]
        fn focused(&self, _controller: &WKWebExtensionController, _context: &WKWebExtensionContext) -> Option<Retained<AnyWindow>> {
            host().map(|h| ProtocolObject::from_retained(h.window.clone()))
        }

        #[unsafe(method(webExtensionController:openNewTabUsingConfiguration:forExtensionContext:completionHandler:))]
        fn new_tab(
            &self,
            _controller: &WKWebExtensionController,
            wanted: &WKWebExtensionTabConfiguration,
            context: &WKWebExtensionContext,
            done: &DynBlock<dyn Fn(*mut AnyTab, *mut NSError)>,
        ) {
            // SAFETY: getters.
            let (url, front) = unsafe { (wanted.url(), wanted.shouldBeActive()) };
            match open(&self.ivars().app, context, url, front) {
                Ok(tab) => done.call((Retained::as_ptr(&ProtocolObject::from_retained(tab)).cast_mut(), null_mut())),
                Err(e) => done.call((null_mut(), Retained::as_ptr(&failed(&e)).cast_mut())),
            }
        }

        /// Desk has one window, so a window of an extension becomes a tab.
        #[unsafe(method(webExtensionController:openNewWindowUsingConfiguration:forExtensionContext:completionHandler:))]
        fn new_window(
            &self,
            _controller: &WKWebExtensionController,
            wanted: &WKWebExtensionWindowConfiguration,
            context: &WKWebExtensionContext,
            done: &DynBlock<dyn Fn(*mut AnyWindow, *mut NSError)>,
        ) {
            // SAFETY: a getter.
            let url = unsafe { wanted.tabURLs() }.firstObject();
            match (open(&self.ivars().app, context, url, true), host()) {
                (Ok(_), Some(host)) => done.call((Retained::as_ptr(&ProtocolObject::from_retained(host.window.clone())).cast_mut(), null_mut())),
                (Err(e), _) => done.call((null_mut(), Retained::as_ptr(&failed(&e)).cast_mut())),
                _ => done.call((null_mut(), null_mut())),
            }
        }

        #[unsafe(method(webExtensionController:openOptionsPageForExtensionContext:completionHandler:))]
        fn options(&self, _controller: &WKWebExtensionController, context: &WKWebExtensionContext, done: &Done) {
            // SAFETY: a getter.
            let url = unsafe { context.optionsPageURL() };
            finish(done, open(&self.ivars().app, context, url, true).map(drop));
        }

        #[unsafe(method(webExtensionController:promptForPermissions:inTab:forExtensionContext:completionHandler:))]
        fn ask_permissions(
            &self,
            _controller: &WKWebExtensionController,
            permissions: &NSSet<WKWebExtensionPermission>,
            _tab: Option<&AnyTab>,
            context: &WKWebExtensionContext,
            done: &DynBlock<dyn Fn(NonNull<NSSet<WKWebExtensionPermission>>, *mut NSDate)>,
        ) {
            let (done, all) = (done.copy(), permissions.retain());
            let mut names: Vec<String> = permissions.iter().map(|p| p.to_string()).collect();
            names.sort();
            wait(&self.ivars().app, context, None, names, Box::new(move |ok| {
                let allowed = if ok { all } else { NSSet::new() };
                done.call((NonNull::from(&*allowed), null_mut()));
            }));
        }

        #[unsafe(method(webExtensionController:promptForPermissionToAccessURLs:inTab:forExtensionContext:completionHandler:))]
        fn ask_addresses(
            &self,
            _controller: &WKWebExtensionController,
            urls: &NSSet<NSURL>,
            _tab: Option<&AnyTab>,
            context: &WKWebExtensionContext,
            done: &DynBlock<dyn Fn(NonNull<NSSet<NSURL>>, *mut NSDate)>,
        ) {
            // One question names one site. The others are refused now, and asked about when the person goes there.
            let site = urls.iter().find_map(|u| site_of(&address(&u)));
            let mine: Vec<_> = urls.iter().filter(|u| site_of(&address(u)) == site).collect();
            let (done, all) = (done.copy(), NSSet::from_retained_slice(&mine));
            let reply: Reply = Box::new(move |ok| {
                let allowed = if ok { all } else { NSSet::new() };
                done.call((NonNull::from(&*allowed), null_mut()));
            });
            match site {
                Some(site) => wait(&self.ivars().app, context, Some(site), Vec::new(), reply),
                None => reply(false),
            }
        }

        #[unsafe(method(webExtensionController:promptForPermissionMatchPatterns:inTab:forExtensionContext:completionHandler:))]
        fn ask_patterns(
            &self,
            _controller: &WKWebExtensionController,
            _patterns: &NSSet<WKWebExtensionMatchPattern>,
            _tab: Option<&AnyTab>,
            _context: &WKWebExtensionContext,
            done: &DynBlock<dyn Fn(NonNull<NSSet<WKWebExtensionMatchPattern>>, *mut NSDate)>,
        ) {
            // More sites than the person agreed to: Desk asks about each when they open it.
            done.call((NonNull::from(&*NSSet::new()), null_mut()));
        }

        #[unsafe(method(webExtensionController:presentPopupForAction:forExtensionContext:completionHandler:))]
        fn show_popup(&self, _controller: &WKWebExtensionController, action: &WKWebExtensionAction, _context: &WKWebExtensionContext, done: &Done) {
            finish(done, host().map_or(Err(String::new()), |host| host.show(action)));
        }

        #[unsafe(method(webExtensionController:sendMessage:toApplicationWithIdentifier:forExtensionContext:replyHandler:))]
        fn message(
            &self,
            _controller: &WKWebExtensionController,
            message: &AnyObject,
            to: Option<&NSString>,
            context: &WKWebExtensionContext,
            reply: &DynBlock<dyn Fn(*mut AnyObject, *mut NSError)>,
        ) {
            // Only the real one: it gets back a password that it copied.
            let real = super::record(&id_of(context)).is_ok_and(|r| super::is_bitwarden(&r.id, r.team.as_deref()));
            if !real || to.is_none_or(|to| to.to_string() != "com.bitwarden.desktop") {
                let refused = failed("Desk cannot reach the app of this extension.");
                return reply.call((null_mut(), Retained::as_ptr(&refused).cast_mut()));
            }
            for_bitwarden(&self.ivars().app, context, message, reply);
        }

        #[unsafe(method(webExtensionController:connectUsingMessagePort:forExtensionContext:completionHandler:))]
        fn connect(&self, _controller: &WKWebExtensionController, _port: &WKWebExtensionMessagePort, _context: &WKWebExtensionContext, done: &Done) {
            finish(done, Err("Desk cannot reach the app of this extension.".into()));
        }
    }
);

struct Host {
    controller: Retained<WKWebExtensionController>,
    /// The controller holds it only weakly.
    _delegate: Retained<Delegate>,
    window: Retained<Window>,
    loaded: RefCell<BTreeMap<String, Context>>,
    tabs: RefCell<Vec<Retained<Tab>>>,
    active: RefCell<Option<String>>,
    /// What waits for the answer to a question.
    replies: RefCell<HashMap<u64, Vec<Reply>>>,
    /// Under what the popup opens.
    anchor: RefCell<Option<(Retained<NSView>, NSRect)>>,
    popup: RefCell<Option<Retained<WKWebExtensionAction>>>,
    /// What an extension put on the clipboard through Desk.
    copied: RefCell<Option<String>>,
}

type Reply = Box<dyn FnOnce(bool)>;

thread_local! {
    static HOST: RefCell<Option<Rc<Host>>> = const { RefCell::new(None) };
}
/// Is there a host to tell about the tabs? Known on every thread.
static HOSTED: AtomicBool = AtomicBool::new(false);

/// WebKit calls back while Desk calls it, so nobody may hold a borrow of the host's cells during a call to WebKit.
fn host() -> Option<Rc<Host>> {
    HOST.with_borrow(Clone::clone)
}

fn host_or_new(app: &AppHandle, main: MainThreadMarker) -> Rc<Host> {
    if let Some(host) = host() {
        return host;
    }
    // SAFETY: WebKit objects made and set up on the main thread, each with the types of Apple's headers.
    let host = unsafe {
        let setup = WKWebExtensionControllerConfiguration::configurationWithIdentifier(&NSUUID::from_bytes(DATA), main);
        // Extensions look for Safari in the name of the browser, and Bitwarden does not start without it.
        let agent = pages::user_agent();
        let name = agent.find("Version/").map_or("", |at| &agent[at..]);
        setup.webViewConfiguration().setApplicationNameForUserAgent(Some(&NSString::from_str(name)));
        setup.setDefaultWebsiteDataStore(Some(&WKWebsiteDataStore::dataStoreForIdentifier(&NSUUID::from_bytes(PAGES), main)));
        let controller = WKWebExtensionController::initWithConfiguration(main.alloc(), &setup);
        let delegate = Delegate::alloc(main).set_ivars(DelegateIvars { app: app.clone() });
        let delegate: Retained<Delegate> = msg_send![super(delegate), init];
        let window: Retained<Window> = msg_send![super(Window::alloc(main).set_ivars(())), init];
        controller.setDelegate(Some(ProtocolObject::from_ref(&*delegate)));
        Rc::new(Host {
            controller,
            _delegate: delegate,
            window,
            loaded: RefCell::default(),
            tabs: RefCell::default(),
            active: RefCell::default(),
            replies: RefCell::default(),
            anchor: RefCell::default(),
            popup: RefCell::default(),
            copied: RefCell::default(),
        })
    };
    HOST.set(Some(host.clone()));
    HOSTED.store(true, Ordering::Release);
    host
}

fn id_of(context: &WKWebExtensionContext) -> String {
    // SAFETY: a getter.
    unsafe { context.uniqueIdentifier() }.to_string()
}

fn site_of(address: &str) -> Option<String> {
    Url::parse(address).ok().filter(|u| matches!(u.scheme(), "http" | "https"))?.host_str().map(str::to_lowercase)
}

/// All pages of one site.
fn pages_of(site: &str, main: MainThreadMarker) -> Option<Retained<WKWebExtensionMatchPattern>> {
    // SAFETY: a text; WebKit answers with nothing when it is not a pattern.
    unsafe { WKWebExtensionMatchPattern::matchPatternWithString(&NSString::from_str(&format!("*://{site}/*")), main) }
}

const YES: WKWebExtensionContextPermissionStatus = WKWebExtensionContextPermissionStatus::GrantedExplicitly;

impl Host {
    fn tab(&self, id: &str) -> Option<Retained<Tab>> {
        self.tabs.borrow().iter().find(|t| t.ivars().id == id).cloned()
    }

    fn active_tab(&self) -> Option<Retained<Tab>> {
        let id = self.active.borrow().clone()?;
        self.tab(&id)
    }

    fn context(&self, id: &str) -> Option<Context> {
        self.loaded.borrow().get(id).cloned()
    }

    /// Gives the extension what the person agreed to, and nothing else.
    fn load(&self, record: &Record, extension: &WKWebExtension, main: MainThreadMarker) -> Result<(), String> {
        // SAFETY: main thread, types of Apple's headers.
        unsafe {
            let context = WKWebExtensionContext::contextForExtension(extension);
            context.setUniqueIdentifier(&NSString::from_str(&record.id));
            context.setInspectable(cfg!(debug_assertions));
            for permission in extension.requestedPermissions().iter().chain(extension.optionalPermissions().iter()) {
                if record.permissions.contains(&permission.to_string()) {
                    context.setPermissionStatus_forPermission(YES, &permission);
                }
            }
            if record.everywhere {
                for pattern in extension.allRequestedMatchPatterns().iter() {
                    if record.patterns.contains(&pattern.string().to_string()) {
                        context.setPermissionStatus_forMatchPattern(YES, &pattern);
                    }
                }
            }
            for pattern in record.hosts.iter().filter_map(|site| pages_of(site, main)) {
                context.setPermissionStatus_forMatchPattern(YES, &pattern);
            }
            // WebKit asks it for tabs during the load, and the first messages may need it.
            self.loaded.borrow_mut().insert(record.id.clone(), context.clone());
            self.controller.loadExtensionContext_error(&context).map_err(|e| {
                self.loaded.borrow_mut().remove(&record.id);
                e.localizedDescription().to_string()
            })
        }
    }

    fn show(&self, action: &WKWebExtensionAction) -> Result<(), String> {
        let anchor = self.anchor.borrow().clone().or_else(|| {
            let view: Retained<NSView> = Retained::into_super(self.active_tab()?.ivars().view.load()?);
            let width = view.bounds().size.width;
            Some((view, NSRect::new(NSPoint::new(width - 40.0, 0.0), NSSize::new(24.0, 1.0))))
        });
        // An unseen window cannot carry it, and AppKit would end the app.
        let Some((view, at)) = anchor.filter(|(view, _)| view.window().is_some()) else { return Err("There is no place for the popup.".into()) };
        // SAFETY: main thread, a view in a window.
        unsafe {
            let popover = action.popupPopover().ok_or("The extension has no popup.")?;
            let under = if view.isFlipped() { NSRectEdge::MaxY } else { NSRectEdge::MinY };
            *self.popup.borrow_mut() = Some(action.retain());
            popover.showRelativeToRect_ofView_preferredEdge(at, &view, under);
        }
        Ok(())
    }

    fn settle(&self, ask: u64, ok: bool) {
        let replies = self.replies.borrow_mut().remove(&ask).unwrap_or_default();
        replies.into_iter().for_each(|reply| reply(ok));
    }

    /// In the "ask" mode: does an extension want the page the person looks at, which nobody asked them about yet?
    fn ask_about_page(&self) -> bool {
        let Some(tab) = self.active_tab() else { return false };
        let page = tab.ivars().seen.borrow().0.clone();
        let Some(site) = site_of(&page) else { return false };
        let Some(url) = NSURL::URLWithString(&NSString::from_str(&page)) else { return false };
        let mut asked = false;
        for record in records().into_iter().filter(|r| r.enabled && !r.everywhere && !r.hosts.contains(&site)) {
            let Some(context) = self.context(&record.id) else { continue };
            // SAFETY: getters.
            let wants = unsafe { context.webExtension().allRequestedMatchPatterns().iter().any(|p| p.matchesURL(Some(&url))) };
            if wants && !live().refused.contains(&(record.id.clone(), site.clone())) {
                let before = live().last_ask;
                asked |= ask(&record.id, &record.name, Some(site.clone()), Vec::new()) > before;
            }
        }
        asked
    }
}

/// A question of WebKit waits for the person; the same one is asked once.
fn wait(app: &AppHandle, context: &WKWebExtensionContext, site: Option<String>, permissions: Vec<String>, reply: Reply) {
    let id = id_of(context);
    let refused = site.as_ref().is_some_and(|site| live().refused.contains(&(id.clone(), site.clone())));
    let record = records().into_iter().find(|r| r.id == id);
    let (Some(host), Some(record), false) = (host(), record, refused) else { return reply(false) };
    let number = ask(&id, &record.name, site, permissions);
    host.replies.borrow_mut().entry(number).or_default().push(reply);
    told(app);
}

/// An extension opens a page: its own, or one of the web.
fn open(app: &AppHandle, context: &WKWebExtensionContext, url: Option<Retained<NSURL>>, front: bool) -> Result<Retained<Tab>, String> {
    let url = url.map(|u| address(&u)).unwrap_or_default();
    // SAFETY: getters.
    let (base, config) = unsafe { (address(&context.baseURL()), context.webViewConfiguration()) };
    let own = if url.starts_with(&base) {
        let config = config.ok_or("The extension does not run.")?;
        Some((id_of(context), WindowConfig::new(Retained::into_super(Retained::into_super(config)))))
    } else {
        site_of(&url).ok_or("Desk opens only pages of the web here.")?;
        None
    };
    let id = pages::open_for_extension(app, &url, own, front)?;
    host().and_then(|h| h.tab(&id)).ok_or_else(|| "The page was not opened.".into())
}

// ── What the app of Bitwarden does for its extension ────────────────────────

/// In Safari these go to the app that the extension came with. Desk answers in its place, as far as a browser can;
/// what needs the app itself (Touch ID) gets no answer, and the extension then offers the other ways.
fn for_bitwarden(app: &AppHandle, context: &WKWebExtensionContext, message: &AnyObject, reply: &DynBlock<dyn Fn(*mut AnyObject, *mut NSError)>) {
    let text = |key: &NSString| -> Option<String> {
        let fields = message.downcast_ref::<NSDictionary>()?;
        // SAFETY: a dictionary from JSON has texts as its keys.
        let value: Option<Retained<AnyObject>> = unsafe { msg_send![fields, objectForKey: key] };
        Some(value?.downcast_ref::<NSString>()?.to_string())
    };
    let nothing = || reply.call((null_mut(), null_mut()));
    match text(ns_string!("command")).as_deref() {
        // Asked again and again to keep the background page awake. Its own app answers after ten seconds; an answer
        // at once makes a loop that takes a whole processor.
        Some("sleep") => {
            let reply = reply.copy();
            let later = RcBlock::new(move |_: NonNull<NSTimer>| reply.call((null_mut(), null_mut())));
            // SAFETY: the timer runs on this, the main, thread.
            unsafe { NSTimer::scheduledTimerWithTimeInterval_repeats_block(10.0, false, &later) };
        }
        Some("copyToClipboard") => {
            let value = text(ns_string!("data")).unwrap_or_default();
            copy(&value);
            if let Some(host) = host() {
                *host.copied.borrow_mut() = Some(value);
            }
            nothing();
        }
        // It wants to know whether its password is still there, to clear it. What the person copied is not its business.
        Some("readFromClipboard") => {
            // SAFETY: reads the text of the clipboard.
            let now: Option<Retained<NSString>> = unsafe { msg_send![&*NSPasteboard::generalPasteboard(), stringForType: ns_string!("public.utf8-plain-text")] };
            let now = now.map(|s| s.to_string());
            let mine = host().is_some_and(|h| h.copied.borrow().is_some() && *h.copied.borrow() == now);
            let answer = NSString::from_str(if mine { now.as_deref().unwrap_or_default() } else { "" });
            reply.call((Retained::as_ptr(&answer).cast_mut().cast(), null_mut()));
        }
        Some("downloadFile") => {
            if let Some((name, bytes)) = text(ns_string!("data")).as_deref().and_then(file) {
                let app = app.clone();
                std::thread::spawn(move || {
                    let place = app.dialog().file().set_file_name(name).blocking_save_file();
                    if let Some(place) = place.and_then(|p| p.into_path().ok())
                        && let Err(e) = std::fs::write(&place, bytes)
                    {
                        app.dialog().message(tr!(format!("Nie udało się zapisać pliku. {e}"), format!("The file could not be saved. {e}"))).blocking_show();
                    }
                });
            }
            nothing();
        }
        Some("showPopover") => {
            nothing();
            let tab = host().and_then(|h| h.active_tab());
            // SAFETY: main thread.
            unsafe { context.performActionForTab(tab.as_deref().map(ProtocolObject::from_ref)) };
        }
        _ => nothing(),
    }
}

fn copy(value: &str) {
    let board = NSPasteboard::generalPasteboard();
    let value = NSString::from_str(value);
    // SAFETY: texts under two types; the second tells clipboard managers not to keep this.
    unsafe {
        let _: isize = msg_send![&*board, clearContents];
        for kind in [ns_string!("public.utf8-plain-text"), ns_string!("org.nspasteboard.ConcealedType")] {
            let _: bool = msg_send![&*board, setString: &*value, forType: kind];
        }
    }
}

/// The name and the bytes of a file that the extension wants to save.
fn file(data: &str) -> Option<(String, Vec<u8>)> {
    let wanted: serde_json::Value = serde_json::from_str(data).ok()?;
    let blob = wanted.get("blobData")?.as_str()?;
    let plain = wanted.pointer("/blobOptions/type").and_then(|t| t.as_str()) == Some("text/plain");
    let bytes = if plain { blob.as_bytes().to_vec() } else { base64::engine::general_purpose::STANDARD.decode(blob).ok()? };
    // Only a name: the person picks the folder.
    let name = Path::new(wanted.get("fileName")?.as_str()?).file_name()?.to_string_lossy().into_owned();
    Some((name, bytes))
}

// ── For native_browser.rs ───────────────────────────────────────────────────

/// How to make a page that can have extensions. wry takes the cookies from here too, so they are set here.
pub fn configuration(app: &AppHandle, store: [u8; 16]) -> Option<WindowConfig> {
    if !supported() {
        return None;
    }
    let of_main = app.clone();
    let config = on_main(app, move |main, tx| {
        let host = host_or_new(&of_main, main);
        // SAFETY: a new configuration, set up on the main thread.
        let config = unsafe {
            let config = WKWebViewConfiguration::new(main);
            config.setWebsiteDataStore(&WKWebsiteDataStore::dataStoreForIdentifier(&NSUUID::from_bytes(store), main));
            config.setWebExtensionController(Some(&host.controller));
            config
        };
        let _ = tx.send(Retained::into_raw(config) as usize);
    })? as *mut AnyObject;
    // SAFETY: the pointer of `into_raw` above, taken back once.
    Some(WindowConfig::new(unsafe { Retained::from_raw(config) }?))
}

/// There is a new page with extensions.
pub fn opened(app: &AppHandle, page: &tauri::Webview, id: &str) {
    let (app, id) = (app.clone(), id.to_string());
    let _ = page.with_webview(move |view| {
        let (Some(host), Some(main)) = (host(), MainThreadMarker::new()) else { return };
        // SAFETY: the live WKWebView of this tab, on the main thread.
        let Some(view) = (unsafe { Retained::retain(view.inner().cast::<WKWebView>()) }) else { return };
        let ivars = TabIvars { app, id, view: Weak::from_retained(&view), seen: RefCell::default() };
        // SAFETY: init of NSObject, then WebKit hears about a tab that the window already has.
        unsafe {
            let tab: Retained<Tab> = msg_send![super(Tab::alloc(main).set_ivars(ivars)), init];
            host.tabs.borrow_mut().push(tab.clone());
            host.controller.didOpenTab(ProtocolObject::from_ref(&*tab));
        }
        sync();
    });
}

/// Before the page goes away.
pub fn closed(app: &AppHandle, id: &str) {
    if !HOSTED.load(Ordering::Acquire) {
        return;
    }
    let id = id.to_string();
    let _ = app.run_on_main_thread(move || {
        let Some((host, tab)) = host().and_then(|h| h.tab(&id).map(|tab| (h, tab))) else { return };
        host.tabs.borrow_mut().retain(|t| t.ivars().id != id);
        if host.active.borrow().as_deref() == Some(&id) {
            host.active.take();
        }
        // SAFETY: main thread.
        unsafe { host.controller.didCloseTab_windowIsClosing(ProtocolObject::from_ref(&*tab), false) };
    });
}

/// Something about the tabs may have changed.
pub fn tabs_changed(app: &AppHandle) {
    if HOSTED.load(Ordering::Acquire) {
        let of_main = app.clone();
        let _ = app.run_on_main_thread(move || {
            if sync() {
                told(&of_main);
            }
        });
    }
}

/// Tells WebKit what changed since the last time. True when there is a new question for the person.
fn sync() -> bool {
    let Some(host) = host() else { return false };
    let (now, active) = pages::extended_tabs();
    for page in now {
        let Some(tab) = host.tab(&page.id) else { continue };
        let before = tab.ivars().seen.replace((page.url.clone(), page.title.clone(), page.loading));
        let mut changed = WKWebExtensionTabChangedProperties::empty();
        changed.set(WKWebExtensionTabChangedProperties::URL, before.0 != page.url);
        changed.set(WKWebExtensionTabChangedProperties::Title, before.1 != page.title);
        changed.set(WKWebExtensionTabChangedProperties::Loading, before.2 != page.loading);
        if !changed.is_empty() {
            // SAFETY: main thread, a tab that WebKit knows.
            unsafe { host.controller.didChangeTabProperties_forTab(changed, ProtocolObject::from_ref(&*tab)) };
        }
    }
    let active = active.filter(|id| host.tab(id).is_some());
    let before = host.active.replace(active.clone());
    if before != active
        && let Some(tab) = host.active_tab()
    {
        let previous = before.and_then(|id| host.tab(&id));
        // SAFETY: as above.
        unsafe { host.controller.didActivateTab_previousActiveTab(ProtocolObject::from_ref(&*tab), previous.as_deref().map(ProtocolObject::from_ref)) };
    }
    host.ask_about_page()
}

// ── For browser_extensions.rs. None of these on the main thread. ────────────

/// Waits until the background of the extension runs, or cannot. Until its first start WebKit does not know what it
/// listens to, and before the fix of webkit.org/b/317981 it answers a message of a page with nothing. Then the
/// extension, a password manager for example, does not work on the first page until that page is loaded again.
fn wait_for_background(app: &AppHandle, id: &str) {
    let id = id.to_string();
    // An extension may have no background, or a broken one: the pages do not wait longer for it.
    let _ = on_main_within(BACKGROUND, app, move |_, tx: mpsc::Sender<()>| {
        let Some(context) = host().and_then(|h| h.context(&id)) else { return };
        let done = RcBlock::new(move |_: *mut NSError| drop(tx.send(())));
        // SAFETY: main thread, a loaded context and a block with the type of Apple's header.
        unsafe { context.loadBackgroundContentWithCompletionHandler(&done) };
    });
}

pub fn load(app: &AppHandle, record: &Record) -> Result<(), String> {
    let id = record.id.clone();
    let (of_main, record) = (app.clone(), record.clone());
    on_main(app, move |main, tx: mpsc::Sender<Result<(), String>>| {
        let host = host_or_new(&of_main, main);
        if host.context(&record.id).is_some() {
            return drop(tx.send(Ok(())));
        }
        let path = record.path.clone();
        make(&path, main, move |made| drop(tx.send(made.and_then(|extension| host.load(&record, &extension, main)))));
    })
    .unwrap_or_else(|| Err(late()))?;
    wait_for_background(app, &id);
    tabs_changed(app);
    Ok(())
}

pub fn unload(app: &AppHandle, id: &str) -> Result<(), String> {
    // Its own pages first: without it they are only broken ones.
    pages::close_extension_tabs(app, id);
    let id = id.to_string();
    on_main(app, move |_, tx: mpsc::Sender<Result<(), String>>| {
        let Some(host) = host() else { return drop(tx.send(Ok(()))) };
        let Some(context) = host.loaded.borrow_mut().remove(&id) else { return drop(tx.send(Ok(()))) };
        let waiting: Vec<u64> = host.replies.borrow().keys().copied().filter(|n| !live().asks.iter().any(|a| a.id == *n)).collect();
        waiting.into_iter().for_each(|n| host.settle(n, false));
        host.popup.take();
        // SAFETY: main thread, a context of this controller.
        let done = unsafe { host.controller.unloadExtensionContext_error(&context) };
        let _ = tx.send(done.map_err(|e| e.localizedDescription().to_string()));
    })
    .unwrap_or_else(|| Err(late()))
}

/// Deletes what the extension saved. With `last` also what the pages of all extensions left.
pub fn forget(app: &AppHandle, id: &str, last: bool) -> Result<(), String> {
    let (of_main, id) = (app.clone(), id.to_string());
    on_main(app, move |main, tx: mpsc::Sender<()>| {
        let host = host_or_new(&of_main, main);
        // SAFETY: documented calls on the main thread; WebKit copies the blocks.
        unsafe {
            let kinds = WKWebExtensionController::allExtensionDataTypes(main);
            let controller = host.controller.clone();
            let of_block = kinds.clone();
            let found = RcBlock::new(move |all: NonNull<NSArray<WKWebExtensionDataRecord>>| {
                let mine: Vec<_> = all.as_ref().iter().filter(|r| r.uniqueIdentifier().to_string() == id).collect();
                let tx = tx.clone();
                let done = RcBlock::new(move || {
                    let tx = tx.clone();
                    let wiped = RcBlock::new(move || {
                        let _ = tx.send(());
                    });
                    if !last {
                        return wiped.call(());
                    }
                    let store = WKWebsiteDataStore::dataStoreForIdentifier(&NSUUID::from_bytes(PAGES), main);
                    store.removeDataOfTypes_modifiedSince_completionHandler(
                        &WKWebsiteDataStore::allWebsiteDataTypes(main),
                        &NSDate::dateWithTimeIntervalSince1970(0.0),
                        &wiped,
                    );
                });
                controller.removeDataOfTypes_fromDataRecords_completionHandler(&of_block, &NSArray::from_retained_slice(&mine), &done);
            });
            host.controller.fetchDataRecordsOfTypes_completionHandler(&kinds, &found);
        }
    })
    .ok_or_else(late)
}

/// The person said yes or no to `asked`.
pub fn answer(app: &AppHandle, asked: super::Ask, ok: bool) -> Result<(), String> {
    on_main(app, move |main, tx: mpsc::Sender<()>| {
        if let Some(host) = host() {
            if let Some(context) = host.context(&asked.extension).filter(|_| ok) {
                // SAFETY: main thread.
                unsafe {
                    if let Some(pattern) = asked.site.as_deref().and_then(|site| pages_of(site, main)) {
                        context.setPermissionStatus_forMatchPattern(YES, &pattern);
                    }
                    for permission in &asked.permissions {
                        context.setPermissionStatus_forPermission(YES, &NSString::from_str(permission));
                    }
                }
            }
            host.settle(asked.id, ok);
        }
        let _ = tx.send(());
    })
    .ok_or_else(late)
}

/// Does what a press of the icon means to the extension; most open their popup, which comes back as `show_popup`.
pub fn popup(app: &AppHandle, id: &str, at: Bounds, width: f64) -> Result<(), String> {
    let (of_main, id) = (app.clone(), id.to_string());
    on_main(app, move |_, tx: mpsc::Sender<Result<(), String>>| {
        let Some((host, context)) = host().and_then(|h| h.context(&id).map(|c| (h, c))) else {
            return drop(tx.send(Err(tr!("Rozszerzenie nie działa. Sprawdź je w Rozszerzeniach.", "The extension does not run. See Extensions.").into())));
        };
        if let Some(page) = of_main.get_webview("main") {
            let _ = page.with_webview(move |view| {
                // SAFETY: the live web view of Desk's own page, on the main thread.
                let Some(view) = (unsafe { Retained::retain(view.inner().cast::<NSView>()) }) else { return };
                // The page may be zoomed, so its pixels are not the points of the view.
                let scale = if width > 0.0 { view.bounds().size.width / width } else { 1.0 };
                let mut spot = NSRect::new(NSPoint::new(at.x * scale, at.y * scale), NSSize::new(at.width * scale, at.height * scale));
                if !view.isFlipped() {
                    spot.origin.y = view.bounds().size.height - spot.origin.y - spot.size.height;
                }
                if let Some(host) = super::mac::host() {
                    *host.anchor.borrow_mut() = Some((view, spot));
                }
            });
        }
        let tab = host.active_tab();
        // SAFETY: main thread.
        unsafe { context.performActionForTab(tab.as_deref().map(ProtocolObject::from_ref)) };
        let _ = tx.send(Ok(()));
    })
    .unwrap_or_else(|| Err(late()))
}

/// Only for `trial`. The body is the inside of an async function that returns a text.
pub fn in_popup(app: &AppHandle, script: &str) -> Result<String, String> {
    let script = script.to_string();
    on_main(app, move |main, tx: mpsc::Sender<Result<String, String>>| {
        // SAFETY: main thread; the popup's own world.
        unsafe {
            let view = host().and_then(|h| h.popup.borrow().clone()).and_then(|action| action.popupWebView());
            let Some(view) = view else { return drop(tx.send(Err("There is no popup.".into()))) };
            let done = RcBlock::new(move |value: *mut AnyObject, error: *mut NSError| {
                let text = value.as_ref().and_then(|v| v.downcast_ref::<NSString>()).map(|s| s.to_string());
                let _ = tx.send(text.ok_or_else(|| said(error)));
            });
            view.callAsyncJavaScript_arguments_inFrame_inContentWorld_completionHandler(
                &NSString::from_str(&script),
                None,
                None,
                &WKContentWorld::pageWorld(main),
                Some(&done),
            );
        }
    })
    .unwrap_or_else(|| Err(late()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_maker_comes_from_the_certificate_and_the_app_store_has_no_name_there() {
        let own = "Executable=/x\nIdentifier=com.example.vault.safari\nAuthority=Developer ID Application: Vault Inc (ABCDE12345)\nAuthority=Apple Root CA\nTeamIdentifier=ABCDE12345\n";
        assert_eq!(signer(own), Some((Some("Vault Inc".into()), "ABCDE12345".into())));
        let store = "Authority=Apple Mac OS Application Signing\nTeamIdentifier=ABCDE12345\n";
        assert_eq!(signer(store), Some((None, "ABCDE12345".into())));
        assert_eq!(signer("Signature=adhoc\nTeamIdentifier=not set\n"), None);
    }

    #[test]
    fn a_saved_file_has_only_a_name() {
        let text = r#"{"fileName":"../../.zshrc","blobData":"hi","blobOptions":{"type":"text/plain"}}"#;
        assert_eq!(file(text), Some((".zshrc".into(), b"hi".to_vec())));
        let bytes = r#"{"fileName":"photo.png","blobData":"AAEC"}"#;
        assert_eq!(file(bytes), Some(("photo.png".into(), vec![0, 1, 2])));
        assert_eq!(file("{}"), None);
    }

    #[test]
    fn only_pages_of_the_web_are_sites() {
        assert_eq!(site_of("https://Shop.example/login?x=1"), Some("shop.example".into()));
        assert_eq!(site_of("about:blank"), None);
        assert_eq!(site_of("webkit-extension://abc/popup.html"), None);
    }
}
