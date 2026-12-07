# MergeRight: where Liquid Glass belongs

## What renders the Mac and iPhone interfaces?

### Takeaway
The main app on both platforms is a Tauri-hosted HTML application. The Mac window controls and iPhone widget are native; the main toolbar, inbox tabs and review interface are web content. A system SDK update alone will not turn those HTML controls into system glass. [Build configuration][config] · [Main document][html] · [Mac window][overlay] · [Widget][widget]

### Cited Findings
- At checkout `29d6c2d07846ce781ff81d7b9c363eaea2e2f808`, `frontendDist` is `../ui`; the manifest declares macOS and iOS 27.0 minimums. `ui/index.html` loads `app.js`, `app.css`, `review.css` and the feature stylesheets; the toolbar, sidebar, ranked rows, detail host and `#bottom-tabs` are in that document. [Manifest][config] · [Document][html]
- `ui/app.js` distinguishes a non-touch Macintosh from other devices, assigns `mac`/`desktop`/`mobile`, connects UI actions to the `mergeright` command, and mounts `createDetail` and `createSettings`. `.mobile` is shared with Android, and `.desktop` with Windows/Linux. `renderPhoneTabs()` owns the app tab markup and route selection; do not interpret SF-style icon names in the tab definitions as a native tab bar. [Bootstrap][app] · [Tab rendering][tabs]
- On Mac the main window uses an overlay title bar, hidden title and positioned traffic lights. The application toolbar is DOM/CSS; `installMacTitlebar()` handles mouse behavior. Settings, tray contents and the label panel have separate webview-window entry points, so changes confined to `index.html` cannot ensure parity. [Overlay][overlay] · [Toolbar][toolbar] · [Titlebar behavior][drag] · [Settings window][settingswin] · [Tray and icon][tray] · [Label panel][label]
- On iOS `main.m` starts the Apple adapter and Tauri application and forwards scene links. Swift handles background refresh and notifications; the separate `InboxWidgetView` actually is SwiftUI/WidgetKit, supporting medium, accessory circular and accessory rectangular layouts with a widget container background. [Host][host] · [Adapter][adapter] · [Widget][widget]

### Inferences
- For a low-risk first delivery, style the web chrome where it is rendered. For genuine system controls prototype one native boundary independently; do not promise system refraction or system interaction from a CSS blur. Keep widget work independent of the web app. [Document][html] · [Phone CSS][phone] · [Widget][widget]

### Gaps
- This is source-path verification, not an installed-device visual or performance measurement. The declared OS minimum establishes project configuration, not what every user has installed. [Manifest][config]

## What already works as a design foundation?

### Takeaway
MergeRight already separates its review workspace from navigation, has semantic colors and platform typography, and has built useful glass-like phone components. Preserve the product’s dense reading surface and interaction behavior; the opportunity is consistency across the controls around it. [Tokens][tokens] · [Mac workspace][mac] · [Diff surface][diff] · [Phone menus][menus]

### Cited Findings
- `ui/app.css :root` defines semantic surface/text/accent/status colors, light/dark values, system fonts on Apple, a 44 px phone navigation control size, material fill/stroke/shadow and tab safe-area geometry. Keyboard focus rings and active-window state already matter to the UI. [Tokens][tokens] · [Focus and window setup][app]
- `.mobile .phone-material-surface` and `.phone-menu-surface` share a blur/fill/stroke recipe and an opaque Reduce Transparency fallback. The floating bottom tabs separately implement their own tint, border, active capsule and badge. Toasts, row menus and desktop popovers use further recipes; collapsed inline/outdated sheets have another local fallback. This is an identifiable accessibility/maintenance gap, rather than a need to add blur everywhere. [Menu recipe and fallback][menus] · [Tab and toast styling][phone] · [Desktop transient surfaces][pop] · [Sheet fallback][sheet]
- Mac toolbar styles already distinguish groups and navigation, and the workspace tracks sidebar/list width, compact and focus modes. The diff has dedicated patch, hunk, selection and line-number styling. `createReadingZoom()` separately handles system text sizing and user reading preferences; that is a reading feature, not a reason to scale the entire chrome. [Toolbar geometry][toolbar] · [Mac-specific styling][mac] · [Diff surface][diff] · [Reading zoom][zoom]
- `ui/icons.js::icon()` emits SVG. On Mac `loadSymbols()` and `desktop_symbols.rs::render_symbol` replace supported shapes with masks rendered from system symbols at the requested size/weight. The iPhone deliberately keeps SVG: the code documents perceived-size and glyph mismatches. A shared icon vocabulary does not require switching iOS to the Mac rendering path. [Icon policy and fallback][icons] · [Native renderer][symbols]

