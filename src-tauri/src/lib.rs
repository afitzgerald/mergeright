mod attachment;
mod check_log;
mod demo;
mod engine;
mod file_preview;
mod github;
mod github_credentials;
mod linear;
mod model;
mod platform;
mod provider_diagnostics;
mod rebuilt_patch;
mod storage;
mod triage;
mod ttl_cache;
mod whats_new;

#[cfg(target_os = "macos")]
mod desktop;
#[cfg(target_os = "macos")]
mod desktop_labels;
#[cfg(target_os = "macos")]
mod desktop_notifications;
#[cfg(target_os = "macos")]
mod desktop_snapshot;
#[cfg(target_os = "macos")]
mod desktop_symbols;

use engine::Engine;
use serde_json::{json, Value};
use std::sync::{
    atomic::{AtomicU8, Ordering},
    Arc,
};
use tauri::{Manager, RunEvent, State};

#[cfg(mobile)]
static MOBILE_ENGINE: std::sync::OnceLock<Engine> = std::sync::OnceLock::new();

#[cfg(target_os = "ios")]
static IOS_ACTIVE: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

#[cfg(target_os = "ios")]
static IOS_LOW_POWER: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

#[cfg(target_os = "ios")]
// A cold launch may be for BGAppRefreshTask alone. Only UIKit starts the foreground poll.
static IOS_SUSPENDED: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(true);

#[cfg(target_os = "ios")]
static IOS_REFRESH_EXPIRATION: std::sync::Mutex<Option<(u64, tokio::sync::oneshot::Sender<()>)>> =
    std::sync::Mutex::new(None);

#[cfg(mobile)]
struct MobileLinks {
    waiting: std::collections::VecDeque<url::Url>,
    running: bool,
}

#[cfg(mobile)]
static MOBILE_PENDING_LINKS: std::sync::Mutex<MobileLinks> = std::sync::Mutex::new(MobileLinks {
    waiting: std::collections::VecDeque::new(),
    running: false,
});

#[cfg(mobile)]
fn open_mobile_link(url: url::Url) {
    let Ok(mut waiting) = MOBILE_PENDING_LINKS.lock() else {
        return;
    };
    waiting.waiting.push_back(url);
    drain_mobile_links(&mut waiting);
}

#[cfg(mobile)]
fn drain_mobile_links(queue: &mut MobileLinks) {
    let Some(engine) = MOBILE_ENGINE.get().cloned() else {
        return;
    };
    if queue.running || queue.waiting.is_empty() {
        return;
    }
    queue.running = true;
    tauri::async_runtime::spawn(async move {
        loop {
            let url = {
                let Ok(mut queue) = MOBILE_PENDING_LINKS.lock() else {
                    return;
                };
                let Some(url) = queue.waiting.pop_front() else {
                    queue.running = false;
                    return;
                };
                url
            };
            engine.resolve_link(url).await;
        }
    });
}

#[cfg(target_os = "android")]
#[no_mangle]
pub extern "system" fn Java_com_fitzgeraldweb_mergeright_MainActivity_openLink(
    mut env: jni::JNIEnv<'_>,
    _activity: jni::objects::JObject<'_>,
    raw: jni::objects::JString<'_>,
) {
    let Ok(raw) = env.get_string(&raw) else {
        return;
    };
    let Ok(url) = url::Url::parse(&raw.to_string_lossy()) else {
        return;
    };
    if engine::is_merge_right_link(&url) && url.host_str() == Some("open") {
        open_mobile_link(url);
    }
}

#[cfg(target_os = "ios")]
#[no_mangle]
pub extern "C" fn mergeright_ios_refresh(generation: u64, complete: extern "C" fn(u64, bool)) {
    if let Some(engine) = MOBILE_ENGINE.get().cloned() {
        let (signal, expires) = tokio::sync::oneshot::channel();
        let Ok(mut current) = IOS_REFRESH_EXPIRATION.lock() else {
            complete(generation, false);
            return;
        };
        *current = Some((generation, signal));
        tauri::async_runtime::spawn(async move {
            let success = engine.refresh_with_expiration(expires).await.is_ok();
            if let Ok(mut current) = IOS_REFRESH_EXPIRATION.lock() {
                if current
                    .as_ref()
                    .is_some_and(|(active, _)| *active == generation)
                {
                    current.take();
                }
            }
            complete(generation, success);
        });
    } else {
        complete(generation, false);
    }
}

