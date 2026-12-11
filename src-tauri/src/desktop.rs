use std::ptr::NonNull;
use std::sync::{atomic::{AtomicBool, Ordering}, Mutex};

use block2::RcBlock;
use objc2::MainThreadMarker;
use objc2_app_kit::{
    NSApplication, NSApplicationDidBecomeActiveNotification,
    NSApplicationDidResignActiveNotification, NSWindow, NSWindowStyleMask, NSWorkspace,
    NSWorkspaceDidWakeNotification, NSWorkspaceWillSleepNotification,
};
use objc2_foundation::{
    ns_string, NSNotification, NSNotificationCenter, NSProcessInfo,
    NSProcessInfoPowerStateDidChangeNotification, NSUserDefaults,
};
use serde::{Deserialize, Serialize};
use tauri::{
    image::Image,
    menu::{
        Menu, MenuBuilder, MenuEvent, MenuItem, SubmenuBuilder, HELP_SUBMENU_ID, WINDOW_SUBMENU_ID,
    },
    tray::{MouseButton, MouseButtonState, TrayIcon, TrayIconBuilder, TrayIconEvent},
    App, AppHandle, Emitter, LogicalSize, Manager, PhysicalPosition, Rect, RunEvent, State,
    WebviewUrl, WebviewWindow, WebviewWindowBuilder, Window, WindowEvent, Wry,
};

use crate::engine::{is_merge_right_link, Engine, URL_SCHEME};

const MAIN: &str = "main";
const TRAY_ID: &str = "mergeright-inbox";
const TRAY_WINDOW: &str = "tray";
const TRAY_WIDTH: f64 = 380.0;
const TRAY_EVENT: &str = "desktop://tray-state";
pub(crate) const COMMAND_EVENT: &str = "desktop://command";
const DEEP_LINK_EVENT: &str = "desktop://deep-link";

#[tauri::command]
pub fn desktop_titlebar_double_click(window: WebviewWindow) -> Result<(), String> {
    if window.label() != MAIN {
        return Err("This action belongs to the main window.".into());
    }
    let source = window.clone();
    window
        .run_on_main_thread(move || {
            let Ok(native) = source.ns_window() else {
                return;
            };
            let native = unsafe { &*native.cast::<NSWindow>() };
            let preference = NSUserDefaults::standardUserDefaults()
                .stringForKey(ns_string!("AppleActionOnDoubleClick"));
            match preference.as_deref().map(ToString::to_string).as_deref() {
                Some("None") => {}
                Some("Minimize") => native.performMiniaturize(None),
                Some("Fill") => {
                    let mask = native.styleMask();
                    if mask.contains(NSWindowStyleMask::Resizable)
                        && !mask.contains(NSWindowStyleMask::FullScreen)
                    {
                        if let Some(screen) = native.screen() {
                            native.setFrame_display_animate(screen.visibleFrame(), true, true);
                        }
                    }
                }
                _ => native.performZoom(None),
            }
        })
        .map_err(|error| error.to_string())
}

#[derive(Default)]
pub struct PendingLinks(Mutex<Vec<String>>);

#[derive(Clone, Deserialize, Serialize, Eq, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TrayRow {
    id: String,
    title: String,
    repo: String,
    number: u64,
    tier: usize,
    reason: String,
    attention: Vec<String>,
    updated: Option<i64>,
}

#[derive(Clone, Default, Deserialize, Serialize, Eq, PartialEq)]
#[serde(default, rename_all = "camelCase")]
pub struct TrayState {
    visible: bool,
    shows_count: bool,
    attention_count: u32,
    needs_review: Vec<TrayRow>,
    mine: Vec<TrayRow>,
    needs_review_total: usize,
    mine_total: usize,
    synced_at: Option<i64>,
    syncing: bool,
}

impl TrayState {
    fn panel_height(&self) -> f64 {
        let rows = self.needs_review.len() + self.mine.len();
        let groups =
            usize::from(!self.needs_review.is_empty()) + usize::from(!self.mine.is_empty());
        (89 + 23 * groups + 27 * rows).clamp(122, 489) as f64
    }
}

pub struct Desktop {
    tray: TrayIcon<Wry>,
    selection_actions: [MenuItem<Wry>; 6],
    rendered: Mutex<Option<(TrayState, bool)>>,
    /// A click built the panel, and its page has not asked for the state yet.
    tray_opening: AtomicBool,
}

fn shortcut(app: &AppHandle, id: &str, title: &str, key: &str) -> tauri::Result<MenuItem<Wry>> {
    MenuItem::with_id(app, id, title, true, Some(key))
}

