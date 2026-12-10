fn main() {
    println!("cargo:rerun-if-changed=../ui");
    println!("cargo:rerun-if-changed=src/reduce_transparency.m");
    // The Mac and iPhone share the Reduce Transparency bridge.
    let os = std::env::var("CARGO_CFG_TARGET_OS").unwrap_or_default();
    if os == "macos" || os == "ios" {
        cc::Build::new()
            .file("src/reduce_transparency.m")
            .flag("-fobjc-arc")
            .compile("reduce_transparency");
    }
    tauri_build::build();
}
