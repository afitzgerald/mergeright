# Vue pilot build and asset sizes

From the MergeRight root, with Node.js 22.12+ and npm:

```sh
npm --prefix pilots/row-menu ci
npm --prefix pilots/row-menu run build
MOOMUX_DIR=/path/to/moomux npm --prefix pilots/row-menu run build:moomux
npm --prefix /path/to/moomux ci
npm --prefix /path/to/moomux run build
```

Use the [Moomux replay](replay.md) to prepare a new checkout first. `MOOMUX_DIR` may also be relative to the directory that invokes npm. The build replaces each host's own `ui/vendor/row-menu/` directory; keep its entry files, chunks and `LICENSE.md` together. `npm --prefix pilots/row-menu test` builds the standalone controls in `.contract-build/` and runs the Chromium and WebKit contracts.

## Packaging

- **MergeRight:** Tauri embeds `ui/` as before. The vendor directory contains `menu.js`, `saved-filters.js`, `pr-label-picker.js` and `ticket-view.js`. Their shared Vue/Nuxt UI code is resolved through local relative imports. The screens reuse host modules already in `ui/`, including `markup.js` and `ticket-data.js` for Ticket View.
- **Moomux:** `ui/snippets.js` imports `vendor/row-menu/snippet-editor.js`; `ui/app.js` imports `recent-messages.js` and `computers.js` from the same directory. The normal esbuild command folds these entries, `menu.js` and the local chunks into the existing classic `dist/app.js`. The Tauri asset directory is `dist/`, and `tools/build-about.mjs` reads the generated notice into `dist/about.html`.
- The screen source in each Vite build comes from that host only. Vue templates are compiled at build time and neither host needs a runtime template compiler or CDN.

## First SFC wave

Compare against the frozen pre-SFC `.build/vue/baseline` using the same frontend packaging paths. Measure every file in the asset tree, including fonts, dependency notices and secondary screens. Gzip numbers are the sum of gzip-compressed file sizes, with deterministic headers; they do not represent an installer or whole-directory archive.

- **MergeRight before:** Frozen `mr/` plus unchanged `ui/vendor/` dependencies, the frozen `artifact.js` as `vendor/row-menu/menu.js`, and the original pilot notice. **After:** `ui/`, including the source files Tauri embeds with that directory.
- **Moomux before:** Frozen `mx/` as the checkout's `ui/`, the same frozen control bundle and original notice, then the normal `npm run build`. **After:** `dist/` from the same command. Both builds use esbuild 0.25.12 and the same lockfile, with the Ghostty notice toggle unset. Ghostty notices are identical when enabled and do not change the delta.

| Host | Assets before → after | Raw bytes before → after | Raw change | Gzip bytes before → after | Gzip change |
| --- | ---: | ---: | ---: | ---: | ---: |
| MergeRight `ui/` | 71 → 77 | 7,229,126 → 7,247,828 | +18,702 | 2,347,343 → 2,356,923 | +9,580 |
| Moomux `dist/` | 8 → 8 | 8,343,354 → 8,351,673 | +8,319 | 2,978,959 → 2,982,262 | +3,303 |

MergeRight embeds the Saved Filters SFC and its entry source (12,888 raw / 4,179 gzip bytes). Excluding those two files, the increase in runtime assets is 5,814 raw / 5,401 gzip bytes. Moomux's intermediate Vite directory is consumed by esbuild and is outside its Tauri asset tree.

The fresh Moomux replay matched the working checkout's generated vendor files and all eight `dist/` files byte for byte. Hidden source maps generated for the audit show one Vue runtime-core module and one runtime-dom module in the shared chunk of each host. The Moomux esbuild metadata includes both named entries and the three local chunks in `dist/app.js`; the resulting classic script has no external imports. No source maps are shipped.

The shared controls passed all 28 Chromium and WebKit contracts. MergeRight passed all 224 UI unit tests. The clean Moomux replay passed 11 focused browser tests under the packaged CSP, including the prompt snippets workflow on macOS, iPhone and Android.

## Second SFC wave: PR Label Picker and Recent Messages