fn app_menu(app: &AppHandle, selection: &[MenuItem<Wry>; 6]) -> tauri::Result<Menu<Wry>> {
    let app_menu = SubmenuBuilder::new(app, "MergeRight")
        .about(None)
        .separator()
        .item(&shortcut(app, "settings", "Settings…", "Cmd+Comma")?)
        .separator()
        .services()
        .separator()
        .item(&shortcut(app, "hide", "Hide MergeRight", "Shift+Cmd+H")?)
        .hide_others()
        .show_all()
        .separator()
        .item(&shortcut(app, "quit", "Quit MergeRight", "Cmd+Q")?)
        .build()?;
    let edit = SubmenuBuilder::new(app, "Edit")
        .undo()
        .redo()
        .separator()
        .cut()
        .copy()
        .paste()
        .select_all()
        .build()?;
    let view = SubmenuBuilder::new(app, "View")
        .item(&shortcut(
            app,
            "compactSidebar",
            "Toggle Compact Sidebar",
            "Ctrl+Cmd+S",
        )?)
        .item(&shortcut(app, "focusMode", "Focus Mode", "Alt+Cmd+S")?)
        .item(&shortcut(
            app,
            "diffLayout",
            "Toggle Diff Layout",
            "Shift+Cmd+D",
        )?)
        .separator()
        .fullscreen()
        .build()?;
    let mut pull_request = SubmenuBuilder::new(app, "Pull Request")
        .item(&shortcut(app, "refresh", "Refresh", "Cmd+R")?)
        .separator()
        .items(&[
            &selection[0],
            &selection[1],
            &selection[2],
            &selection[3],
            &selection[4],
            &selection[5],
        ])
        .separator()
        .item(&shortcut(
            app,
            "next",
            "Next Pull Request",
            "Cmd+ArrowDown",
        )?)
        .item(&shortcut(
            app,
            "previous",
            "Previous Pull Request",
            "Cmd+ArrowUp",
        )?)
        .separator();
    for (bucket, title, key) in [
        ("bucket:needsMyReview", "Needs my review", "Cmd+1"),
        ("bucket:mine", "My pull requests", "Cmd+2"),
        ("bucket:watching", "Watching", "Cmd+3"),
        ("bucket:following", "Following", "Cmd+4"),
        ("bucket:drafts", "Drafts", "Cmd+5"),
    ] {
        pull_request = pull_request.item(&shortcut(app, bucket, title, key)?);
    }
    let pull_request = pull_request
        .separator()
        .item(&shortcut(app, "search", "Find", "Cmd+F")?)
        .item(&shortcut(app, "findNext", "Find Next", "Cmd+G")?)
        .item(&shortcut(
            app,
            "previousChange",
            "Previous Change",
            "Cmd+J",
        )?)
        .item(&shortcut(app, "nextChange", "Next Change", "Cmd+K")?)
        .item(&shortcut(
            app,
            "foldFile",
            "Expand or Collapse File",
            "Shift+Cmd+L",
        )?)
        .item(&shortcut(
            app,
            "bookmarkFile",
            "Bookmark File",
            "Shift+Cmd+B",
        )?)
        .item(&shortcut(app, "previousFile", "Previous File", "Cmd+H")?)
        .item(&shortcut(app, "nextFile", "Next File", "Cmd+L")?)
        .item(&shortcut(
            app,
            "nextComment",
            "Next Comment",
            "Shift+Cmd+J",
        )?)
        .item(&shortcut(
            app,
            "findPrevious",
            "Find Previous",
            "Shift+Cmd+G",
        )?)
        .build()?;
    let window = SubmenuBuilder::with_id(app, WINDOW_SUBMENU_ID, "Window")
        .text("show", "Open MergeRight")
        .minimize()
        .close_window()
        .build()?;
    let whats_new = MenuItem::with_id(
        app,
        "whatsNew",
        "What’s New in MergeRight",
        !crate::whats_new::bundled().is_empty(),
        None::<&str>,
    )?;
    let help = SubmenuBuilder::with_id(app, HELP_SUBMENU_ID, "Help")
        .text("documentation", "MergeRight Help")
        .item(&shortcut(
            app,
            "keyboardShortcuts",
            "Keyboard Shortcuts",
            "Cmd+Slash",
        )?)
        .separator()
        .item(&whats_new)
        .text("acknowledgements", "Acknowledgements")
        .separator()
        .text("reportProblem", "Report a Problem…")
        .text("sourceCode", "MergeRight on GitHub")
        .build()?;
    MenuBuilder::new(app)
        .items(&[&app_menu, &edit, &view, &pull_request, &window, &help])
        .build()
}

