//! `--snapshot <path>`: draw the main window to a PNG, then quit.
//!
//! WKWebView renders the page itself, so this needs no Screen Recording permission. Meant for
//! `--demo`, to compare views without a person at the keyboard:
//!
//! ```text
//! MergeRight --demo --snapshot out.png
//! MergeRight --demo --snapshot out.png --command bucket:mine,next
//! ```
//!
//! `--command` takes a comma-separated list of the same command names the menu sends
//! (`bucket:<name>`, `next`, `diffLayout`, `open:<id>`), plus `tab:<name>` for the open pull
//! request's `conversation`, `files`, `checks` or `stack` tab and `whyRank` for its rank explanation.
//! Each runs in order before the capture.
//! Timing is fixed delays, not a load signal: 4 s before the capture, 8 s when commands are
//! given. `SNAPSHOT_SETTLE_MS` replaces every delay (first wait, each command, last wait) on a
//! slow machine.

use std::{path::PathBuf, time::Duration};

use block2::RcBlock;
use objc2::{class, msg_send, runtime::AnyObject, runtime::Bool};
use objc2_foundation::NSString;
use tauri::{AppHandle, Emitter, Manager};

use crate::desktop::COMMAND_EVENT;

pub struct Request {
    path: PathBuf,
    commands: Vec<String>,
}

pub fn request() -> Option<Request> {
    let mut path = None;
    let mut commands = Vec::new();
    let mut args = std::env::args().skip(1);
    while let Some(arg) = args.next() {
        match arg.as_str() {
            "--snapshot" => path = args.next().map(PathBuf::from),
            "--command" => {
                if let Some(list) = args.next() {
                    commands.extend(list.split(',').filter(|c| !c.is_empty()).map(String::from));
                }
            }
            _ => {}
        }
    }
    path.map(|path| Request { path, commands })
}

fn settle(default_ms: u64) -> Duration {
    let ms = std::env::var("SNAPSHOT_SETTLE_MS")
        .ok()
        .and_then(|value| value.parse::<u64>().ok())
        .unwrap_or(default_ms);
    Duration::from_millis(ms)
}

pub fn run(app: &AppHandle, request: Request) {
    let app = app.clone();
    std::thread::spawn(move || {
        // Let the demo inbox load and the UI register its command listener. Commands sent
        // sooner are dropped, so a run with commands waits longer.
        std::thread::sleep(settle(if request.commands.is_empty() { 4000 } else { 8000 }));
        for command in &request.commands {
            let _ = app.emit(COMMAND_EVENT, command.as_str());
            // A bucket or selection change awaits the engine before it redraws.
            std::thread::sleep(settle(3000));
        }
        std::thread::sleep(settle(1500));
        let Some(window) = app.get_webview_window("main") else {
            eprintln!("snapshot: no main window");
            app.exit(1);
            return;
        };
        let path = request.path;
        let done = app.clone();
        let started = window.with_webview(move |webview| {
            // SAFETY: `inner` is this window's WKWebView, valid for the closure's duration.
            unsafe { capture(webview.inner(), path, done) }
        });
        if let Err(error) = started {
            eprintln!("snapshot: {error}");
            app.exit(1);
        }
    });
}

/// Calls `-[WKWebView takeSnapshotWithConfiguration:completionHandler:]`, writes the PNG,
/// prints `snapshot: <path>` and exits the app.
unsafe fn capture(view: *mut std::ffi::c_void, path: PathBuf, app: AppHandle) {
    let view = &*(view as *const AnyObject);
    let handler = RcBlock::new(move |image: *mut AnyObject, error: *mut AnyObject| {
        let written = !image.is_null() && write_png(image, &path);
        if written {
            println!("snapshot: {}", path.display());
        } else {
            let _ = error;
            eprintln!("snapshot: could not draw the window to {}", path.display());
        }
        app.exit(if written { 0 } else { 1 });
    });
    let _: () = msg_send![
        view,
        takeSnapshotWithConfiguration: std::ptr::null::<AnyObject>(),
        completionHandler: &*handler
    ];
}

unsafe fn write_png(image: *mut AnyObject, path: &std::path::Path) -> bool {
    let tiff: *mut AnyObject = msg_send![image, TIFFRepresentation];
    if tiff.is_null() {
        return false;
    }
    let rep: *mut AnyObject = msg_send![class!(NSBitmapImageRep), imageRepWithData: tiff];
    if rep.is_null() {
        return false;
    }
    let properties: *mut AnyObject = msg_send![class!(NSDictionary), dictionary];
    // NSBitmapImageFileTypePNG
    let png: *mut AnyObject = msg_send![rep, representationUsingType: 4usize, properties: properties];
    if png.is_null() {
        return false;
    }
    let target = NSString::from_str(&path.to_string_lossy());
    let ok: Bool = msg_send![png, writeToFile: &*target, atomically: true];
    ok.as_bool()
}
