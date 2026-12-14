use serde_json::Value;
use tauri::AppHandle;
use url::Url;

#[cfg(any(target_os = "macos", test))]
pub fn validate_symbol_names(names: &[String]) -> Result<(), String> {
    if names.len() > 128
        || names.iter().any(|name| {
            name.is_empty()
                || name.len() > 80
                || !name.bytes().all(|byte| {
                    byte.is_ascii_lowercase()
                        || byte.is_ascii_digit()
                        || byte == b'.'
                        || byte == b'@'
                })
        })
    {
        return Err("Invalid system symbol names".into());
    }
    Ok(())
}

/// A symbol request is `name`, or `name@side@weight`: a square of `side` device pixels
/// (4-256) in a CSS font weight (100-900). A bare name keeps the 64px regular-weight bitmap.
#[cfg(any(target_os = "macos", test))]
pub fn symbol_request(key: &str) -> (&str, u16, u16) {
    let mut parts = key.split('@');
    let name = parts.next().unwrap_or_default();
    let side = parts
        .next()
        .and_then(|value| value.parse().ok())
        .filter(|side| (4..=256).contains(side))
        .unwrap_or(64);
    let weight = parts
        .next()
        .and_then(|value| value.parse().ok())
        .filter(|weight| (100..=900).contains(weight))
        .unwrap_or(400);
    (name, side, weight)
}

/// What the native app saved under `key` in its defaults, when this app runs under the native
/// app's bundle ID. A sandboxed build reads the sandbox's defaults, so a sandboxed native app's
/// data is visible to a sandboxed build and not to an unsandboxed one, and the reverse.
#[cfg_attr(
    not(any(target_os = "macos", target_os = "ios")),
    allow(unused_variables)
)]
fn legacy_default(key: &str) -> Option<Vec<u8>> {
    #[cfg(any(target_os = "macos", target_os = "ios"))]
    {
        use objc2_foundation::{NSString, NSUserDefaults};

        if is_native_identity() {
            // The TestFlight build is sandboxed and keeps its defaults in its container, which
            // is where its settings and accounts are if that is the build you used.
            #[cfg(target_os = "macos")]
            if let Some(saved) = container_default(key) {
                return Some(saved);
            }
            return NSUserDefaults::standardUserDefaults()
                .dataForKey(&NSString::from_str(key))
                .map(|data| data.to_vec());
        }
    }
    None
}

/// Reads one data value from a defaults plist, such as `preferences` or `accounts`.
#[cfg(target_os = "macos")]
fn plist_data(path: &std::path::Path, key: &str) -> Option<Vec<u8>> {
    match plist::Value::from_file(path).ok()?.into_dictionary()?.remove(key)? {
        plist::Value::Data(bytes) => Some(bytes),
        _ => None,
    }
}

/// What a sandboxed build of this app saved under `key`. An unsandboxed build can read it,
/// because the sandbox keeps its defaults in the app's container and both builds have the same
/// bundle ID and developer team. A build that is sandboxed itself reads its own defaults instead.
#[cfg(target_os = "macos")]
fn container_default(key: &str) -> Option<Vec<u8>> {
    let home = std::path::PathBuf::from(std::env::var_os("HOME")?);
    if home.to_string_lossy().contains("/Library/Containers/") {
        return None;
    }
    plist_data(
        &home.join("Library/Containers/com.fitzgeraldweb.mergeright/Data/Library/Preferences/com.fitzgeraldweb.mergeright.plist"),
        key,
    )
}

/// True when this app runs under the native app's bundle ID, so the native app's data is also
/// this app's. A build under any other ID, such as a smoke test, never reads it.
#[cfg(any(target_os = "macos", target_os = "ios"))]
pub fn is_native_identity() -> bool {
    use objc2_foundation::NSBundle;

    NSBundle::mainBundle()
        .bundleIdentifier()
        .is_some_and(|identifier| identifier.to_string() == "com.fitzgeraldweb.mergeright")
}

pub fn legacy_preferences() -> Option<Vec<u8>> {
    legacy_default("preferences")
}