fn open_tray(app: &AppHandle, anchor: Rect) -> tauri::Result<()> {
    // The panel is a whole web process, so the first click builds it. Its page asks for the
    // state when it has loaded, and `desktop_tray_state` shows the panel then. A second click
    // before that shows or hides the panel here, so the page load no longer shows it.
    let desktop = app.state::<Desktop>();
    desktop.tray_opening.store(false, Ordering::Relaxed);
    let (window, loaded) = match app.get_webview_window(TRAY_WINDOW) {
        Some(window) => (window, true),
        None => {
            let page = WebviewUrl::App("tray-window.html".into());
            let window = WebviewWindowBuilder::new(app, TRAY_WINDOW, page)
                .title("MergeRight menu bar")
                .inner_size(TRAY_WIDTH, 122.0)
                .decorations(false)
                .resizable(false)
                .visible(false)
                .focused(false)
                .skip_taskbar(true)
                .always_on_top(true)
                .accept_first_mouse(true)
                .build()?;
            (window, false)
        }
    };
    if window.is_visible()? {
        return window.hide();
    }
    let state = tray_state(&desktop);
    window.set_size(LogicalSize::new(TRAY_WIDTH, state.panel_height()))?;
    let point = anchor.position.to_physical::<f64>(window.scale_factor()?);
    let monitor = window.monitor_from_point(point.x, point.y)?;
    let scale = monitor
        .as_ref()
        .map_or(window.scale_factor()?, |monitor| monitor.scale_factor());
    let size = anchor.size.to_physical::<f64>(scale);
    let panel_width = TRAY_WIDTH * scale;
    let mut x = point.x + (size.width - panel_width) / 2.0;
    if let Some(monitor) = monitor {
        let left = monitor.position().x as f64;
        let right = left + monitor.size().width as f64 - panel_width;
        x = x.clamp(left, right.max(left));
    }
    window.set_position(PhysicalPosition::new(
        x.round() as i32,
        (point.y + size.height).round() as i32,
    ))?;
    if !loaded {
        desktop.tray_opening.store(true, Ordering::Relaxed);
        return Ok(());
    }
    let _ = app.emit_to(TRAY_WINDOW, TRAY_EVENT, state);
    window.show()?;
    window.set_focus()
}

fn restore_main_frame(app: &AppHandle) -> tauri::Result<()> {
    let Some(window) = app.get_webview_window(MAIN) else {
        return Ok(());
    };
    let native = window.ns_window()?.cast::<objc2_app_kit::NSWindow>();
    // Setup runs on the main thread while Tauri owns this native window.
    if let Some(native) = unsafe { native.as_ref() } {
        let name = objc2_foundation::NSString::from_str("MergeRight main window");
        native.setFrameUsingName(&name);
        native.setFrameAutosaveName(&name);
    }
    Ok(())
}

pub fn init(app: &mut App, demo: bool) -> tauri::Result<()> {
    let handle = app.handle();
    observe_lifecycle(handle.state::<Engine>().inner());
    if !demo {
        let _ = restore_main_frame(handle);
    }
    let selection_actions = [
        shortcut(handle, "approve", "Approve", "Shift+Cmd+A")?,
        shortcut(handle, "requestChanges", "Request Changes", "Shift+Cmd+R")?,
        shortcut(handle, "merge", "Merge…", "Shift+Cmd+Enter")?,
        shortcut(handle, "openBrowser", "Open in Browser", "Cmd+Enter")?,
        shortcut(handle, "stack", "Show Stack", "Shift+Cmd+K")?,
        shortcut(handle, "muteRepo", "Mute Repository", "Shift+Cmd+M")?,
    ];
    for action in &selection_actions {
        action.set_enabled(false)?;
    }
    handle.set_menu(app_menu(handle, &selection_actions)?)?;
    let tray = TrayIconBuilder::with_id(TRAY_ID)
        .icon(Image::from_bytes(include_bytes!("../icons/menu.png"))?)
        .icon_as_template(true)
        .tooltip("MergeRight")
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                rect,
                ..
            } = event
            {
                let _ = open_tray(tray.app_handle(), rect);
            }
        })
        .build(handle)?;
    app.manage(Desktop {
        tray,
        selection_actions,
        rendered: Mutex::new(None),
        tray_opening: AtomicBool::new(false),
    });
    crate::desktop_notifications::initialize(handle);
    Ok(())
}

