# Native window effects versus a shared component stylesheet

## What is already available in the two apps?

### Takeaway
Both apps already lock a Tauri version with real macOS Liquid Glass. Neither enables a native window effect in its checked-in window configuration. The reusable starting point for individual HTML controls is their existing CSS; Moomux already has a separate native UIKit implementation for one terminal surface.

### Cited Findings
- Both manifests request Rust `tauri = "2"`; both lock Tauri **2.12.3**, Wry **0.57.0**, and **window-vibrancy 0.8.1**. Window-vibrancy is Tauri's desktop dependency, not an app-declared component library. MergeRight enables tray/icon features and already has target-specific AppKit bindings; Moomux specifies no Tauri features on the dependency itself. Neither needs an extra crate or JS dependency to configure Tauri window effects. [MergeRight manifest][mr-cargo] · [lock][mr-lock] · [Moomux manifest][mx-cargo] · [lock][mx-lock] · [Tauri manifest][tauri-cargo]
- MergeRight serves `../ui` directly with global Tauri enabled: ordinary linked stylesheets and a module script, vendored Hunkwork and Mermaid assets. No root npm build is part of that frontend pipeline. Moomux also uses global Tauri, but esbuild **0.25.12** bundles `ui/app.js` including CSS imports, then copies HTML and prepares auxiliary assets into `../dist`. Its runtime packages include xterm.js **5.5.0** with add-ons, Hunkwork web **0.1.0** via release tarball, markdown-it and qrcode-generator; no general-purpose component framework is listed. Both restrict assets with CSP. [MergeRight config][mr-conf] · [HTML][mr-html] · [assets][mr-vendor] · [Moomux package][mx-package] · [entry point][mx-js] · [config][mx-conf]
- The macOS title bars already use overlays and positioned traffic lights. MergeRight has shared CSS material rules including a reduced-transparency override; both apps use CSS blur for desktop menus. On iPhone, Moomux's `PhoneGhosttyKeyBar.swift` explicitly constructs interactive `UIGlassEffect(.regular)` in `UIVisualEffectView` for native terminal accessories. That is actual system glass, not evidence the HTML controls are native. [MergeRight macOS config][mr-mac] · [CSS][mr-css] · [Moomux config][mx-conf] · [row menu][mx-menu] · [key bar][mx-keybar]
- Both configure macOS **27.0** and iOS **27.0** minimums; both Android app projects set `minSdk = 24`. MergeRight documents Windows 11 and Ubuntu 24.04 LTS. Moomux describes Windows (WebView2) and Ubuntu (GTK 3 / WebKitGTK 4.1) as previews; a minimum Windows build is not stated in that matrix. Both release pipelines include Android and **Mac and iPhone TestFlight** in addition to notarized Mac direct distribution. [MergeRight config][mr-conf] · [Android][mr-android] · [platforms][mr-readme] · [release][mr-release] · [Moomux config][mx-conf] · [Android][mx-android] · [platforms][mx-readme] · [release][mx-release]

### Inferences
- Deliver a versioned plain `.css` artifact: vendor the same tagged file under MergeRight's `ui/` and link it before app overrides; import it from Moomux's existing bundle (vendored file or pinned package). No CDN, bundler migration, React/Vue runtime, or CSS-processing dependency is necessary. If vendoring, record release and checksum to keep the copies in sync.

### Gaps
- Source and lockfile inspection establishes the checked-in configuration, not the appearance of a released binary. An Android package minimum does not establish a sufficiently new Android System WebView for every CSS feature.

## What do Tauri, the native APIs and App Store rules actually allow?

### Takeaway
Use official Tauri `windowEffects` for an optional **window backdrop**. It cannot turn a DOM toolbar, tab or button into a native glass control. Distinguish the public Apple glass API, the webview transparency implementation, and the rules for a particular distribution channel.