/// The native app's accounts, ready to seed a store.
pub fn legacy_accounts() -> Vec<crate::model::Account> {
    crate::storage::legacy_accounts_from(legacy_default("accounts").as_deref())
}

#[cfg(target_os = "ios")]
pub(crate) mod ios {
    use std::ffi::{c_char, c_void, CStr, CString};
    use std::sync::atomic::{AtomicU64, Ordering};
    use std::sync::Mutex;
    use tokio::sync::oneshot;

    extern "C" {
        fn mergeright_ios_register_main_view(view: *mut c_void);
        fn mergeright_ios_open_url(url: *const c_char);
        fn mergeright_ios_copy_text(text: *const c_char);
        fn mergeright_ios_write_widget(json: *const c_char);
        fn mergeright_ios_configure_background_refresh(configured: bool);
        fn mergeright_ios_notify(json: *const c_char);
        fn mergeright_ios_open_settings();
        fn mergeright_ios_notification_status(
            request: u64,
            authorize: bool,
            completion: extern "C" fn(u64, i32),
        );
        fn mergeright_ios_review_feedback();
        fn mergeright_ios_paste_token(request: u64, completion: extern "C" fn(u64, *const c_char));
        fn mergeright_ios_begin_credential_renewal() -> usize;
        fn mergeright_ios_end_credential_renewal(task: usize);
    }

    pub fn begin_credential_renewal() -> usize {
        unsafe { mergeright_ios_begin_credential_renewal() }
    }

    pub fn end_credential_renewal(task: usize) {
        unsafe { mergeright_ios_end_credential_renewal(task) };
    }

    pub fn register_main_view(window: &tauri::WebviewWindow) {
        let _ = window.with_webview(|webview| {
            // Tauri invokes this callback on the main thread.
            unsafe { mergeright_ios_register_main_view(webview.inner()) };
        });
    }

    pub fn open(url: &str) {
        if let Ok(value) = CString::new(url) {
            // The iOS shim (gen/apple/Sources) copies the string before dispatching to the UI thread.
            unsafe { mergeright_ios_open_url(value.as_ptr()) };
        }
    }

    pub fn copy_text(text: &str) -> Result<(), String> {
        let value = CString::new(text).map_err(|_| "Clipboard text contains a null character.")?;
        unsafe { mergeright_ios_copy_text(value.as_ptr()) };
        Ok(())
    }

    pub fn widget(json: &str) {
        if let Ok(value) = CString::new(json) {
            unsafe { mergeright_ios_write_widget(value.as_ptr()) };
        }
    }

    pub fn configure_background_refresh(configured: bool) {
        unsafe { mergeright_ios_configure_background_refresh(configured) };
    }

    pub fn notify(json: &str) {
        if let Ok(value) = CString::new(json) {
            unsafe { mergeright_ios_notify(value.as_ptr()) };
        }
    }

    pub fn open_settings() {
        unsafe { mergeright_ios_open_settings() };
    }

    pub fn review_feedback() {
        unsafe { mergeright_ios_review_feedback() };
    }

    static STATUS_GATE: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
    static STATUS_REQUEST: AtomicU64 = AtomicU64::new(0);
    static STATUS_REPLY: Mutex<Option<(u64, oneshot::Sender<i32>)>> = Mutex::new(None);

    extern "C" fn status_reply(request: u64, status: i32) {
        if let Ok(mut reply) = STATUS_REPLY.lock() {
            if reply.as_ref().is_some_and(|(id, _)| *id == request) {
                if let Some((_, reply)) = reply.take() {
                    let _ = reply.send(status);
                }
            }
        }
    }

    pub async fn status(authorize: bool) -> i32 {
        let _gate = STATUS_GATE.lock().await;
        let (reply, receiver) = oneshot::channel();
        let request = STATUS_REQUEST.fetch_add(1, Ordering::Relaxed);
        if let Ok(mut current) = STATUS_REPLY.lock() {
            *current = Some((request, reply));
        } else {
            return -1;
        }
        unsafe { mergeright_ios_notification_status(request, authorize, status_reply) };
        receiver.await.unwrap_or(-1)
    }