fn observe_lifecycle(engine: &Engine) {
    let main = MainThreadMarker::new().expect("desktop setup runs on the main thread");
    engine.set_active(NSApplication::sharedApplication(main).isActive());
    let process = NSProcessInfo::processInfo();
    engine.set_low_power(process.isLowPowerModeEnabled());
    let application = NSNotificationCenter::defaultCenter();
    {
        let engine = engine.clone();
        let block = RcBlock::new(move |_: NonNull<NSNotification>| {
            engine.set_low_power(NSProcessInfo::processInfo().isLowPowerModeEnabled());
        });
        // The default center retains the observer for the life of the application.
        unsafe {
            application.addObserverForName_object_queue_usingBlock(
                Some(NSProcessInfoPowerStateDidChangeNotification),
                None,
                None,
                &block,
            )
        };
    }
    let workspace = NSWorkspace::sharedWorkspace().notificationCenter();
    // These notification names are AppKit process-wide constants. The centers retain each
    // observer for the life of the application, including while its windows are hidden.
    let observers = unsafe {
        [
            (
                &*application,
                NSApplicationDidBecomeActiveNotification,
                Engine::set_active as fn(&Engine, bool),
                true,
            ),
            (
                &*application,
                NSApplicationDidResignActiveNotification,
                Engine::set_active,
                false,
            ),
            (
                &*workspace,
                NSWorkspaceWillSleepNotification,
                Engine::set_suspended,
                true,
            ),
            (
                &*workspace,
                NSWorkspaceDidWakeNotification,
                Engine::set_suspended,
                false,
            ),
        ]
    };
    for (center, name, update, flag) in observers {
        let engine = engine.clone();
        let block = RcBlock::new(move |_: NonNull<NSNotification>| update(&engine, flag));
        // The block captures only the thread-safe engine, callback and state.
        unsafe {
            center.addObserverForName_object_queue_usingBlock(Some(name), None, None, &block)
        };
    }
}

#[tauri::command]
pub fn desktop_update(
    app: AppHandle,
    desktop: State<'_, Desktop>,
    mut tray: TrayState,
    has_selection: bool,
) -> Result<(), String> {
    tray.needs_review.truncate(8);
    tray.mine.truncate(5);
    let mut rendered = desktop.rendered.lock().map_err(|err| err.to_string())?;
    let update = || -> tauri::Result<()> {
        if rendered
            .as_ref()
            .is_none_or(|(_, selected)| *selected != has_selection)
        {
            for action in &desktop.selection_actions {
                action.set_enabled(has_selection)?;
            }
        }
        if rendered.as_ref().is_none_or(|(last, _)| last != &tray) {
            let title = (tray.shows_count && tray.attention_count > 0)
                .then(|| tray.attention_count.to_string());
            desktop.tray.set_title(title)?;
            desktop.tray.set_visible(tray.visible)?;
            if let Some(window) = app.get_webview_window(TRAY_WINDOW) {
                if !tray.visible {
                    let _ = window.hide();
                } else if window.is_visible().unwrap_or(false)
                    && rendered
                        .as_ref()
                        .is_none_or(|(last, _)| last.panel_height() != tray.panel_height())
                {
                    let _ = window.set_size(LogicalSize::new(TRAY_WIDTH, tray.panel_height()));
                }
            }
            let _ = app.emit_to(TRAY_WINDOW, TRAY_EVENT, &tray);
        }
        Ok(())
    };
    update().map_err(|err| err.to_string())?;
    *rendered = Some((tray, has_selection));
    Ok(())
}

static NATIVE_GLASS: AtomicBool = AtomicBool::new(false);

/// Puts the system sidebar material behind the transparent main window.
#[cfg(feature = "native-glass")]
pub fn apply_native_glass(app: &App) {
    use tauri::window::{Effect, EffectState, EffectsBuilder};
    let effects = EffectsBuilder::new()
        .effect(Effect::Sidebar)
        .state(EffectState::FollowsWindowActiveState)
        .build();
    if let Some(window) = app.get_webview_window(MAIN) {
        NATIVE_GLASS.store(window.set_effects(effects).is_ok(), Ordering::Relaxed);
    }
}

#[tauri::command]
pub fn desktop_native_glass() -> bool {
    NATIVE_GLASS.load(Ordering::Relaxed)
}

#[tauri::command]
pub fn desktop_tray_state(window: WebviewWindow, desktop: State<'_, Desktop>) -> TrayState {
    // The page of a panel built by a click has loaded: `open_tray` left the panel for it to show.
    // Any other call (a reload, a focus) only reads the state.
    let state = tray_state(&desktop);
    if window.label() == TRAY_WINDOW
        && desktop.tray_opening.swap(false, Ordering::Relaxed)
        && state.visible
    {
        let _ = window.show().and_then(|()| window.set_focus());
    }
    state
}

