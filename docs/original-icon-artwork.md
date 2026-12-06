# Original MergeRight icon artwork

The source is [`afitzgerald/MergeRight` at `61500ddae674c9c361f45766534aa2d331a63d9c`](https://github.com/afitzgerald/MergeRight/tree/61500ddae674c9c361f45766534aa2d331a63d9c).
`Scripts/make-icon.swift` and the entire `Resources/macOS-Assets.xcassets`
catalog match that commit byte for byte. The catalog includes both
`Contents.json` files and all ten PNGs: 16, 32, 128, 256, and 512 points,
each at 1× and 2×.

The remaining tracked artwork is already present at these byte-identical paths:

| Original path | Path in this repository |
| --- | --- |
| `Resources/AppIcon.png` | `src-tauri/icons/icon.png` (also `ui/settings-app-icon.png`) |
| `Resources/AppIcon.icns` | `src-tauri/icons/icon.icns` |
| `Sources/MergeRightiOS/Assets.xcassets/` | `src-tauri/gen/apple/Assets.xcassets/` (both `Contents.json` files and `AppIcon.appiconset/icon-1024.png`) |

Copy the preserved files and map these counterparts back to their original
paths to recover the exact tracked layout.

## Regenerate the original layout

The Swift script draws the artwork directly and reads no image inputs. It
uses macOS system frameworks. It accepts an optional output directory and
deletes and recreates that directory on each run. In `--mac-assets` mode it
also writes the catalog's `Contents.json` one level above the output directory.

The following commands start from the repository root and run in a fresh
scratch directory. They reproduce the icon steps from the
[original Makefile](https://github.com/afitzgerald/MergeRight/blob/61500ddae674c9c361f45766534aa2d331a63d9c/Makefile).

```sh
repo="$PWD"
scratch="$(mktemp -d)"
(
  cd "$scratch" &&
    swift "$repo/Scripts/make-icon.swift" &&
    iconutil -c icns -o Resources/AppIcon.icns Resources/AppIcon.iconset &&
    cp Resources/AppIcon.iconset/icon_256x256.png Resources/AppIcon.png &&
    swift "$repo/Scripts/make-icon.swift" --mac-assets &&
    swift "$repo/Scripts/make-icon.swift" --ios &&
    cp "$repo/src-tauri/gen/apple/Assets.xcassets/Contents.json" \
      Sources/MergeRightiOS/Assets.xcassets/Contents.json
)
```

`Resources/AppIcon.iconset/` is a generated intermediate that the original
repository ignored. The iOS mode writes the full-bleed 1024 px PNG and its
app icon set metadata; the last copy restores the parent catalog metadata,
which the script does not generate.
