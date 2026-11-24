use base64::{engine::general_purpose::STANDARD, Engine};
use objc2::AnyThread;
use objc2_app_kit::{
    NSBitmapImageFileType, NSBitmapImageRep, NSDeviceRGBColorSpace, NSGraphicsContext, NSImage,
    NSImageSymbolConfiguration,
};
use objc2_foundation::{NSDictionary, NSPoint, NSRect, NSSize, NSString};
use std::collections::BTreeMap;
use tauri::AppHandle;

#[tauri::command]
pub async fn desktop_system_symbols(
    app: AppHandle,
    names: Vec<String>,
) -> Result<BTreeMap<String, String>, String> {
    crate::platform::validate_symbol_names(&names)?;

    let (send, receive) = tokio::sync::oneshot::channel();
    app.run_on_main_thread(move || {
        let symbols = names
            .into_iter()
            .filter_map(|name| render_symbol(&name).map(|png| (name, png)))
            .collect();
        let _ = send.send(symbols);
    })
    .map_err(|error| error.to_string())?;
    receive.await.map_err(|error| error.to_string())
}

fn render_symbol(key: &str) -> Option<String> {
    let (name, side, weight) = crate::platform::symbol_request(key);
    let symbol = NSImage::imageWithSystemSymbolName_accessibilityDescription(
        &NSString::from_str(name),
        None,
    )?;
    // Render the template supplied by the running OS. CSS provides the foreground
    // color, and the square canvas keeps the symbol centered in its control.
    // The 56pt-in-64px proportions, at the size the icon is drawn on screen.
    let side = side as isize;
    let pixels_per_unit = side as f64 / 64.0;
    let configuration = NSImageSymbolConfiguration::configurationWithPointSize_weight(
        56.0 * pixels_per_unit,
        font_weight(weight),
    );
    let symbol = symbol.imageWithSymbolConfiguration(&configuration)?;
    let intrinsic = symbol.size();
    if intrinsic.width <= 0.0 || intrinsic.height <= 0.0 {
        return None;
    }
    let bitmap = unsafe {
        // Null planes request storage owned by AppKit.
        NSBitmapImageRep::initWithBitmapDataPlanes_pixelsWide_pixelsHigh_bitsPerSample_samplesPerPixel_hasAlpha_isPlanar_colorSpaceName_bytesPerRow_bitsPerPixel(
            NSBitmapImageRep::alloc(), std::ptr::null_mut(), side, side, 8, 4, true, false,
            NSDeviceRGBColorSpace, 0, 0,
        )
    }?;
    let pixels = bitmap.bitmapData();
    if pixels.is_null() {
        return None;
    }
    // This bitmap has a single owned RGBA plane. Start with transparent pixels.
    unsafe { pixels.write_bytes(0, bitmap.bytesPerPlane() as usize) };
    let context = NSGraphicsContext::graphicsContextWithBitmapImageRep(&bitmap)?;
    let previous = NSGraphicsContext::currentContext();
    NSGraphicsContext::setCurrentContext(Some(&context));
    let scale = (60.0 * pixels_per_unit / intrinsic.width.max(intrinsic.height)).min(1.0);
    let width = intrinsic.width * scale;
    let height = intrinsic.height * scale;
    symbol.drawInRect(NSRect::new(
        NSPoint::new((side as f64 - width) / 2.0, (side as f64 - height) / 2.0),
        NSSize::new(width, height),
    ));
    NSGraphicsContext::setCurrentContext(previous.as_deref());
    let png = unsafe {
        bitmap.representationUsingType_properties(NSBitmapImageFileType::PNG, &NSDictionary::new())
    }?;
    Some(STANDARD.encode(png.to_vec()))
}

/// CSS weight to AppKit's NSFontWeight scale (ultraLight -0.8 ... black 0.62).
fn font_weight(css: u16) -> f64 {
    match css {
        100 => -0.8,
        200 => -0.6,
        300 => -0.4,
        500 => 0.23,
        600 => 0.3,
        700 => 0.4,
        800 => 0.56,
        900 => 0.62,
        _ => 0.0,
    }
}
