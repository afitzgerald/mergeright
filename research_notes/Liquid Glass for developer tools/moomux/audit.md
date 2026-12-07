# Moomux: Apple rendering and a shared Liquid Glass direction

## What actually draws the applications?

### Takeaway
Moomux is a Tauri/WebKit workspace with selected native surfaces, not a SwiftUI shell. Its strongest example of actual Liquid Glass is already shipping in the source of the **opt-in iPhone Ghostty keyboard accessory**. A stylesheet change cannot reach that control, and a Swift change there cannot reach a default install. [Architecture][arch] · [renderer switch][switch] · [accessory][accessory] · [material][material]

### Cited Findings
- **Mac:** `tauri.conf.json` requests an overlay title bar, hidden title and traffic lights at (18,18). `installDesktopToolbar` obtains the two HTML headers, marks their drag regions on Mac, moves existing buttons into labelled workspace and terminal action groups, and distinguishes the native menu from its browser fallback. The 52px header, 36px pill, SVG masks and usage popover blur are CSS; these app controls are not an `NSToolbar`. [Window config][config] · [toolbar assembly][toolbar] · [toolbar paint][toolbarcss]
- **iPhone:** shared HTML/JS renders the session list, settings and phone drawers. `installPhoneDrawers` adds a grabber and routes backdrop/drag dismissal through a cancellable event; a busy form can refuse dismissal. These drawers are HTML dialogs, not `UISheetPresentationController`. The `.ios` class also enables phone styles on Android; `.mac-settings` is set on all desktops. Apple-only work needs narrower gates than those existing style names suggest. [Drawer implementation][drawer] · [phone class switch][phonegate] · [desktop switch][desktopgate]
- **Terminal:** xterm.js is default, normally WebGL, with a DOM fallback. Mac/iPhone can opt into a native Ghostty surface. Mac receives DOM rectangles, converts them to parent-view coordinates, and handles menu occlusions. On phone, `openPhoneGhostty.place` transmits position/visibility, hides the native pane during file picking, and Swift inserts the terminal above the web view. A CSS overlay cannot assume it paints above or samples that native sibling. [Architecture][arch] · [Mac renderer preference][switch] · [phone preference][pref] · [Mac placement][placement] · [JS placement][phoneplace] · [UIKit insertion][insertion]
- **Two phone key bars:** the web `.terminal-keybar` uses a dark gradient, 16px backdrop blur, edge and inset highlight. The Ghostty terminal overrides `inputAccessoryView` with `PhoneGhosttyKeyBar`; its pill and arrow keys use `UIVisualEffectView` with `terminalGlass`, a regular, interactive `UIGlassEffect` tinted black (alpha 0.7 on the bar, 0.55 on keys). SF Symbols, labelled buttons, 44-point minimum button widths and spoken modifier states are implemented separately in Swift. [Web accessory][webbar] · [responder][accessory] · [native pill][pill] · [labels and states][labels] · [material][material] · [arrow keys][keys]

### Inferences
- Share **roles, states and behavior**, then select the drawing implementation by host. A universal Swift component or a universal CSS component would each miss real paths. [Renderer architecture][arch] · [native accessory][accessory] · [web accessory][webbar]

### Gaps
- Static audit of the clean checkout at [`c0fb2e1`][rev]. No build, device measurements, screenshots or deployed binary comparisons were performed. The checked-in config declares macOS/iOS 27.0 minimum; this is not evidence about MergeRight's targets or every distributed Moomux binary. [Config][config]

## Which foundations are worth keeping?

### Takeaway
Start with the native keyboard accessory as a reference for *behavior* and with the desktop action groups as the reference for *hierarchy*. The existing appearance pipeline and preference-driven terminal colors give the two apps a clear boundary between app chrome and work content. [Native controls][labels] · [desktop action groups][toolbar] · [appearance][appearance] · [terminal theme][arch]

### Cited Findings
- `applyAppearance`, `paintAppearance` and `isDark` coordinate per-device System/Light/Dark, root `color-scheme`, the native `set_appearance` command and repaint events. Terminal palette, cursor, contrast and background opacity come from the connected computer's Ghostty config, independently of toolbar styling. [Appearance][appearance] · [terminal theme model][arch]
- There is already a useful difference between **navigation and content**: the phone computer menu floats with blur and 48px minimum rows, while chooser and management settings use grouped surfaces, Dynamic Type's `-apple-system-body` and inset cells. The reader has a separate `--reader-glass` gradient. Combining all three into a single translucent background would erase that distinction. [Computer menu][computer] · [grouped settings][sheets] · [reader styles][reader]
- Geometry and input are first-class: `moomux_update_terminal_side_insets` converts window safe areas and reports side occlusions to CSS; phone terminal CSS consumes those values in landscape. On Mac, terminal modal blocking and menu occlusion are explicit protocols. Native and DOM controls already have accessible labels and the drawers retain a keyboard/VoiceOver close action. [Insets bridge][insets] · [landscape styles][landscape] · [modal blocking][modal] · [Mac occlusion][placement] · [drawer][drawer] · [labels][labels]

