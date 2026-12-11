use objc2::MainThreadMarker;
use objc2_app_kit::{NSBezierPath, NSColor, NSScreen, NSWindow};
use objc2_foundation::{NSPoint, NSRect, NSSize};
use objc2_quartz_core::CAShapeLayer;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::sync::Mutex;
use tauri::{
    AppHandle, Emitter, LogicalPosition, LogicalSize, Manager, State, WebviewUrl,
    WebviewWindow, WebviewWindowBuilder, Window, WindowEvent,
};

const PANEL: &str = "label-panel";
const MAIN: &str = "main";
const SESSION_EVENT: &str = "desktop://label-panel";
const UPDATE_EVENT: &str = "desktop://labels-updated";
const FOCUS_EVENT: &str = "desktop://labels-closed";
const WIDTH: f64 = 300.0;
const HEIGHT: f64 = 340.0;
const MINIMUM_PANEL_HEIGHT: f64 = 100.0;
const CORNER_RADIUS: f64 = 18.0;
const POINTER_HEIGHT: f64 = 11.0;
const POINTER_HALF_WIDTH: f64 = 11.0;

pub fn is_label_window(label: &str) -> bool {
    label == PANEL
}

#[derive(Clone, Default, Serialize)]
pub struct LabelSession {
    id: Option<String>,
    serial: u64,
    pointer: Option<LabelPointer>,
}

#[derive(Clone, Copy, PartialEq, Serialize, Debug)]
#[serde(rename_all = "camelCase")]
enum PointerEdge {
    Top,
    Bottom,
}

#[derive(Clone, Copy, PartialEq, Serialize, Debug)]
#[serde(rename_all = "camelCase")]
struct LabelPointer {
    edge: PointerEdge,
    tip: f64,
    base: f64,
    height: f64,
    half_width: f64,
}

#[derive(Default)]
struct LabelState {
    ready: bool,
    session: LabelSession,
}

#[derive(Default)]
pub struct LabelPanel(Mutex<LabelState>);

#[derive(Deserialize)]
pub struct LabelAnchor {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
}

/// Builds the hidden panel. Call it on the main thread.
fn build(app: &AppHandle) -> tauri::Result<()> {
    let panel = WebviewWindowBuilder::new(app, PANEL, WebviewUrl::App("label-window.html".into()))
        .title("PR labels")
        .inner_size(WIDTH, HEIGHT + POINTER_HEIGHT)
        .decorations(false)
        .resizable(false)
        .minimizable(false)
        .maximizable(false)
        .visible(false)
        .focused(false)
        .skip_taskbar(true)
        .accept_first_mouse(true)
        .build()?;
    let native = panel.ns_window()?.cast::<NSWindow>();
    // This runs on the main thread while Tauri owns the window.
    if let Some(window) = unsafe { native.as_ref() } {
        window.setOpaque(false);
        window.setBackgroundColor(Some(&NSColor::clearColor()));
        if let Some(view) = window.contentView() {
            view.setWantsLayer(true);
        }
    }
    Ok(())
}

struct WorkArea {
    origin: LogicalPosition<f64>,
    size: LogicalSize<f64>,
}

struct PanelPlacement {
    position: LogicalPosition<f64>,
    size: LogicalSize<f64>,
    pointer: Option<LabelPointer>,
}

fn place_panel(center: f64, top: f64, bottom: f64, area: WorkArea) -> PanelPlacement {
    let padding = 6.0;
    let gap = 3.0;
    let width = WIDTH.min(area.size.width - padding * 2.0).max(1.0);
    let available = (area.size.height - padding * 2.0).max(1.0);
    let left = area.origin.x + padding;
    let upper = area.origin.y + padding;
    let right = (left + area.size.width - padding * 2.0 - width).max(left);
    let lower = upper + available;
    let x = (center - width / 2.0).clamp(left, right);
    let below = (bottom + gap).clamp(upper, lower);
    let above = (top - gap).clamp(upper, lower);
    let below_space = lower - below;
    let above_space = above - upper;
    let points_up = below_space >= HEIGHT + POINTER_HEIGHT || below_space >= above_space;
    let room = if points_up { below_space } else { above_space };
    if room < MINIMUM_PANEL_HEIGHT + POINTER_HEIGHT {
        let height = HEIGHT.min(available);
        return PanelPlacement {
            position: LogicalPosition::new(x, below.clamp(upper, lower - height)),
            size: LogicalSize::new(width, height),
            pointer: None,
        };
    }
    let height = (HEIGHT + POINTER_HEIGHT).min(room);
    let y = if points_up { below } else { above - height };
    let tip = (center - x).clamp(0.5, width - 0.5);
    let half_width = POINTER_HALF_WIDTH.min(width / 4.0);
    let base_inset = (CORNER_RADIUS + half_width).min(width / 2.0);
    PanelPlacement {
        position: LogicalPosition::new(x, y),
        size: LogicalSize::new(width, height),
        pointer: Some(LabelPointer {
            edge: if points_up {
                PointerEdge::Top
            } else {
                PointerEdge::Bottom
            },
            tip,
            base: tip.clamp(base_inset, width - base_inset),
            height: POINTER_HEIGHT,
            half_width,
        }),
    }
}

