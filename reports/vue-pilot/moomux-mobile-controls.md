# Moomux row menu and Refresh cutover

- **Mac:** Session rows use the shared menu for context click and Shift+F10. The inspector still owns its field menu. Workspace shortcuts are blocked while the shared menu is open; native Ghostty still receives the visible menu and submenu bounds and corner radii.
- **iPhone and Android:** Tap the trailing ellipsis to open session commands. Details, Pin/Unpin, Archive/Unarchive, Changes and Review use the same commands as the row’s existing swipes. The menu validates the row and command again before dispatch. Tap outside to dismiss without attaching a session. Android Back is routed to the menu while it is open. Select mode retains its own controls.
- **Refresh:** The desktop workspace toolbar and phone **List options → Refresh Sessions** use the shared button. The phone button gives people an alternative to pull-to-refresh without taking space in the list header. The button and the pull gesture share one refresh command and cannot start concurrent refreshes. Both the phone menu and Refresh live on the Sessions screen, outside the native Ghostty terminal and its keyboard accessory.

## Reproduce

Starting at Moomux `c0fb2e1`, apply `moomux.patch`, `ghostty-rounded-occlusion.patch`, `moomux-toolbar-refresh.patch`, `moomux-confirmations.patch`, then `moomux-mobile-controls.patch`. Use the current pilot-generated `menu.js` and `LICENSE.md` in Moomux’s `ui/vendor/row-menu/`. The last patch removes the superseded desktop row menu and both row-menu and Refresh opt-outs. The sequence was applied against a fresh checkout.

The focused browser checks cover Mac native-bridge geometry, focus and stale Watch targets; and iPhone/Android touch layouts, tap-through prevention, watch updates, shared button activation, and pull-to-refresh. They ran with the app’s CSP enabled where the tests exercise the shared controls.

The installed iOS 27.2 Simulator build opened the session menu, pinned the intended session without attaching, and sent configuration requests for both the Refresh button and pull-to-refresh. Afterward, the native Ghostty terminal and keyboard opened and echoed `glass`. Captures and the disposable core log are in `.build/mobile-pilot/mx/`: `ios-list-before.png`, `ios-native-menu.png`, `ios-native-refresh.png`, `ios-native-ghostty.png`, and `ios-live-core.log`.

The Android debug APK built and installed. The Android browser fixture exercised the menu and Refresh, including sending the event from the native Back bridge. The emulator’s package, activity and input services repeatedly became unresponsive during the installed-app checks; the browser results do not establish native system Back behavior.

```sh
npm run build
node --test tests/ui-{phone-pilot-controls,iphone-row-gestures,iphone-list-toolbar,mac-row-menu-pilot,mac-context-links,mac-remaining-commands,toolbar-refresh-pilot}.test.mjs
```
