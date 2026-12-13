// The Reduce Transparency bridge (src/reduce_transparency.m, shared by the Mac and iPhone), in a real
// WKWebView: the attribute reaches the open page at once and every later document, and the newest
// setting wins. The check is Objective-C, so this builds and runs it with clang.
#[cfg(target_os = "macos")]
#[test]
fn reduce_transparency_marks_the_open_page_and_every_later_one() {
    use std::process::Command;
    let root = env!("CARGO_MANIFEST_DIR");
    // WebKit creates its caches under $TMPDIR/<executable name>/WebKit.
    let name = format!("mergeright-transparency-{}", uuid::Uuid::new_v4());
    let directory = std::env::temp_dir().join(&name);
    std::fs::create_dir(&directory).unwrap();
    let binary = directory.join(name);
    let built = Command::new("clang")
        .args(["-fobjc-arc", "-framework", "AppKit", "-framework", "WebKit"])
        .arg(format!("{root}/tests/mac_reduce_transparency.m"))
        .arg(format!("{root}/src/reduce_transparency.m"))
        .arg("-o")
        .arg(&binary)
        .status()
        .expect("clang runs");
    assert!(built.success(), "the check compiles");
    let ran = Command::new(&binary).status().expect("the check runs");
    let _ = std::fs::remove_dir_all(&directory);
    assert!(
        ran.success(),
        "the check passes (its log says which step failed)"
    );
}