### Inferences
- The transferable pattern for MergeRight is a small family of compact action groups with semantic labels, optional overflow and separate solid reading surfaces—not the terminal-specific black tint, key repeat or modifier-state machinery. [Native states][labels] · [toolbar assembly][toolbar] · [grouped settings][sheets]

### Gaps
- Existing materials are independently tuned. Source inspection shows different gradients, blur radii and opacities, but cannot establish whether any one fails contrast, or whether system accessibility preferences are effective end-to-end in WKWebView. [Desktop popover][toolbarcss] · [web key bar][webbar] · [computer menu][computer]

## What should change first?

### Takeaway
Prioritize the default web paths, protect code/terminal legibility, and leave native toolbar adoption as a bounded experiment. The following are proposals, ordered by reach and implementation risk.

### Cited Findings
- **P0 — Agree on three surface roles with MergeRight:** `work surface` (preserve theme and legibility), `control group` (compact navigation/actions) and `popover` (elevated transient choices). Specify enabled, selected, disabled, focus and opaque/high-contrast variants for each. Implement first on the Mac workspace/terminal action groups and the iPhone computer menu; reuse existing buttons and handlers. Give the web material a solid base and make border/blur an enhancement. Scope Apple-only deltas with `.mac-desktop` and an explicit iOS-client marker; `.ios` alone changes Android. The starting selectors and existing material variations are directly identifiable. [Toolbar groups][toolbar] · [Mac styles][toolbarcss] · [computer menu][computer] · [platform gates][phonegate]
- **P0 — Define accessibility and readability acceptance before enabling translucency broadly.** Add a web material override for Reduce Transparency and Increase Contrast; verify that WebKit observes those preferences on supported devices, bridging native changes only where needed. Exercise System/Light/Dark, keyboard focus, large text and VoiceOver over a bright diff, dark ANSI content and a light terminal. Leave the text grid, diff lines, reader text and grouped form cells on their content backgrounds. Use existing appearance and Dynamic Type tests as regression anchors. [Appearance source][appearance] · [appearance test][appearancetest] · [Dynamic Type test][typetest] · [theme contract][arch]
- **P1 — Match the two iPhone key bars by contract.** Keep the real UIKit material in Ghostty. Align the web key bar's grouping, tap area, modifier state, arrow-pad expansion, contrast and keyboard visibility with it rather than trying to reproduce refraction with additional filters. Verify both renderers in portrait and landscape, keyboard shown/hidden, and after presenting a file picker. Pass criterion: no lost final terminal row, misplaced hit target, focus loss or native pane intercepting the picker. [Web key bar][webbar] · [native key bar][labels] · [geometry][landscape] · [picker coordination][phoneplace] · [geometry tests][geometrytest]
- **P2 — Prototype native Mac chrome only if the shared web controls fall short.** Move one action group into a standard AppKit toolbar in an experiment, dispatching the existing action rather than introducing a second session-state owner. Compare resize, drag regions, traffic lights, system menus, keyboard navigation and Ghostty occlusion against the same xterm view. Do not adopt until both renderers preserve interaction and available rows; avoid blurring the entire workspace as a substitute. [Current window contract][config] · [action ownership][toolbar] · [native placement][placement] · [toolbar tests][toolbartest]

### Inferences
- Lowest-risk cross-product deliverable: a one-page role/state specification plus side-by-side captures of the same task in each app. Keep product-specific controls and native implementation details local; identical blur numbers are a poor success metric when compositing and terminal renderers differ. [Render paths][arch] · [native placement][placement] · [iPhone native effect][material]

### Gaps
- Real-device acceptance remains essential for material appearance, animation cost and VoiceOver traversal. Headless Chrome tests against a mocked bridge protect behavior but cannot validate UIKit/AppKit compositing. [Test architecture][arch]