    static PASTE_GATE: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
    static PASTE_REQUEST: AtomicU64 = AtomicU64::new(0);
    static PASTE_REPLY: Mutex<Option<(u64, oneshot::Sender<Option<String>>)>> = Mutex::new(None);

    extern "C" fn paste_reply(request: u64, token: *const c_char) {
        let Ok(mut reply) = PASTE_REPLY.lock() else {
            return;
        };
        if !reply.as_ref().is_some_and(|(id, _)| *id == request) {
            return;
        }
        let token = if token.is_null() {
            None
        } else {
            // The iOS shim owns the pointer for this callback. Copy the token before it returns.
            unsafe { CStr::from_ptr(token) }
                .to_str()
                .ok()
                .map(str::to_owned)
        };
        if let Some((_, reply)) = reply.take() {
            let _ = reply.send(token);
        }
    }

    pub async fn paste_token() -> Option<String> {
        let _gate = PASTE_GATE.lock().await;
        let (reply, receiver) = oneshot::channel();
        let request = PASTE_REQUEST.fetch_add(1, Ordering::Relaxed);
        *PASTE_REPLY.lock().ok()? = Some((request, reply));
        unsafe { mergeright_ios_paste_token(request, paste_reply) };
        receiver.await.ok().flatten()
    }
}

#[cfg(target_os = "ios")]
pub use ios::register_main_view;

#[cfg(target_os = "macos")]
mod mac {
    use super::*;
    use block2::RcBlock;
    use objc2::{
        rc::Retained,
        runtime::{AnyClass, AnyObject, Bool},
        MainThreadMarker,
    };
    use objc2_app_kit::{NSApplication, NSPasteboard, NSPasteboardTypeString, NSWorkspace};
    use objc2_foundation::{ns_string, NSBundle, NSError, NSString, NSURL};
    use objc2_user_notifications::{
        UNAuthorizationOptions, UNNotificationSettings, UNUserNotificationCenter,
    };

    #[link(name = "ServiceManagement", kind = "framework")]
    extern "C" {}

    #[link(name = "Foundation", kind = "framework")]
    extern "C" {
        fn NSLog(format: *const NSString, ...);
    }

    pub fn open(app: &AppHandle, url: &Url) -> Result<(), String> {
        let url = url.to_string();
        app.run_on_main_thread(move || {
            if let Some(url) = NSURL::URLWithString(&NSString::from_str(&url)) {
                NSWorkspace::sharedWorkspace().openURL(&url);
            }
        })
        .map_err(|error| error.to_string())
    }

    pub fn copy_text(app: &AppHandle, text: &str) -> Result<(), String> {
        let text = text.to_owned();
        app.run_on_main_thread(move || {
            let pasteboard = NSPasteboard::generalPasteboard();
            pasteboard.clearContents();
            pasteboard.setString_forType(&NSString::from_str(&text), unsafe {
                NSPasteboardTypeString
            });
        })
        .map_err(|error| error.to_string())
    }

    pub fn badge(app: &AppHandle, count: u64) {
        // Every publish calls this; touch the Dock only when the number changes.
        use std::sync::atomic::{AtomicU64, Ordering};
        static SHOWN: AtomicU64 = AtomicU64::new(u64::MAX);
        if SHOWN.swap(count, Ordering::Relaxed) == count {
            return;
        }
        let _ = app.run_on_main_thread(move || {
            let Some(main) = MainThreadMarker::new() else {
                return;
            };
            let label = (count > 0).then(|| NSString::from_str(&count.to_string()));
            NSApplication::sharedApplication(main)
                .dockTile()
                .setBadgeLabel(label.as_deref());
        });
    }

    pub fn request_notifications(app: &AppHandle) {
        let _ = app.run_on_main_thread(|| {
            if NSBundle::mainBundle().bundleIdentifier().is_none() {
                return;
            }
            let completion = RcBlock::new(|_granted: Bool, _error: *mut NSError| {});
            UNUserNotificationCenter::currentNotificationCenter()
                .requestAuthorizationWithOptions_completionHandler(
                    UNAuthorizationOptions::Alert
                        | UNAuthorizationOptions::Badge
                        | UNAuthorizationOptions::Sound,
                    &completion,
                );
        });
    }