#[cfg(target_os = "ios")]
#[no_mangle]
pub extern "C" fn mergeright_ios_expire_refresh(generation: u64) {
    if let Ok(mut current) = IOS_REFRESH_EXPIRATION.lock() {
        if current
            .as_ref()
            .is_some_and(|(active, _)| *active == generation)
        {
            if let Some((_, signal)) = current.take() {
                let _ = signal.send(());
            }
        }
    }
}

#[cfg(target_os = "ios")]
#[no_mangle]
pub extern "C" fn mergeright_ios_became_active() {
    IOS_ACTIVE.store(true, Ordering::Relaxed);
    if let Some(engine) = MOBILE_ENGINE.get() {
        engine.set_active(true);
        engine.announce_foreground();
    }
}

#[cfg(target_os = "ios")]
#[no_mangle]
pub extern "C" fn mergeright_ios_resigned_active() {
    IOS_ACTIVE.store(false, Ordering::Relaxed);
    if let Some(engine) = MOBILE_ENGINE.get() {
        engine.set_active(false);
    }
}

#[cfg(target_os = "ios")]
#[no_mangle]
pub extern "C" fn mergeright_ios_set_suspended(suspended: bool) {
    IOS_SUSPENDED.store(suspended, Ordering::Relaxed);
    if let Some(engine) = MOBILE_ENGINE.get() {
        engine.set_suspended(suspended);
    }
}

#[cfg(target_os = "ios")]
#[no_mangle]
pub extern "C" fn mergeright_ios_set_low_power(low_power: bool) {
    IOS_LOW_POWER.store(low_power, Ordering::Relaxed);
    if let Some(engine) = MOBILE_ENGINE.get() {
        engine.set_low_power(low_power);
    }
}

#[cfg(target_os = "ios")]
#[no_mangle]
pub extern "C" fn mergeright_ios_flush(generation: u64, complete: extern "C" fn(u64, bool)) {
    if let Some(engine) = MOBILE_ENGINE.get().cloned() {
        tauri::async_runtime::spawn(async move {
            engine.flush().await;
            complete(generation, true);
        });
    } else {
        complete(generation, false);
    }
}

#[cfg(target_os = "ios")]
#[no_mangle]
pub unsafe extern "C" fn mergeright_ios_link(url: *const std::ffi::c_char) {
    if url.is_null() {
        return;
    }
    let Ok(raw) = std::ffi::CStr::from_ptr(url).to_str() else {
        return;
    };
    let Ok(url) = url::Url::parse(raw) else {
        return;
    };
    open_mobile_link(url);
}

#[tauri::command]
async fn mergeright(
    _window: tauri::WebviewWindow,
    engine: State<'_, Engine>,
    action: String,
    payload: Option<Value>,
) -> Result<Value, String> {
    #[cfg(target_os = "macos")]
    if desktop_labels::is_label_window(_window.label()) {
        return Err("Use the label window commands here.".into());
    }
    engine
        .dispatch(&action, payload.unwrap_or_else(|| json!({})))
        .await
}

#[cfg(desktop)]
#[tauri::command]
async fn open_settings_window(app: tauri::AppHandle) -> Result<(), String> {
    if let Some(window) = app.get_webview_window("settings") {
        window.show().map_err(|error| error.to_string())?;
        return window.set_focus().map_err(|error| error.to_string());
    }
    let settings = tauri::WebviewWindowBuilder::new(
        &app,
        "settings",
        tauri::WebviewUrl::App("settings-window.html".into()),
    )
    .title("Settings")
    .inner_size(720.0, 550.0)
    .resizable(false)
    .minimizable(false)
    .maximizable(false);
    #[cfg(target_os = "macos")]
    let settings = settings
        .title_bar_style(tauri::TitleBarStyle::Overlay)
        .hidden_title(true);
    settings
        .center()
        .build()
        .map(|_| ())
        .map_err(|error| error.to_string())
}

#[cfg(desktop)]
#[tauri::command]
async fn close_settings_window(window: tauri::WebviewWindow) -> Result<(), String> {
    if window.label() == "settings" {
        window.close().map_err(|error| error.to_string())?;
    }
    Ok(())
}