[rev]: https://github.com/afitzgerald/moomux-tauri/tree/c0fb2e132d483b94e3e36047a27bf1c0c180efd8
[arch]: https://github.com/afitzgerald/moomux-tauri/blob/c0fb2e1/docs/architecture.md#terminal-renderers
[config]: https://github.com/afitzgerald/moomux-tauri/blob/c0fb2e1/src-tauri/tauri.conf.json#L11-L41
[toolbar]: https://github.com/afitzgerald/moomux-tauri/blob/c0fb2e1/ui/mac-toolbar.js#L3-L68
[toolbarcss]: https://github.com/afitzgerald/moomux-tauri/blob/c0fb2e1/ui/mac-toolbar.css#L8-L107
[desktopgate]: https://github.com/afitzgerald/moomux-tauri/blob/c0fb2e1/ui/app.js#L67-L85
[phonegate]: https://github.com/afitzgerald/moomux-tauri/blob/c0fb2e1/ui/app.js#L491-L507
[pref]: https://github.com/afitzgerald/moomux-tauri/blob/c0fb2e1/ui/phone-settings.js#L6-L8
[switch]: https://github.com/afitzgerald/moomux-tauri/blob/c0fb2e1/ui/app.js#L1560-L1568
[drawer]: https://github.com/afitzgerald/moomux-tauri/blob/c0fb2e1/ui/phone-drawer.js#L3-L73
[placement]: https://github.com/afitzgerald/moomux-tauri/blob/c0fb2e1/native/ghostty/Sources/MoomuxGhostty/Pane.swift#L282-L328
[phoneplace]: https://github.com/afitzgerald/moomux-tauri/blob/c0fb2e1/ui/phone-ghostty.js#L13-L35
[insertion]: https://github.com/afitzgerald/moomux-tauri/blob/c0fb2e1/src-tauri/gen/apple/Sources/moomux-tauri/PhoneGhostty.swift#L371-L386
[accessory]: https://github.com/afitzgerald/moomux-tauri/blob/c0fb2e1/src-tauri/gen/apple/Sources/moomux-tauri/PhoneGhostty.swift#L127-L146
[webbar]: https://github.com/afitzgerald/moomux-tauri/blob/c0fb2e1/ui/iphone-terminal-type.css#L53-L119
[pill]: https://github.com/afitzgerald/moomux-tauri/blob/c0fb2e1/src-tauri/gen/apple/Sources/moomux-tauri/PhoneGhosttyKeyBar.swift#L93-L109
[labels]: https://github.com/afitzgerald/moomux-tauri/blob/c0fb2e1/src-tauri/gen/apple/Sources/moomux-tauri/PhoneGhosttyKeyBar.swift#L165-L245
[material]: https://github.com/afitzgerald/moomux-tauri/blob/c0fb2e1/src-tauri/gen/apple/Sources/moomux-tauri/PhoneGhosttyKeyBar.swift#L301-L306
[keys]: https://github.com/afitzgerald/moomux-tauri/blob/c0fb2e1/src-tauri/gen/apple/Sources/moomux-tauri/PhoneGhosttyKeyBar.swift#L461-L494
[appearance]: https://github.com/afitzgerald/moomux-tauri/blob/c0fb2e1/ui/appearance.js
[computer]: https://github.com/afitzgerald/moomux-tauri/blob/c0fb2e1/ui/iphone-computers-parity.css#L19-L46
[sheets]: https://github.com/afitzgerald/moomux-tauri/blob/c0fb2e1/ui/iphone-sheets.css#L13-L50
[reader]: https://github.com/afitzgerald/moomux-tauri/blob/c0fb2e1/ui/iphone-reader-parity.css#L1-L44
[insets]: https://github.com/afitzgerald/moomux-tauri/blob/c0fb2e1/src-tauri/src/phone_navigation.m#L11-L64
[landscape]: https://github.com/afitzgerald/moomux-tauri/blob/c0fb2e1/ui/iphone-terminal-type.css#L145-L212
[modal]: https://github.com/afitzgerald/moomux-tauri/blob/c0fb2e1/ui/app.js#L1271-L1287
[appearancetest]: https://github.com/afitzgerald/moomux-tauri/blob/c0fb2e1/tests/ui-appearance.test.mjs
[typetest]: https://github.com/afitzgerald/moomux-tauri/blob/c0fb2e1/tests/ui-iphone-dynamic-type.test.mjs
[geometrytest]: https://github.com/afitzgerald/moomux-tauri/blob/c0fb2e1/tests/ui-iphone-keyboard-geometry.test.mjs
[toolbartest]: https://github.com/afitzgerald/moomux-tauri/blob/c0fb2e1/tests/ui-mac-toolbar.test.mjs