    pub async fn notification_status(app: &AppHandle) -> i32 {
        let (reply, receiver) = tokio::sync::oneshot::channel();
        let reply = std::sync::Mutex::new(Some(reply));
        let scheduled = app.run_on_main_thread(move || {
            if NSBundle::mainBundle().bundleIdentifier().is_none() {
                return;
            }
            let callback =
                RcBlock::new(move |settings: std::ptr::NonNull<UNNotificationSettings>| {
                    let status = unsafe { settings.as_ref() }.authorizationStatus().0 as i32;
                    if let Ok(mut reply) = reply.lock() {
                        if let Some(reply) = reply.take() {
                            let _ = reply.send(status);
                        }
                    }
                });
            UNUserNotificationCenter::currentNotificationCenter()
                .getNotificationSettingsWithCompletionHandler(&callback);
        });
        if scheduled.is_err() {
            return 0;
        }
        receiver.await.unwrap_or(0)
    }

    pub fn notify(app: &AppHandle, notice: &Value) {
        let notice = notice.clone();
        let _ = app.run_on_main_thread(move || {
            if NSBundle::mainBundle().bundleIdentifier().is_none() {
                return;
            }
            if let Some(request) = crate::desktop_notifications::request(&notice) {
                let completion = RcBlock::new(|error: *mut NSError| {
                    // UserNotifications keeps the callback argument valid during this call.
                    let Some(error) = (unsafe { error.as_ref() }) else {
                        return;
                    };
                    let message = NSString::from_str(&format!(
                        "MergeRight notification submission failed ({} {})",
                        error.domain(),
                        error.code()
                    ));
                    // A fixed format keeps the diagnostic data from being interpreted as a format.
                    unsafe { NSLog(ns_string!("%@"), std::ptr::from_ref(&*message)) };
                });
                UNUserNotificationCenter::currentNotificationCenter()
                    .addNotificationRequest_withCompletionHandler(&request, Some(&completion));
            }
        });
    }

    pub fn set_login_item(enabled: bool) -> Result<(), String> {
        if NSBundle::mainBundle().bundleIdentifier().is_none() {
            return Err("Launch at login requires the packaged MergeRight app.".into());
        }
        let service = AnyClass::get(c"SMAppService").ok_or("Launch at login is unavailable.")?;
        // SMAppService is provided by the linked ServiceManagement framework on macOS 14.
        let app: Retained<AnyObject> = unsafe { objc2::msg_send![service, mainAppService] };
        let mut error: *mut NSError = std::ptr::null_mut();
        let ok: Bool = if enabled {
            unsafe { objc2::msg_send![&*app, registerAndReturnError: &mut error] }
        } else {
            unsafe { objc2::msg_send![&*app, unregisterAndReturnError: &mut error] }
        };
        if ok.as_bool() {
            Ok(())
        } else if let Some(error) = unsafe { error.as_ref() } {
            Err(error.localizedDescription().to_string())
        } else {
            Err("Could not change launch at login.".into())
        }
    }
}

#[cfg(any(target_os = "linux", target_os = "windows"))]
pub fn show_main_window(app: &AppHandle) {
    use tauri::Manager;

    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}

/// Starts a new copy of the app, on sample data or on the saved accounts, then quits this one.
#[cfg(desktop)]
pub fn relaunch(app: &AppHandle, sample_data: bool) -> Result<(), String> {
    let failed = |error: std::io::Error| format!("Could not restart MergeRight: {error}");
    let mut command = std::process::Command::new(std::env::current_exe().map_err(failed)?);
    if sample_data {
        command.arg("--sample-data");
    }
    // Otherwise the new copy finds this one still running, hands its launch over and exits.
    #[cfg(any(target_os = "linux", target_os = "windows"))]
    tauri_plugin_single_instance::destroy(app);
    command.spawn().map_err(failed)?;
    app.exit(0);
    Ok(())
}