#[cfg(any(target_os = "linux", target_os = "windows", test))]
fn desktop_link(args: impl IntoIterator<Item = impl AsRef<std::ffi::OsStr>>) -> Option<url::Url> {
    let mut args = args.into_iter();
    args.next()?;
    let arg = args.next()?;
    let url = url::Url::parse(arg.as_ref().to_str()?).ok()?;
    (args.next().is_none() && engine::is_merge_right_link(&url) && url.host_str() == Some("open"))
        .then_some(url)
}

/// True when "Explore with sample data" started this copy (`--sample-data`). It is a demo launch
/// that also offers the way back to sign-in, which a plain `--demo` launch does not.
pub fn sample_data_session() -> bool {
    std::env::args_os().any(|arg| arg == "--sample-data")
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // An Android app gets no arguments, so the smoke test bakes demo mode into its own debug build.
    let demo = std::env::args_os().any(|arg| arg == "--demo")
        || sample_data_session()
        || cfg!(all(target_os = "android", debug_assertions))
            && option_env!("MERGERIGHT_ANDROID_DEMO").is_some();
    let builder = tauri::Builder::default();
    #[cfg(any(target_os = "linux", target_os = "windows"))]
    let (builder, mut desktop_links) = {
        let (links, receiver) = tokio::sync::mpsc::unbounded_channel();
        if let Some(url) = desktop_link(std::env::args_os()) {
            let _ = links.send(url);
        }
        let builder = builder.plugin(tauri_plugin_single_instance::init(move |app, args, _| {
            if args.len() == 1 {
                platform::show_main_window(app);
            } else if let Some(url) = desktop_link(args) {
                let _ = links.send(url);
            }
        }));
        (builder, receiver)
    };
    let builder = builder.setup(move |app| {
        let path = app.path().app_data_dir()?;
        if let Ok(log_directory) = app.path().app_log_dir() {
            provider_diagnostics::init(log_directory);
        }
        #[cfg(target_os = "android")]
        storage::set_secret_directory(&path);
        let engine = Engine::new(Some(app.handle().clone()), &path, demo);
        #[cfg(target_os = "ios")]
        {
            if let Some(window) = app.get_webview_window("main") {
                platform::register_main_view(&window);
            }
        }
        #[cfg(mobile)]
        let _ = MOBILE_ENGINE.set(engine.clone());
        #[cfg(target_os = "ios")]
        {
            engine.set_active(IOS_ACTIVE.load(Ordering::Relaxed));
            engine.set_suspended(IOS_SUSPENDED.load(Ordering::Relaxed));
            engine.set_low_power(IOS_LOW_POWER.load(Ordering::Relaxed));
        }
        #[cfg(mobile)]
        if let Ok(mut waiting) = MOBILE_PENDING_LINKS.lock() {
            drain_mobile_links(&mut waiting);
        }
        app.manage(engine.clone());
        #[cfg(target_os = "windows")]
        if let Some(window) = app.get_webview_window("main") {
            if let (Ok(Some(monitor)), Ok(size)) = (window.current_monitor(), window.outer_size()) {
                let work_area = monitor.work_area().size;
                if size.width > work_area.width || size.height > work_area.height {
                    let _ = window.maximize();
                }
            }
        }
        #[cfg(target_os = "macos")]
        {
            desktop::init(app, demo)?;
            #[cfg(feature = "native-glass")]
            desktop::apply_native_glass(app);
            // The in-window picker remains available if the auxiliary window cannot open.
            let _ = desktop_labels::init(app);
            if let Some(request) = desktop_snapshot::request() {
                desktop_snapshot::run(app.handle(), request);
            }
        }
        engine.start();
        #[cfg(any(target_os = "linux", target_os = "windows"))]
        tauri::async_runtime::spawn(async move {
            while let Some(url) = desktop_links.recv().await {
                engine.resolve_link(url).await;
            }
        });
        Ok(())
    });

    #[cfg(all(target_os = "macos", debug_assertions, feature = "desktop-webdriver"))]
    let builder = match std::env::var(tauri_plugin_wdio_webdriver::PORT_ENV_VAR)
        .ok()
        .and_then(|value| value.parse::<u16>().ok())
    {
        Some(port) if demo && port != 0 => {
            builder.plugin(tauri_plugin_wdio_webdriver::init_with_port(port))
        }
        _ => builder,
    };

    #[cfg(target_os = "macos")]
    let builder = builder
        .manage(desktop::PendingLinks::default())
        .manage(desktop_labels::LabelPanel::default())
        .on_window_event(|window, event| {
            desktop_labels::on_window_event(window, event);
            desktop::on_window_event(window, event);
        })
        .on_menu_event(desktop::on_menu_event)
        .invoke_handler(tauri::generate_handler![
            mergeright,
            desktop::desktop_update,
            desktop::desktop_tray_state,
            desktop::desktop_tray_action,
            desktop::desktop_take_links,
            desktop::desktop_titlebar_double_click,
            desktop::desktop_native_glass,
            desktop_symbols::desktop_system_symbols,
            desktop_labels::desktop_label_open,
            desktop_labels::desktop_label_state,
            desktop_labels::desktop_label_close,
            desktop_labels::desktop_label_action,
            desktop_labels::desktop_label_changed,
            open_settings_window,
            close_settings_window
        ]);
    #[cfg(all(desktop, not(target_os = "macos")))]
    let builder = builder.invoke_handler(tauri::generate_handler![
        mergeright,
        open_settings_window,
        close_settings_window
    ]);
    #[cfg(mobile)]
    let builder = builder.invoke_handler(tauri::generate_handler![mergeright]);

    const IDLE: u8 = 0;
    const FLUSHING: u8 = 1;
    const READY: u8 = 2;
    let exiting = Arc::new(AtomicU8::new(IDLE));
    #[cfg(target_os = "android")]
    let builder = builder
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_opener::init());
    // WebKit has no prefers-reduced-transparency, so reduce_transparency.m marks every web view's page.
    #[cfg(any(target_os = "macos", target_os = "ios"))]
    let builder = builder.plugin(
        tauri::plugin::Builder::<tauri::Wry>::new("reduce-transparency")
            .on_webview_ready(|webview| {
                extern "C" {
                    fn mergeright_install_reduce_transparency(web: *mut std::ffi::c_void);
                }
                let _ = webview.with_webview(|web| unsafe {
                    mergeright_install_reduce_transparency(web.inner().cast())
                });
            })
            .build(),
    );
    let app = builder
        .build(tauri::generate_context!())
        .expect("could not start MergeRight");
    #[cfg(target_os = "ios")]
    {
        extern "C" {
            fn mergeright_ios_install_scene_links();
        }
        // Tao registers its scene delegate during build, before UIKit starts.
        unsafe { mergeright_ios_install_scene_links() };
    }
    app.run(move |app, event| {
        if let RunEvent::ExitRequested { api, .. } = &event {
            if exiting.load(Ordering::Acquire) != READY {
                if let Some(engine) = app.try_state::<Engine>().map(|state| state.inner().clone()) {
                    api.prevent_exit();
                    if exiting
                        .compare_exchange(IDLE, FLUSHING, Ordering::AcqRel, Ordering::Acquire)
                        .is_ok()
                    {
                        let app = app.clone();
                        let exiting = exiting.clone();
                        tauri::async_runtime::spawn(async move {
                            engine.stop_checks_watch();
                            engine.flush().await;
                            exiting.store(READY, Ordering::Release);
                            app.exit(0);
                        });
                    }
                }
            }
            return;
        }
        #[cfg(target_os = "macos")]
        desktop::on_run_event(app, event);
        #[cfg(target_os = "ios")]
        if let RunEvent::Opened { urls, .. } = event {
            for url in urls {
                open_mobile_link(url);
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::desktop_link;

    #[test]
    fn desktop_launch_accepts_a_single_open_link_without_decoding_it() {
        let query = "url=https%3A%2F%2Fgithub.com%2Fowner%2Frepo%2Fpull%2F1%3Fq%3Da%2Bb";
        for route in ["open", "open/"] {
            let link = format!("mergeright://{route}?{query}");
            assert_eq!(desktop_link(["mergeright", &link]).unwrap().as_str(), link);
            assert!(desktop_link(["mergeright", &link, "--demo"]).is_none());
        }
        for route in ["open/x", "open//", "other", "pr/1"] {
            let link = format!("mergeright://{route}?{query}");
            assert!(desktop_link(["mergeright", &link]).is_none(), "{link}");
        }
        assert!(desktop_link(["mergeright"]).is_none());
        assert!(desktop_link(["mergeright", "https://github.com/owner/repo/pull/1"]).is_none());
    }
}