The starting point is the first SFC wave: `.build/vue2/baseline/mr` is MergeRight's `ui/`, and `.build/vue2/baseline/mx-dist` is Moomux's `dist/` after the Snippet Editor patch. The final Moomux measurement comes from the thirteen-patch replay. Both Moomux builds used esbuild 0.25.12 with the Ghostty notice toggle unset. Gzip figures again sum independently compressed file sizes.

| Host | Assets before → after | Raw bytes before → after | Raw change | Gzip bytes before → after | Gzip change |
| --- | ---: | ---: | ---: | ---: | ---: |
| MergeRight `ui/` | 77 → 81 | 7,247,828 → 7,255,837 | +8,009 | 2,356,923 → 2,361,427 | +4,504 |
| Moomux `dist/` | 8 → 8 | 8,351,673 → 8,354,984 | +3,311 | 2,982,262 → 2,983,540 | +1,278 |

MergeRight's new `.vue` and mount-entry sources account for 9,323 raw / 3,184 gzip bytes in `ui/screens/`. Excluding `ui/screens/` from both sides, the runtime asset delta is −1,314 raw / +1,320 gzip bytes. None of the source maps used for verification ships with either host.

The generated vendor JavaScript alone went from 398,937 to 405,698 bytes in MergeRight (+6,761) and from 395,091 to 397,558 bytes in Moomux (+2,467). These totals include all entries and chunks in each host's vendor directory.

The clean replay matched the working Moomux checkout's vendor and `dist/` files byte for byte. The Snippet Editor checkpoint still regenerates its first-wave vendor and `dist/` files byte for byte. In each combined host build, the hidden maps locate exactly one Vue runtime-core and one runtime-dom module, in the same shared chunk. The standalone contract suite passed 28/28 on Chromium and WebKit. The Moomux esbuild metadata includes all three entries and four local chunks, with no external imports in `dist/app.js`.

## Third SFC wave: Ticket View and Computers

The baseline is `.build/vue3/baseline/mr` for MergeRight. For Moomux, use `.build/vue3/baseline/mx` as `ui/` in the thirteen-patch checkout, including its frozen vendor assets, and run `npm run build`. The final Moomux assets come from the fourteen-patch replay. Both Moomux builds used esbuild 0.25.12 with the Ghostty notice toggle unset. Raw and gzip totals include every file in the respective packaged asset tree. Gzip sums independently compressed files using Python `gzip.compress(data, compresslevel=9, mtime=0)`.

| Output | Files before → after | Raw bytes before → after | Raw change | Gzip bytes before → after | Gzip change |
| --- | ---: | ---: | ---: | ---: | ---: |
| MergeRight `ui/` | 81 → 86 | 7,255,837 → 7,285,705 | +29,868 | 2,361,427 → 2,372,447 | +11,020 |
| MergeRight `ui/` excluding `screens/` | 77 → 77 | 7,233,626 → 7,230,972 | −2,654 | 2,354,064 → 2,354,720 | +656 |
| Moomux `dist/` | 8 → 8 | 8,354,984 → 8,361,870 | +6,886 | 2,983,540 → 2,986,124 | +2,584 |
| MergeRight row-menu vendor JS | 7 → 8 | 405,698 → 430,861 | +25,163 | 134,638 → 143,393 | +8,755 |
| Moomux row-menu vendor JS | 7 → 8 | 397,558 → 408,038 | +10,480 | 131,662 → 135,537 | +3,875 |

The MergeRight total includes the five new source files under `ui/screens/` (32,522 raw / 10,364 gzip bytes). The Moomux vendor JavaScript is an intermediate build; its size is already reflected in `dist/app.js`.

The clean Moomux replay reproduced the working checkout's vendor assets and all eight `dist/` files byte for byte. Hidden source maps confirmed one Vue runtime-core and one runtime-dom module per host, in a shared chunk, with no runtime template compiler. None of the maps ship. All MergeRight vendor imports resolve within `ui/`. Moomux's esbuild metadata lists all four entries and all four shared chunks in the classic `dist/app.js`, with no external imports.

The latest host builds use the existing CSS checkmarks and submenu arrows without requesting the hidden Nuxt defaults from Iconify. The Ticket View subscriber menu passed under MergeRight's Tauri CSP in Chromium and WebKit. The phone chooser and nested Forget confirmation passed under Moomux's Tauri CSP from the local `dist/` assets. Neither check saw a CSP violation or external request.