### Inferences
- Candidate shared rules with Moomux: chrome vs. content, keyboard focus vs. selection, icon meaning and optical weight, and the conditions requiring an opaque surface. Use each platform’s own control sizes and the app’s own domain colors for status. [Tokens][tokens] · [Icons][icons] · [Diff surface][diff]

### Gaps
- Source alone cannot establish whether every icon and status color is legible at large text sizes or over a moving diff, or which existing surfaces users perceive as overly busy. [Phone tabs][phone] · [Reading zoom][zoom]

## Which changes should ship first?

### Takeaway
Start with material behavior and accessibility in the existing webviews. Then pilot one high-frequency navigation surface per platform. Gate native chrome on a measured improvement and correct input, routing and accessibility behavior; leave the diff, PR body and conversation as stable reading surfaces. [HTML hierarchy][html] · [Review styles][diff] · [Mac titlebar handling][drag]

### Cited Findings
- The two most useful pilot seams are `.app-toolbar` on Mac and `#bottom-tabs`/`renderPhoneTabs()` on phone. They are distinct from `#rows` and `#detail`; tabs already have explicit selected-state semantics and geometry. [Main document][html] · [Tab rendering][tabs] · [Phone tabs][phone]
- Review confirmations and the phone review sheet have separate translucent treatments; settings also has a blurred header. Changing only root phone-menu tokens would not cover these. [Review confirmations and sheet][confirm] · [Settings header][settingscss] · [Phone menu rules][menus]

### Inferences
1. **P0 — Define a small shared material contract and close fallback gaps.** Agree with Moomux on navigation chrome, transient controls and opaque reading surfaces. In MergeRight map existing tokens to those roles; migrate bottom tabs and desktop menus/toasts first, then check settings and the review composer/confirmations. Assign an opaque fill and disable both backdrop-filter properties in reduced-transparency mode; give increased contrast a visible boundary and selected/focus indicator. Acceptance: over both a busy red/green patch and a blank pane, focus, current tab and destructive action remain identifiable in light/dark and reduced-transparency settings. [Existing menu fallback][menus] · [Independent recipes][phone] · [Desktop popovers][pop] · [Review sheets][confirm]
2. **P1 — Mac: unify the window toolbar, not the diff.** Apply the shared material to the existing navigation/action groups; keep the search field readable and preserve native traffic lights, titlebar drag/double-click, keyboard focus and inactive-window distinctions. Verify compact, expanded and focus modes and narrowest supported window before extending to auxiliary windows. Do not assume that a blur over an opaque, non-overlapping toolbar will sample a scrolling diff behind it; check actual composition. [Overlay][overlay] · [Toolbar layout][toolbar] · [Mac styling][mac] · [Mouse handling][drag] · [Window dimensions][config]
3. **P1 — iPhone: unify the tab bar and its menus first.** Keep the four current destinations, badges, selected labels and safe-area footprint. Put the chrome over scrolling content only where the final row remains reachable. In a PR, preserve focus on code; use the material for a transient picker/control rather than tinting additions, removals or comment text. Verify large text, landscape, keyboard-up review composition, and routing from a widget deep link. Apple-only treatments need an explicit iOS gate if they must not affect Android. [Tab definitions][app] · [Phone CSS][phone] · [Review sheet][confirm] · [Host links][host] · [Widget][widget]
4. **P2 — Consider native controls only after a side-by-side pilot.** Try one native toolbar group or tab bar with the same actions; make either the web control or the native control the sole visible and accessible owner. Compare input latency during diff scrolling, text contrast, VoiceOver traversal, window drag or safe-area alignment, and synchronization after route changes. Adopt only if it improves on the CSS pilot without duplicating action or route state. Share the resulting roles and acceptance scenes with Moomux, not a whole review-specific stylesheet. [Action and state owners][app] · [Tab rerendering][tabs] · [Mac host interaction][drag] · [Separate native widget][widget]

### Gaps
- Moomux implementation and native-control feasibility are outside this checkout audit. The cross-app contract is a proposal, not a finding that the two products already use identical renderers, tokens or geometry. Runtime QA and dual-app comparisons remain necessary.