fn tray_state(desktop: &Desktop) -> TrayState {
    let rendered = desktop.rendered.lock().ok();
    rendered
        .as_ref()
        .and_then(|rendered| rendered.as_ref())
        .map(|(tray, _)| tray.clone())
        .unwrap_or_default()
}

#[tauri::command]
pub async fn desktop_tray_action(
    window: WebviewWindow,
    engine: State<'_, crate::engine::Engine>,
    action: String,
    id: Option<String>,
) -> Result<(), String> {
    if window.label() != TRAY_WINDOW {
        return Err("This action belongs to the menu bar panel.".into());
    }
    let engine = engine.inner().clone();
    let app = window.app_handle().clone();
    if action == "refresh" {
        return engine.refresh().await;
    }
    window.hide().map_err(|error| error.to_string())?;
    match action.as_str() {
        "dismiss" => {}
        "show" => raise_window(&app),
        "settings" => return crate::open_settings_window(app.clone()).await,
        "quit" => app.exit(0),
        "review" => {
            raise_window(&app);
            let _ = app.emit_to(MAIN, COMMAND_EVENT, "bucket:needsMyReview");
        }
        "open" | "browser" => {
            let id = id
                .filter(|id| !id.is_empty())
                .ok_or("Missing pull request.")?;
            if action == "browser" {
                engine
                    .dispatch("openBrowser", serde_json::json!({"id":id}))
                    .await?;
            } else {
                let encoded =
                    percent_encoding::utf8_percent_encode(&id, percent_encoding::NON_ALPHANUMERIC);
                let link = url::Url::parse(&format!("{URL_SCHEME}://pr/{encoded}"))
                    .map_err(|error| error.to_string())?;
                engine.resolve_link(link).await;
                raise_window(&app);
                let _ = app.emit_to(MAIN, DEEP_LINK_EVENT, ());
            }
        }
        _ => return Err("Unknown menu bar action.".into()),
    }
    Ok(())
}

#[tauri::command]
pub fn desktop_take_links(links: State<'_, PendingLinks>) -> Result<Vec<String>, String> {
    let mut links = links.0.lock().map_err(|err| err.to_string())?;
    Ok(std::mem::take(&mut *links))
}

pub fn raise_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window(MAIN) {
        let _ = app.show();
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

pub fn on_menu_event(app: &AppHandle, event: MenuEvent) {
    let command = event.id().0.as_str();
    match command {
        "show" => raise_window(app),
        "hide" => {
            let _ = app.hide();
        }
        "quit" => app.exit(0),
        "settings" | "refresh" | "search" | "findNext" | "findPrevious" | "nextComment"
        | "previousChange" | "nextChange" | "foldFile" | "bookmarkFile" | "previousFile"
        | "nextFile" | "approve" | "requestChanges" | "merge" | "openBrowser" | "stack"
        | "muteRepo" | "next" | "previous" | "compactSidebar" | "focusMode" | "diffLayout"
        | "whatsNew" | "acknowledgements" | "keyboardShortcuts" => {
            raise_window(app);
            let _ = app.emit(COMMAND_EVENT, command);
        }
        command if command.starts_with("open:") || command.starts_with("bucket:") => {
            raise_window(app);
            let _ = app.emit(COMMAND_EVENT, command);
        }
        // These open the browser, so the window stays where it is. The interface holds the links.
        "documentation" | "reportProblem" | "sourceCode" => {
            let _ = app.emit(COMMAND_EVENT, command);
        }
        _ => {}
    }
}

pub fn on_window_event(window: &Window, event: &WindowEvent) {
    if window.label() == TRAY_WINDOW && matches!(event, WindowEvent::Focused(false)) {
        let _ = window.hide();
    }
    if window.label() == MAIN {
        if let WindowEvent::CloseRequested { api, .. } = event {
            api.prevent_close();
            let _ = window.hide();
        }
    }
}

pub fn on_run_event(app: &AppHandle, event: RunEvent) {
    match event {
        RunEvent::Opened { urls, .. } => {
            let urls: Vec<String> = urls
                .into_iter()
                .filter(is_merge_right_link)
                .map(Into::into)
                .collect();
            if urls.is_empty() {
                return;
            }
            let pending = app.state::<PendingLinks>();
            if let Ok(mut links) = pending.0.lock() {
                links.extend(urls);
            }
            raise_window(app);
            let _ = app.emit(DEEP_LINK_EVENT, ());
        }
        RunEvent::Reopen { .. } => raise_window(app),
        _ => {}
    }
}