pub fn open_url(app: &AppHandle, url: &Url) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    return mac::open(app, url);
    #[cfg(target_os = "ios")]
    {
        let _ = app;
        ios::open(url.as_str());
        Ok(())
    }
    #[cfg(target_os = "linux")]
    {
        let _ = app;
        gtk::gio::AppInfo::launch_default_for_uri(url.as_str(), gtk::gio::AppLaunchContext::NONE)
            .map_err(|error| format!("Could not open the link: {error}"))
    }
    #[cfg(target_os = "android")]
    {
        use tauri_plugin_opener::OpenerExt;
        app.opener()
            .open_url(url.as_str(), None::<&str>)
            .map_err(|error| format!("Could not open the link: {error}"))
    }
    #[cfg(target_os = "windows")]
    {
        let _ = app;
        open::that(url.as_str()).map_err(|error| format!("Could not open the link: {error}"))
    }
    #[cfg(not(any(
        target_os = "macos",
        target_os = "ios",
        target_os = "linux",
        target_os = "windows",
        target_os = "android"
    )))]
    {
        let _ = (app, url);
        Err("Opening links is unavailable on this platform.".into())
    }
}

pub fn copy_text(app: &AppHandle, text: &str) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    return mac::copy_text(app, text);
    #[cfg(target_os = "ios")]
    {
        let _ = app;
        ios::copy_text(text)
    }
    #[cfg(target_os = "linux")]
    {
        if text.contains('\0') {
            return Err("Clipboard text contains a null character.".into());
        }
        let text = text.to_owned();
        app.run_on_main_thread(move || {
            let clipboard = gtk::Clipboard::get(&gtk::gdk::SELECTION_CLIPBOARD);
            clipboard.set_text(&text);
            clipboard.store();
        })
        .map_err(|error| error.to_string())
    }
    #[cfg(target_os = "android")]
    {
        use tauri_plugin_clipboard_manager::ClipboardExt;
        app.clipboard()
            .write_text(text)
            .map_err(|error| format!("Could not copy text to the clipboard: {error}"))
    }
    #[cfg(target_os = "windows")]
    {
        let _ = app;
        clipboard_win::set_clipboard_string(text)
            .map_err(|error| format!("Could not copy text to the clipboard: {error}"))
    }
    #[cfg(not(any(
        target_os = "macos",
        target_os = "ios",
        target_os = "linux",
        target_os = "windows",
        target_os = "android"
    )))]
    {
        let _ = (app, text);
        Err("Clipboard is unavailable on this platform.".into())
    }
}

#[cfg(target_os = "ios")]
pub async fn paste_token() -> Option<String> {
    ios::paste_token().await
}

#[cfg(target_os = "android")]
pub fn paste_token(app: &AppHandle) -> Option<String> {
    use tauri_plugin_clipboard_manager::ClipboardExt;
    app.clipboard().read_text().ok()
}

/// Keeps iOS from suspending the app while GitHub's single-use refresh token is exchanged
/// and the new pair saved. A suspension in between loses the pair, and the account then
/// needs a new sign-in. Other platforms do not suspend, so this does nothing there.
pub struct CredentialRenewal(#[cfg(target_os = "ios")] usize);

impl CredentialRenewal {
    pub fn begin() -> Self {
        #[cfg(target_os = "ios")]
        return Self(ios::begin_credential_renewal());
        #[cfg(not(target_os = "ios"))]
        Self()
    }
}

#[cfg(target_os = "ios")]
impl Drop for CredentialRenewal {
    fn drop(&mut self) {
        ios::end_credential_renewal(self.0);
    }
}

pub fn configure_background_refresh(configured: bool) {
    #[cfg(target_os = "ios")]
    ios::configure_background_refresh(configured);
    #[cfg(not(target_os = "ios"))]
    let _ = configured;
}

pub fn publish_widget(app: &AppHandle, snapshot: &Value) {
    #[cfg(target_os = "macos")]
    {
        let waiting = snapshot["waiting"].as_u64().unwrap_or_default();
        let ready = snapshot["readyToMerge"].as_u64().unwrap_or_default();
        mac::badge(app, waiting.saturating_sub(ready));
    }
    #[cfg(target_os = "ios")]
    {
        let _ = app;
        ios::widget(&snapshot.to_string());
    }
    #[cfg(not(any(target_os = "macos", target_os = "ios")))]
    let _ = (app, snapshot);
}

pub fn notify(app: &AppHandle, notice: &Value) {
    #[cfg(target_os = "macos")]
    mac::notify(app, notice);
    #[cfg(target_os = "ios")]
    {
        let _ = app;
        ios::notify(&notice.to_string());
    }
    #[cfg(not(any(target_os = "macos", target_os = "ios")))]
    let _ = (app, notice);
}

pub async fn request_notifications(app: &AppHandle) -> bool {
    #[cfg(target_os = "macos")]
    {
        mac::request_notifications(app);
        true
    }
    #[cfg(target_os = "ios")]
    {
        let _ = app;
        ios::status(true).await > 0
    }
    #[cfg(not(any(target_os = "macos", target_os = "ios")))]
    {
        let _ = app;
        true
    }
}

pub fn review_feedback() {
    #[cfg(target_os = "ios")]
    ios::review_feedback();
}

pub async fn notification_status(app: &AppHandle) -> &'static str {
    #[cfg(target_os = "macos")]
    let status = mac::notification_status(app).await;
    #[cfg(target_os = "ios")]
    let status = {
        let _ = app;
        ios::status(false).await
    };
    #[cfg(not(any(target_os = "macos", target_os = "ios")))]
    let status = {
        let _ = app;
        0
    };
    match status {
        -1 => "unknown",
        1 => "denied",
        2 => "authorized",
        3 => "provisional",
        4 => "ephemeral",
        _ => "notDetermined",
    }
}