fn place_native_panel(
    main: &WebviewWindow,
    panel: &WebviewWindow,
    anchor: LabelAnchor,
) -> tauri::Result<Option<LabelPointer>> {
    let marker = MainThreadMarker::new().ok_or(tauri::Error::WindowNotFound)?;
    let main = main.ns_window()?.cast::<NSWindow>();
    let panel = panel.ns_window()?.cast::<NSWindow>();
    // The window handles remain valid for this main-thread callback.
    let main = unsafe { main.as_ref() }.ok_or(tauri::Error::WindowNotFound)?;
    let panel = unsafe { panel.as_ref() }.ok_or(tauri::Error::WindowNotFound)?;
    let content = main.contentRectForFrameRect(main.frame());
    // Negating Cocoa's y-coordinate yields a top-down space in points on every display.
    let center = content.origin.x + anchor.x + anchor.width / 2.0;
    let top = -content.origin.y - content.size.height + anchor.y;
    let bottom = top + anchor.height;
    let center_y = -(top + bottom) / 2.0;
    let screen = NSScreen::screens(marker)
        .iter()
        .find(|screen| {
            let frame = screen.frame();
            (frame.origin.x..frame.origin.x + frame.size.width).contains(&center)
                && (frame.origin.y..frame.origin.y + frame.size.height).contains(&center_y)
        })
        .or_else(|| main.screen())
        .ok_or(tauri::Error::WindowNotFound)?;
    let visible = screen.visibleFrame();
    let placement = place_panel(
        center,
        top,
        bottom,
        WorkArea {
            origin: LogicalPosition::new(visible.origin.x, -visible.origin.y - visible.size.height),
            size: LogicalSize::new(visible.size.width, visible.size.height),
        },
    );
    let PanelPlacement {
        position,
        size,
        pointer,
    } = placement;
    let bounds = NSRect::new(NSPoint::ZERO, NSSize::new(size.width, size.height));
    panel.setFrame_display(
        NSRect::new(
            NSPoint::new(position.x, -position.y - size.height),
            bounds.size,
        ),
        false,
    );
    let view = panel.contentView().ok_or(tauri::Error::WindowNotFound)?;
    let layer = view.layer().ok_or(tauri::Error::WindowNotFound)?;
    let y_at_top = layer.isGeometryFlipped();
    let mask = CAShapeLayer::new();
    let scale = panel.backingScaleFactor();
    mask.setFrame(bounds);
    mask.setContentsScale(scale);
    let mut body = bounds;
    if let Some(pointer) = pointer {
        let points_to_origin = (pointer.edge == PointerEdge::Top) == y_at_top;
        body.size.height -= pointer.height;
        let (tip_y, base_y) = if points_to_origin {
            body.origin.y = pointer.height;
            (0.0, pointer.height + 1.0)
        } else {
            (size.height, body.size.height - 1.0)
        };
        let path = NSBezierPath::new();
        path.moveToPoint(NSPoint::new(pointer.base - pointer.half_width, base_y));
        path.lineToPoint(NSPoint::new(pointer.tip, tip_y));
        path.lineToPoint(NSPoint::new(pointer.base + pointer.half_width, base_y));
        path.closePath();
        let pointer_layer = CAShapeLayer::new();
        pointer_layer.setFrame(bounds);
        pointer_layer.setContentsScale(scale);
        pointer_layer.setPath(Some(&path.CGPath()));
        mask.addSublayer(&pointer_layer);
    }
    let radius = CORNER_RADIUS
        .min(body.size.width / 2.0)
        .min(body.size.height / 2.0);
    let body_path = NSBezierPath::bezierPathWithRoundedRect_xRadius_yRadius(body, radius, radius);
    mask.setPath(Some(&body_path.CGPath()));
    // Shaping the native content also clips WKWebView's default opaque page backing.
    unsafe { layer.setMask(Some(&mask)) };
    panel.invalidateShadow();
    Ok(pointer)
}

