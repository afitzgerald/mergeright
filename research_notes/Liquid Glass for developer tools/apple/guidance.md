# Apple Liquid Glass for developer tools: macOS and iOS

## What belongs on glass, and what should the designer look at?

### Takeaway

Use one floating layer to answer “where can I go, and what can I do?” Keep the layer that answers “what am I reading or changing?” stable. Apple explicitly distinguishes Liquid Glass for navigation and controls from standard materials for differentiation within content. [Apple HIG: Materials](https://developer.apple.com/design/human-interface-guidelines/materials)

### Cited Findings

| Concept | What to look for in Apple's visual example |
|---|---|
| Content versus controls | Watch Apple turn a glass table back into a normal table, then remove glass-on-glass. A selection or button *inside* a glass surface can use fill, transparency, or vibrancy rather than another refracting layer. [Meet Liquid Glass, 13:13](https://developer.apple.com/videos/play/wwdc2025/219/?time=793) |
| Regular versus clear | Compare the same treatment over [dark](https://developer.apple.com/tutorials/images/com.apple.HIG/materials-ios-liquid-glass-over-dark@2x.png) and [light](https://developer.apple.com/tutorials/images/com.apple.HIG/materials-ios-liquid-glass-over-light@2x.png) backdrops with [clear glass](https://developer.apple.com/tutorials/images/com.apple.HIG/materials-ios-liquid-glass-clear@2x.png). Regular adjusts luminosity and blur for legibility; clear lets rich imagery through. For bright media under clear glass the HIG suggests a 35% dark dimming layer; a dark backdrop or AVKit controls with built-in dimming may need none. This is not an opacity recipe for regular glass. [HIG: Materials](https://developer.apple.com/design/human-interface-guidelines/materials) |
| Depth that changes with context | The edge lenses surrounding content; shadows strengthen over text and ease off over a flat backdrop. A larger surface such as an expanded menu changes its optical treatment as well as its size. [Menu expansion, 7:02](https://developer.apple.com/videos/play/wwdc2025/219/?time=422) · [Shadow comparison, 11:43](https://developer.apple.com/videos/play/wwdc2025/219/?time=703) |
| Scroll-edge legibility | Watch the content approaching the stationary controls. The edge treatment belongs to the scrolling surface and keeps the bar readable as content passes beneath; it is distinct from the material of the individual controls. [Meet Liquid Glass, 8:52](https://developer.apple.com/videos/play/wwdc2025/219/?time=532) · [Mac implementation, 9:27](https://developer.apple.com/videos/play/wwdc2025/310/?time=567) |
| Group by function | The Mac toolbar groups similar actions on one piece of glass and separates unlike controls. The Photos example removes the backing from informational text that otherwise looks clickable. [AppKit window and toolbar, 1:23](https://developer.apple.com/videos/play/wwdc2025/310/?time=83) |
| Geometry and continuity | Related rounded edges follow concentric curves rather than using the same radius at every inset. A menu expands from its invoking button, preserving the spatial relationship between action and result. [Design language, 2:06](https://developer.apple.com/videos/play/wwdc2025/356/?time=126) · [Menu in motion, 5:05](https://developer.apple.com/videos/play/wwdc2025/219/?time=305) |
| Selective tint | Apple's negative example tints everything; its positive example tints the primary “View Bag” action. At rest, critical content should not already intersect the glass. [Comparison, 17:21](https://developer.apple.com/videos/play/wwdc2025/219/?time=1041) |
| Platform-specific navigation | Landmarks demonstrates a floating split-view sidebar on larger screens and a compact, optionally minimizing tab bar on iPhone. Watch the behavior rather than copying the Mac sidebar onto a phone. [SwiftUI app structure, 3:07](https://developer.apple.com/videos/play/wwdc2025/323/?time=187) · [Apple's cross-platform gallery, including Music's dynamic tab bar](https://www.apple.com/newsroom/2025/06/apple-introduces-a-delightful-and-elegant-new-software-design/) |

### Inferences

- **First prototype:** Group previous/next change in one toolbar control; separate search from navigation. Leave branch name and conflict count unbacked unless they actually open a menu. This borrows the Photos toolbar distinction between status and action. [AppKit example](https://developer.apple.com/videos/play/wwdc2025/310/?time=83)
- **Sidebar:** Treat a file navigator as one navigation surface; show the selected path with a simple fill inside it. Keep the patch, line numbers, conflict choices embedded in code, and terminal output on stable content backgrounds. Small interactive elements in a document do not each need their own material. [Table and stacking counterexamples](https://developer.apple.com/videos/play/wwdc2025/219/?time=793)
- **Motion:** Open a branch chooser from its trigger; preserve that origin when it closes. On a narrow screen keep conflict-resolution commands reachable even if optional navigation minimizes. Use regular glass for text-heavy commands; reserve clear for a genuinely media-led preview. [Continuity example](https://developer.apple.com/videos/play/wwdc2025/219/?time=305) · [Variants](https://developer.apple.com/design/human-interface-guidelines/materials)

### Gaps

- Apple illustrates these rules with general-purpose apps. The examples above are proposed translations, not an Apple specification for merge editors or evidence that glass improves code-review speed.

## How should the interface behave with accessibility settings?

### Takeaway

Design the solid, high-contrast, motion-reduced states alongside the default one. Standard system components adapt automatically; custom colors, surfaces and animations still need testing. [Apple adoption guide](https://developer.apple.com/documentation/technologyoverviews/adopting-liquid-glass)

### Cited Findings

- **Reduce Transparency:** Apple demonstrates frostier glass that obscures more background detail. **Increase Contrast:** predominantly black or white surfaces acquire a contrasting border. **Reduce Motion:** effects lose intensity and the elastic behavior is disabled. See the side-by-side examples at [Meet Liquid Glass, 18:15](https://developer.apple.com/videos/play/wwdc2025/219/?time=1095).
- The device owner's preferred glass appearance and accessibility settings can both affect results. The developer's regular/clear material choice is not the same as the user's display preference. [HIG: Materials](https://developer.apple.com/design/human-interface-guidelines/materials)
- Apple recommends sufficient contrast, information conveyed by more than color, and support for alternative ways of interacting. [HIG: Accessibility](https://developer.apple.com/design/human-interface-guidelines/accessibility)

### Inferences

- Test a floating toolbar over a blank editor, dense syntax, a selected line, and red/green diff blocks. Repeat during scroll in light and dark appearances and with the three settings above. A passing default screenshot cannot establish legibility over different content. [Adaptive shadows](https://developer.apple.com/videos/play/wwdc2025/219/?time=703) · [Apple's testing guidance](https://developer.apple.com/documentation/technologyoverviews/adopting-liquid-glass)
- Keep `+`/`−` or explicit change labels, a keyboard-visible focus indicator, and a selected-row shape in every state. With reduced motion, show the same destination and restore focus to the invoker without relying on a spring to explain the transition. [HIG: Accessibility](https://developer.apple.com/design/human-interface-guidelines/accessibility)

### Gaps

- The sources do not establish that arbitrary custom foreground/background pairs meet contrast requirements. Actual syntax themes, selected states, focus rings and platform preference combinations need testing in the product.

## What can be native, and what can a WebView reasonably reproduce?

### Takeaway

Native controls are the reference implementation. A WebView can reproduce hierarchy, grouping, and selected optical cues. Do not assume that updating the native host gives authored HTML toolbars the framework's adaptive materials. [Apple framework adoption guidance](https://developer.apple.com/documentation/technologyoverviews/adopting-liquid-glass) · [WebKit 26 API changes](https://webkit.org/blog/17333/webkit-features-in-safari-26-0/)

### Cited Findings

- **Adoption boundary:** On iOS 26 and macOS Tahoe, Apple says rebuilding with Xcode 26 updates standard controls, whereas apps built with Xcode 16 retain their previous design. Remove custom bar backgrounds that interfere with system effects before adding new effects. [Platforms State of the Union, 18:40](https://developer.apple.com/videos/play/wwdc2025/102/?time=1120) · [Adoption guide](https://developer.apple.com/documentation/technologyoverviews/adopting-liquid-glass)
- **SwiftUI:** Prefer system toolbars and buttons. For a custom view, `glassEffect` defaults to regular glass in a capsule; choose another shape for larger components, tint for emphasis, and opt into interactivity for controls. Use `GlassEffectContainer` for neighboring custom glass shapes that should sample together and morph. [API and visual samples](https://developer.apple.com/documentation/swiftui/applying-liquid-glass-to-custom-views) · [Landmarks morph, 19:51](https://developer.apple.com/videos/play/wwdc2025/323/?time=1191)
- **AppKit and UIKit:** `NSGlassEffectView` is the Mac custom-view route; UIKit applies `UIGlassEffect` through `UIVisualEffectView`. Compare the native examples before choosing a custom view over a standard toolbar. [Mac glass, 17:30](https://developer.apple.com/videos/play/wwdc2025/310/?time=1050) · [iOS custom elements, 19:15](https://developer.apple.com/videos/play/wwdc2025/284/?time=1155)
- **WebKit:** Safari 26 release notes describe applying `backdrop-filter` to content behind a *transparent* web view and `WKWebView.obscuredContentInsets` for regions covered by host UI. A backdrop filter is an optical primitive, not the documented Apple native glass API. [WebKit API section](https://webkit.org/blog/17333/webkit-features-in-safari-26-0/) · [Native adoption guide](https://developer.apple.com/documentation/technologyoverviews/adopting-liquid-glass)
- **Web preferences:** The CSS `prefers-reduced-transparency` query lets a site respond when the browser exposes that preference; compatibility varies. [MDN: prefers-reduced-transparency](https://developer.mozilla.org/en-US/docs/Web/CSS/Reference/At-rules/@media/prefers-reduced-transparency)

### Inferences

- **Web-first path:** Start with a readable solid toolbar, optional translucent fill and supported backdrop blur. Keep a solid alternative; honor reduced transparency, contrast and motion preferences where exposed, and offer an app preference where the target WebView cannot convey them reliably. Validate keyboard interaction and scroll smoothness on actual target engines. Do not label blur alone as native Liquid Glass. [WebKit rendering capability](https://webkit.org/blog/17333/webkit-features-in-safari-26-0/) · [Apple material behavior](https://developer.apple.com/videos/play/wwdc2025/219/?time=360)
- **Hybrid path:** If native parity matters, prototype a native toolbar above the web editor first. Assign one owner for its layout and hit testing; inset the editor so the first line and last reachable controls remain accessible. Gate new system APIs by OS availability and retain conventional toolbars on older platforms. [AppKit toolbar](https://developer.apple.com/videos/play/wwdc2025/310/?time=83) · [WebKit host inset support](https://webkit.org/blog/17333/webkit-features-in-safari-26-0/)

### Gaps

- No reviewed Apple source documents a general CSS property that requests the SwiftUI/AppKit glass renderer for arbitrary HTML. WebKit's release notes alone do not establish whether a particular Tauri configuration enables transparent cross-view sampling, how competing WebView engines behave, or a safe blur radius/frame budget. Those are runtime-specific prototype questions.