### Cited Findings
- Tauri **2.12.0** added regular/clear Liquid Glass window effects. On macOS 26+ Tauri calls `apply_liquid_glass` with regular/clear style, optional tint and radius; `interactive` is effective on macOS 27+. On unsupported macOS versions a configured classic visual-effect material can act as fallback. Apple documents `NSGlassEffectView` (macOS 26+) and `UIGlassEffect` (iOS 26+) as distinct public native APIs. Earlier vibrancy is `NSVisualEffectMaterial`, not Liquid Glass. [Tauri release change][tauri-lg] · [macOS implementation][tauri-mac] · [crate compatibility table][vib] · [AppKit][appkit] · [UIKit][uikit]
- The config requires a transparent window; transparent HTML/body and intentionally unpainted webview regions let the native surface show through. The Tauri dispatcher applies effects only on macOS and Windows. Linux compositor blur is outside the portable crate's control; iOS/Android do not get native component glass by setting this field. On Windows Tauri picks the first Windows effect in the list, not a sequence of retry-on-error fallbacks. Mica is Windows 11 only; the crate documents resizing/dragging performance problems for Acrylic and Blur on specific builds. [Config][config] · [dispatcher][dispatcher] · [Windows implementation][tauri-win] · [crate README at released revision][vib]
- **Version-sensitive App Store caveat:** the crate's README still instructs Tauri users to turn on `macOSPrivateApi`; Tauri's own release change and locked config source explicitly say the flag is no longer required / is a no-op from **2.12.1**. Do not add it on this stack. This is **not** a guarantee that every Wry implementation detail is public: the locked WKWebView backend uses `drawsBackground` KVC and identifies private API usage; Wry explicitly asks for reports of submission issues. Apple's review guideline **2.5.1** requires public APIs. Neither “all glass apps are barred” nor “this build is guaranteed approval” is supported. [Crate README][vib] · [Tauri change][flag] · [locked config][config] · [Wry code][wry] · [Wry change][wry-change] · [Apple 2.5.1][review]

### Inferences
- Prefer Tauri configuration over writing a Rust plugin for a whole-window experiment. For an individual native accessory use the public platform control where the app already owns the native view, as in Moomux's iPhone terminal. Reproducing multiple HTML controls as native overlays would add synchronization of position, clipping, hit testing, focus and accessibility.
- Keep the default component pilot opaque at window level. If experimenting with transparency, isolate it in a macOS-specific test build; separately verify the sandboxed Mac TestFlight artifact, rather than taking a working notarized DMG as evidence for App Store review.

### Gaps
- No reviewed build with the proposed change was submitted. Review outcome cannot be inferred from the flag name, SDK availability, or prior app builds.

## What should the pilot prove before adopting either approach?

### Takeaway
Start with **one shared desktop row menu**: both apps already style one, and its boundary is small enough to roll back. Test the window-backdrop idea independently, so an attractive Mac screenshot cannot mask a regression elsewhere.