pub fn open_notification_settings(app: &AppHandle) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    return mac::open(
        app,
        &Url::parse("x-apple.systempreferences:com.apple.preference.notifications")
            .expect("fixed macOS notification settings URL"),
    );
    #[cfg(target_os = "ios")]
    {
        let _ = app;
        ios::open_settings();
    }
    #[cfg(not(any(target_os = "macos", target_os = "ios")))]
    let _ = app;
    #[cfg(not(target_os = "macos"))]
    Ok(())
}

pub fn set_login_item(enabled: bool) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    return mac::set_login_item(enabled);
    #[cfg(not(target_os = "macos"))]
    {
        let _ = enabled;
        Ok(())
    }
}

#[cfg(target_os = "macos")]
pub fn publish_tray(app: &AppHandle, tray: Value, has_selection: bool) {
    use crate::desktop::{desktop_update, Desktop, TrayState};
    use tauri::Manager;
    let Ok(tray) = serde_json::from_value::<TrayState>(tray) else {
        return;
    };
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        if let Some(desktop) = handle.try_state::<Desktop>() {
            let _ = desktop_update(handle.clone(), desktop, tray, has_selection);
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn symbol_requests_carry_size_and_weight_within_bounds() {
        assert_eq!(symbol_request("clock.fill"), ("clock.fill", 64, 400));
        assert_eq!(symbol_request("clock.fill@24@700"), ("clock.fill", 24, 700));
        assert_eq!(symbol_request("clock.fill@9999@1"), ("clock.fill", 64, 400));
        assert!(validate_symbol_names(&["clock.fill@24@700".into()]).is_ok());
        assert!(validate_symbol_names(&["Clock".into()]).is_err());
    }
}

#[cfg(all(test, target_os = "macos"))]
mod plist_tests {
    use super::*;

    #[test]
    fn a_defaults_plist_gives_up_its_data_values_only() {
        let path = std::env::temp_dir().join(format!("{}.plist", uuid::Uuid::new_v4()));
        let mut dictionary = plist::Dictionary::new();
        dictionary.insert("preferences".into(), plist::Value::Data(b"{\"a\":1}".to_vec()));
        dictionary.insert("notifiedKeys".into(), plist::Value::String("text".into()));
        plist::Value::Dictionary(dictionary)
            .to_file_binary(&path)
            .unwrap();
        assert_eq!(plist_data(&path, "preferences").as_deref(), Some(&b"{\"a\":1}"[..]));
        assert_eq!(plist_data(&path, "notifiedKeys"), None);
        assert_eq!(plist_data(&path, "missing"), None);
        assert_eq!(plist_data(&path.with_extension("none"), "preferences"), None);
        std::fs::remove_file(path).unwrap();
    }
}