#[tauri::command]
pub async fn desktop_label_open(
    main: WebviewWindow,
    id: String,
    anchor: LabelAnchor,
) -> Result<u64, String> {
    if main.label() != MAIN
        || id.is_empty()
        || ![anchor.x, anchor.y, anchor.width, anchor.height]
            .into_iter()
            .all(f64::is_finite)
        || anchor.width <= 0.0
        || anchor.height <= 0.0
    {
        return Err(
            "The label picker needs a pull request and an anchor in the main window.".into(),
        );
    }
    let app = main.app_handle().clone();
    // The panel is a whole web process, so the first picker builds it and waits for its page.
    // The in-window picker opens instead if the panel cannot open or takes too long.
    if app.get_webview_window(PANEL).is_none() {
        let (send, receive) = tokio::sync::oneshot::channel();
        let handle = app.clone();
        app.run_on_main_thread(move || {
            let _ = send.send(build(&handle).map_err(|error| error.to_string()));
        })
        .map_err(|error| error.to_string())?;
        receive.await.map_err(|error| error.to_string())??;
        let panel = app.state::<LabelPanel>();
        for _ in 0..40 {
            if panel.0.lock().is_ok_and(|state| state.ready) {
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(50)).await;
        }
    }
    let (send, receive) = tokio::sync::oneshot::channel();
    app.clone()
        .run_on_main_thread(move || {
            let result = (|| -> Result<u64, String> {
                let state = app.state::<LabelPanel>();
                if !state.0.lock().map_err(|error| error.to_string())?.ready {
                    return Err("The label window is still loading.".into());
                }
                let panel = app
                    .get_webview_window(PANEL)
                    .ok_or("The label window is unavailable.")?;
                let pointer =
                    place_native_panel(&main, &panel, anchor).map_err(|error| error.to_string())?;
                let session = {
                    let mut state = state.0.lock().map_err(|error| error.to_string())?;
                    state.session.serial = state.session.serial.wrapping_add(1);
                    state.session.id = Some(id);
                    state.session.pointer = pointer;
                    state.session.clone()
                };
                let serial = session.serial;
                let reveal = || -> tauri::Result<()> {
                    app.emit_to(PANEL, SESSION_EVENT, session)?;
                    panel.show()?;
                    panel.set_focus()?;
                    panel.as_ref().set_focus()
                };
                if let Err(error) = reveal() {
                    close(&app, false, Some(serial));
                    return Err(error.to_string());
                }
                Ok(serial)
            })();
            let _ = send.send(result);
        })
        .map_err(|error| error.to_string())?;
    receive.await.map_err(|error| error.to_string())?
}

#[tauri::command]
pub fn desktop_label_state(
    window: WebviewWindow,
    state: State<'_, LabelPanel>,
) -> Result<LabelSession, String> {
    if window.label() != PANEL {
        return Err("Label window state belongs to the label window.".into());
    }
    let mut state = state.0.lock().map_err(|error| error.to_string())?;
    state.ready = true;
    Ok(state.session.clone())
}

#[tauri::command]
pub async fn desktop_label_close(window: WebviewWindow, serial: u64) -> Result<(), String> {
    if !matches!(window.label(), MAIN | PANEL) {
        return Err("This window cannot dismiss the label picker.".into());
    }
    close(window.app_handle(), window.label() == PANEL, Some(serial));
    Ok(())
}

#[tauri::command]
pub async fn desktop_label_action(
    window: WebviewWindow,
    state: State<'_, LabelPanel>,
    engine: State<'_, crate::Engine>,
    serial: u64,
    payload: Value,
) -> Result<Value, String> {
    if window.label() != PANEL
        || !matches!(
            payload["kind"].as_str(),
            Some("labelChoices" | "setLabel" | "createAndApplyLabel")
        )
    {
        return Err("This action does not belong to the label picker.".into());
    }
    let id = payload["id"].as_str().ok_or("Missing pull request.")?;
    {
        let state = state.0.lock().map_err(|error| error.to_string())?;
        if state.session.id.as_deref() != Some(id) || state.session.serial != serial {
            return Err("The label picker is closed for this pull request.".into());
        }
    }
    engine.dispatch("write", payload).await
}