[config]: https://github.com/afitzgerald/mergeright-tauri/blob/29d6c2d07846ce781ff81d7b9c363eaea2e2f808/src-tauri/tauri.conf.json#L6-L41
[html]: https://github.com/afitzgerald/mergeright-tauri/blob/29d6c2d07846ce781ff81d7b9c363eaea2e2f808/ui/index.html#L9-L95
[app]: https://github.com/afitzgerald/mergeright-tauri/blob/29d6c2d07846ce781ff81d7b9c363eaea2e2f808/ui/app.js#L14-L105
[tabs]: https://github.com/afitzgerald/mergeright-tauri/blob/29d6c2d07846ce781ff81d7b9c363eaea2e2f808/ui/app.js#L286-L335
[overlay]: https://github.com/afitzgerald/mergeright-tauri/blob/29d6c2d07846ce781ff81d7b9c363eaea2e2f808/src-tauri/tauri.macos.conf.json#L5-L16
[drag]: https://github.com/afitzgerald/mergeright-tauri/blob/29d6c2d07846ce781ff81d7b9c363eaea2e2f808/ui/mac-titlebar.js#L1-L25
[settingswin]: https://github.com/afitzgerald/mergeright-tauri/blob/29d6c2d07846ce781ff81d7b9c363eaea2e2f808/src-tauri/src/lib.rs#L249-L270
[tray]: https://github.com/afitzgerald/mergeright-tauri/blob/29d6c2d07846ce781ff81d7b9c363eaea2e2f808/src-tauri/src/desktop.rs#L321-L351
[label]: https://github.com/afitzgerald/mergeright-tauri/blob/29d6c2d07846ce781ff81d7b9c363eaea2e2f808/src-tauri/src/desktop_labels.rs#L74-L91
[host]: https://github.com/afitzgerald/mergeright-tauri/blob/29d6c2d07846ce781ff81d7b9c363eaea2e2f808/src-tauri/gen/apple/Sources/main.m
[adapter]: https://github.com/afitzgerald/mergeright-tauri/blob/29d6c2d07846ce781ff81d7b9c363eaea2e2f808/src-tauri/gen/apple/Sources/Platform.swift#L32-L109
[widget]: https://github.com/afitzgerald/mergeright-tauri/blob/29d6c2d07846ce781ff81d7b9c363eaea2e2f808/src-tauri/gen/apple/Widget/MergeRightWidget.swift#L47-L158
[tokens]: https://github.com/afitzgerald/mergeright-tauri/blob/29d6c2d07846ce781ff81d7b9c363eaea2e2f808/ui/app.css#L9-L98
[toolbar]: https://github.com/afitzgerald/mergeright-tauri/blob/29d6c2d07846ce781ff81d7b9c363eaea2e2f808/ui/app.css#L100-L165
[mac]: https://github.com/afitzgerald/mergeright-tauri/blob/29d6c2d07846ce781ff81d7b9c363eaea2e2f808/ui/app.css#L490-L540
[menus]: https://github.com/afitzgerald/mergeright-tauri/blob/29d6c2d07846ce781ff81d7b9c363eaea2e2f808/ui/app.css#L695-L716
[phone]: https://github.com/afitzgerald/mergeright-tauri/blob/29d6c2d07846ce781ff81d7b9c363eaea2e2f808/ui/app.css#L841-L871
[pop]: https://github.com/afitzgerald/mergeright-tauri/blob/29d6c2d07846ce781ff81d7b9c363eaea2e2f808/ui/app.css#L944-L961
[sheet]: https://github.com/afitzgerald/mergeright-tauri/blob/29d6c2d07846ce781ff81d7b9c363eaea2e2f808/ui/review.css#L1549-L1563
[diff]: https://github.com/afitzgerald/mergeright-tauri/blob/29d6c2d07846ce781ff81d7b9c363eaea2e2f808/ui/review.css#L1290-L1328
[zoom]: https://github.com/afitzgerald/mergeright-tauri/blob/29d6c2d07846ce781ff81d7b9c363eaea2e2f808/ui/reading-zoom.js#L3-L89
[icons]: https://github.com/afitzgerald/mergeright-tauri/blob/29d6c2d07846ce781ff81d7b9c363eaea2e2f808/ui/icons.js#L110-L209
[symbols]: https://github.com/afitzgerald/mergeright-tauri/blob/29d6c2d07846ce781ff81d7b9c363eaea2e2f808/src-tauri/src/desktop_symbols.rs#L12-L73
[confirm]: https://github.com/afitzgerald/mergeright-tauri/blob/29d6c2d07846ce781ff81d7b9c363eaea2e2f808/ui/review.css#L763-L838
[settingscss]: https://github.com/afitzgerald/mergeright-tauri/blob/29d6c2d07846ce781ff81d7b9c363eaea2e2f808/ui/settings.css#L480-L496