### Cited Findings
- Both desktop row menus already use translucent fills and backdrop blur; MergeRight's mobile materials demonstrate a local reduced-transparency fallback. Moomux's macOS build can additionally bundle a native Ghostty renderer; its iPhone accessory has native layering. These are concrete comparison surfaces. [MergeRight CSS][mr-css] · [Moomux row menu][mx-menu] · [native macOS build][mx-mac] · [native key bar][mx-keybar]
- Tauri uses OS webviews rather than one bundled renderer across platforms. The same CSS therefore has to be checked in WKWebView, WebView2, WebKitGTK and Android System WebView. [Tauri webview versions](https://v2.tauri.app/reference/webview-versions/)

### Inferences
- **CSS pilot:** share only fill, stroke, radius, shadow, focus and state rules, with opaque defaults and blur as progressive enhancement. Keep app-owned labels, commands and keyboard behavior. Accept when the same artifact builds in both pipelines offline from installed dependencies, menus are readable over light/dark and high-detail content, arrow/Escape/focus restoration and pointer/touch behavior still work, and reduced transparency, reduced motion and high contrast have usable fallbacks. Compare before/after screenshots and scroll/resize traces on actual target webviews; reject if only one app can consume it without a build-system change or either has a repeatable input/rendering regression.
- **Native pilot:** macOS only, one window with a limited exposed chrome region; leave diff/terminal bodies opaque. Compare active/inactive windows and check traffic lights, dragging, full screen, resize, terminal text, native Ghostty stacking and accessibility settings on macOS 27. Use Mica separately only if a Windows backdrop is desired; validate Windows 11 resize and startup flash. Keep Linux/mobile on the baseline. Ship the native enhancement only for tested distributions and only if it adds visible value beyond the shared CSS; no new crate for this trial.

### Gaps
- This was a research pass; no renderer benchmarks, visual tests or App Store submissions were run.

[mr-cargo]: https://github.com/afitzgerald/mergeright-tauri/blob/29d6c2d07846ce781ff81d7b9c363eaea2e2f808/src-tauri/Cargo.toml
[mr-lock]: https://github.com/afitzgerald/mergeright-tauri/blob/29d6c2d07846ce781ff81d7b9c363eaea2e2f808/src-tauri/Cargo.lock
[mr-conf]: https://github.com/afitzgerald/mergeright-tauri/blob/29d6c2d07846ce781ff81d7b9c363eaea2e2f808/src-tauri/tauri.conf.json
[mr-html]: https://github.com/afitzgerald/mergeright-tauri/blob/29d6c2d07846ce781ff81d7b9c363eaea2e2f808/ui/index.html
[mr-vendor]: https://github.com/afitzgerald/mergeright-tauri/tree/29d6c2d07846ce781ff81d7b9c363eaea2e2f808/ui/vendor
[mr-css]: https://github.com/afitzgerald/mergeright-tauri/blob/29d6c2d07846ce781ff81d7b9c363eaea2e2f808/ui/app.css
[mr-mac]: https://github.com/afitzgerald/mergeright-tauri/blob/29d6c2d07846ce781ff81d7b9c363eaea2e2f808/src-tauri/tauri.macos.conf.json
[mr-readme]: https://github.com/afitzgerald/mergeright-tauri/blob/29d6c2d07846ce781ff81d7b9c363eaea2e2f808/README.md
[mr-android]: https://github.com/afitzgerald/mergeright-tauri/blob/29d6c2d07846ce781ff81d7b9c363eaea2e2f808/src-tauri/gen/android/app/build.gradle.kts
[mr-release]: https://github.com/afitzgerald/mergeright-tauri/blob/29d6c2d07846ce781ff81d7b9c363eaea2e2f808/docs/releasing.md
[mx-cargo]: https://github.com/afitzgerald/moomux-tauri/blob/c0fb2e132d483b94e3e36047a27bf1c0c180efd8/src-tauri/Cargo.toml
[mx-lock]: https://github.com/afitzgerald/moomux-tauri/blob/c0fb2e132d483b94e3e36047a27bf1c0c180efd8/Cargo.lock
[mx-package]: https://github.com/afitzgerald/moomux-tauri/blob/c0fb2e132d483b94e3e36047a27bf1c0c180efd8/package.json
[mx-js]: https://github.com/afitzgerald/moomux-tauri/blob/c0fb2e132d483b94e3e36047a27bf1c0c180efd8/ui/app.js
[mx-conf]: https://github.com/afitzgerald/moomux-tauri/blob/c0fb2e132d483b94e3e36047a27bf1c0c180efd8/src-tauri/tauri.conf.json
[mx-mac]: https://github.com/afitzgerald/moomux-tauri/blob/c0fb2e132d483b94e3e36047a27bf1c0c180efd8/src-tauri/tauri.macos.conf.json
[mx-menu]: https://github.com/afitzgerald/moomux-tauri/blob/c0fb2e132d483b94e3e36047a27bf1c0c180efd8/ui/mac-row-menu.css
[mx-keybar]: https://github.com/afitzgerald/moomux-tauri/blob/c0fb2e132d483b94e3e36047a27bf1c0c180efd8/src-tauri/gen/apple/Sources/moomux-tauri/PhoneGhosttyKeyBar.swift
[mx-readme]: https://github.com/afitzgerald/moomux-tauri/blob/c0fb2e132d483b94e3e36047a27bf1c0c180efd8/README.md
[mx-release]: https://github.com/afitzgerald/moomux-tauri/blob/c0fb2e132d483b94e3e36047a27bf1c0c180efd8/docs/releasing.md
[mx-android]: https://github.com/afitzgerald/moomux-tauri/blob/c0fb2e132d483b94e3e36047a27bf1c0c180efd8/src-tauri/gen/android/app/build.gradle.kts
[config]: https://github.com/tauri-apps/tauri/blob/tauri-v2.12.3/crates/tauri-utils/src/config.rs
[tauri-cargo]: https://github.com/tauri-apps/tauri/blob/tauri-v2.12.3/crates/tauri/Cargo.toml
[tauri-lg]: https://github.com/tauri-apps/tauri/pull/14454
[tauri-mac]: https://github.com/tauri-apps/tauri/blob/tauri-v2.12.3/crates/tauri/src/vibrancy/macos.rs
[tauri-win]: https://github.com/tauri-apps/tauri/blob/tauri-v2.12.3/crates/tauri/src/vibrancy/windows.rs
[dispatcher]: https://github.com/tauri-apps/tauri/blob/tauri-v2.12.3/crates/tauri/src/vibrancy/mod.rs
[vib]: https://github.com/tauri-apps/window-vibrancy/blob/74216857a010454ae4dd19618787f06b656747b3/README.md
[flag]: https://github.com/tauri-apps/tauri/pull/16166
[wry]: https://github.com/tauri-apps/wry/blob/wry-v0.57.0/src/wkwebview/mod.rs
[wry-change]: https://github.com/tauri-apps/wry/pull/1780
[review]: https://developer.apple.com/app-store/review/guidelines/#software-requirements
[appkit]: https://developer.apple.com/documentation/appkit/nsglasseffectview
[uikit]: https://developer.apple.com/documentation/uikit/uiglasseffect