#[tauri::command]
pub fn desktop_label_changed(window: WebviewWindow, id: String) -> Result<(), String> {
    if window.label() != PANEL {
        return Err("Only the label window can publish this update.".into());
    }
    window
        .emit_to(MAIN, UPDATE_EVENT, id)
        .map_err(|error| error.to_string())
}

fn close(app: &AppHandle, restore_focus: bool, serial: Option<u64>) {
    let Some(state) = app.try_state::<LabelPanel>() else {
        return;
    };
    let (id, session) = {
        let Ok(mut state) = state.0.lock() else {
            return;
        };
        if serial.is_some_and(|serial| serial != state.session.serial) {
            return;
        }
        let Some(id) = state.session.id.take() else {
            return;
        };
        state.session.serial = state.session.serial.wrapping_add(1);
        state.session.pointer = None;
        (id, state.session.clone())
    };
    let closed = session.serial;
    let _ = app.emit_to(PANEL, SESSION_EVENT, session);
    if let Some(panel) = app.get_webview_window(PANEL) {
        let _ = panel.hide();
    }
    if let Some(main) = app.get_webview_window(MAIN) {
        if restore_focus {
            let _ = main.set_focus();
        }
        let _ = app.emit_to(
            MAIN,
            FOCUS_EVENT,
            serde_json::json!({"id":id,"serial":closed,"restoreFocus":restore_focus}),
        );
    }
}

pub fn on_window_event(window: &Window, event: &WindowEvent) {
    match (window.label(), event) {
        (PANEL, WindowEvent::Focused(false)) if !window.is_focused().unwrap_or(false) => {
            close(window.app_handle(), false, None);
        }
        (PANEL, WindowEvent::CloseRequested { api, .. }) => {
            api.prevent_close();
            close(window.app_handle(), true, None);
        }
        (MAIN, WindowEvent::CloseRequested { .. }) => {
            close(window.app_handle(), false, None);
        }
        _ => {}
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn label_window_uses_the_monitor_instead_of_the_main_window() {
        let area = || WorkArea {
            origin: LogicalPosition::new(-800.0, 20.0),
            size: LogicalSize::new(700.0, 900.0),
        };
        let right = place_panel(-107.5, 142.5, 162.5, area());
        assert_eq!(right.position, LogicalPosition::new(-406.0, 165.5));
        assert_eq!(right.size, LogicalSize::new(300.0, 351.0));
        let pointer = right.pointer.unwrap();
        assert_eq!(pointer.edge, PointerEdge::Top);
        assert_eq!(right.position.x + pointer.tip, -107.5);
        assert_eq!(pointer.base, 271.0);

        let upper = place_panel(-797.5, 850.0, 870.0, area());
        assert_eq!(upper.position, LogicalPosition::new(-794.0, 496.0));
        let pointer = upper.pointer.unwrap();
        assert_eq!(pointer.edge, PointerEdge::Bottom);
        assert_eq!(pointer.tip, 0.5);
        assert_eq!(pointer.base, 29.0);
        assert_eq!(upper.position.y + upper.size.height, 847.0);
    }

    #[test]
    fn label_window_stays_reachable_on_a_short_display() {
        let area = WorkArea {
            origin: LogicalPosition::new(0.0, 24.0),
            size: LogicalSize::new(260.0, 220.0),
        };
        let placement = place_panel(250.0, 150.0, 170.0, area);
        assert_eq!(placement.position, LogicalPosition::new(6.0, 30.0));
        assert_eq!(placement.size, LogicalSize::new(248.0, 117.0));
        assert_eq!(placement.pointer.unwrap().edge, PointerEdge::Bottom);
    }

    #[test]
    fn label_window_omits_pointer_if_neither_side_can_show_the_controls() {
        let area = WorkArea {
            origin: LogicalPosition::new(0.0, 24.0),
            size: LogicalSize::new(270.0, 180.0),
        };
        let placement = place_panel(130.0, 100.0, 120.0, area);
        assert_eq!(placement.position, LogicalPosition::new(6.0, 30.0));
        assert_eq!(placement.size, LogicalSize::new(258.0, 168.0));
        assert!(placement.pointer.is_none());
    }
}
