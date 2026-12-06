// Draws the MergeRight app icon and writes Resources/AppIcon.iconset.
//
// The icon is code, not a binary blob checked into the repo: there is no Xcode here and no
// image editor in the toolchain, but CoreGraphics draws vectors fine and `iconutil` ships with
// the command line tools. Run it through `make icon`.
//
// The mark: a branch curving out of the trunk, whose outgoing stroke turns up and becomes a
// checkmark. Merge, and merge *right*.
//
//   swift Scripts/make-icon.swift <output-iconset-dir>

import AppKit
import CoreGraphics
import Foundation
import ImageIO
import UniformTypeIdentifiers

// MARK: - Palette

let fieldTop    = CGColor(red: 0.114, green: 0.106, blue: 0.149, alpha: 1)  // #1d1b26
let fieldBottom = CGColor(red: 0.200, green: 0.188, blue: 0.290, alpha: 1)  // #33304a
let branch      = CGColor(red: 0.498, green: 0.400, blue: 1.000, alpha: 1)  // #7f66ff
let check       = CGColor(red: 0.239, green: 0.863, blue: 0.518, alpha: 1)  // #3ddc84

// MARK: - Geometry
//
// Everything is authored in a 100x100 top-left-origin space, the way the mark was drawn, and
// mapped onto Apple's grid: on a 1024pt canvas the art fills the centre 824 with 100 clear on
// every side, and the corner radius is 185. Those three numbers scale with the icon.

struct Canvas {
    let side: CGFloat
    /// iOS masks the icon itself and shows it edge to edge, so the macOS squircle and its
    /// surrounding padding both have to go — baked-in corners inside the system's own mask
    /// read as a double rounding, and the padding as an icon that shrank.
    var fullBleed = false
    var inset:  CGFloat { fullBleed ? 0 : side * 100.0 / 1024.0 }
    var art:    CGFloat { fullBleed ? side : side * 824.0 / 1024.0 }
    var radius: CGFloat { fullBleed ? 0 : side * 185.0 / 1024.0 }
    /// A point in the 0...100 authoring space, in flipped (top-left origin) canvas coordinates.
    func p(_ x: CGFloat, _ y: CGFloat) -> CGPoint {
        CGPoint(x: inset + x / 100 * art, y: inset + y / 100 * art)
    }
    /// A stroke width authored against the 100-unit space.
    func w(_ units: CGFloat) -> CGFloat { units / 100 * art }
}

/// Below ~40px the curve-to-checkmark joint fills in and the mark turns to mud, so the small
/// cuts drop the branch to a stub and fatten every stroke. This is why the iconset is drawn at
/// each size rather than downsampled from one master.
func drawMark(_ ctx: CGContext, _ c: Canvas, simplified: Bool) {
    ctx.setLineCap(.round)
    ctx.setLineJoin(.round)

    // A real checkmark, split at the vertex. The short leg is violet and carries a commit node
    // at its head — a change coming in; the long leg is green — the verdict. Keeping the short
    // leg straight rather than curving it out of a trunk is what makes this read as a check
    // instead of the letter V, which every curved version of this mark collapsed into.
    let head   = simplified ? c.p(25, 44) : c.p(24, 42)
    let vertex = simplified ? c.p(45, 72) : c.p(44, 72)
    let tip    = simplified ? c.p(77, 28) : c.p(78, 26)

    ctx.setStrokeColor(branch)
    ctx.setLineWidth(c.w(simplified ? 13 : 10))
    let shortLeg = CGMutablePath()
    shortLeg.move(to: head)
    shortLeg.addLine(to: vertex)
    ctx.addPath(shortLeg)
    ctx.strokePath()

    ctx.setStrokeColor(check)
    ctx.setLineWidth(c.w(simplified ? 13 : 10))
    let longLeg = CGMutablePath()
    longLeg.move(to: vertex)
    longLeg.addLine(to: tip)
    ctx.addPath(longLeg)
    ctx.strokePath()

    // The commit node. Without it this is just a two-tone tick; with it, the short leg is a
    // change arriving rather than half of a glyph.
    if !simplified {
        let r = c.w(8)
        ctx.setFillColor(branch)
        ctx.fillEllipse(in: CGRect(x: head.x - r, y: head.y - r, width: r * 2, height: r * 2))
    }
}

func render(side pixels: Int, fullBleed: Bool = false) -> CGImage {
    let side = CGFloat(pixels)
    let c = Canvas(side: side, fullBleed: fullBleed)
    let space = CGColorSpaceCreateDeviceRGB()
    guard let ctx = CGContext(data: nil, width: pixels, height: pixels, bitsPerComponent: 8,
                              bytesPerRow: 0, space: space,
                              // App Store review rejects an icon with an alpha channel, and
                              // the full-bleed render covers every pixel anyway.
                              bitmapInfo: (fullBleed ? CGImageAlphaInfo.noneSkipLast
                                                     : CGImageAlphaInfo.premultipliedLast).rawValue) else {
        fatalError("could not create a \(pixels)px context")
    }

    // Author top-down; CoreGraphics is bottom-up.
    ctx.translateBy(x: 0, y: side)
    ctx.scaleBy(x: 1, y: -1)
    ctx.setShouldAntialias(true)

    let tile = CGRect(x: c.inset, y: c.inset, width: c.art, height: c.art)
    let squircle = CGPath(roundedRect: tile, cornerWidth: c.radius, cornerHeight: c.radius,
                          transform: nil)

    ctx.saveGState()
    ctx.addPath(squircle)
    ctx.clip()
    let gradient = CGGradient(colorsSpace: space, colors: [fieldTop, fieldBottom] as CFArray,
                              locations: [0, 1])!
    ctx.drawLinearGradient(gradient, start: CGPoint(x: tile.minX, y: tile.minY),
                           end: CGPoint(x: tile.maxX, y: tile.maxY), options: [])
    ctx.restoreGState()

    drawMark(ctx, c, simplified: pixels <= 40)

    guard let image = ctx.makeImage() else { fatalError("could not render \(pixels)px") }
    return image
}

func write(_ image: CGImage, to url: URL) {
    guard let dest = CGImageDestinationCreateWithURL(url as CFURL, UTType.png.identifier as CFString,
                                                     1, nil) else {
        fatalError("could not open \(url.path)")
    }
    CGImageDestinationAddImage(dest, image, nil)
    guard CGImageDestinationFinalize(dest) else { fatalError("could not write \(url.path)") }
}

// MARK: - Main

// `--ios <dir>` writes the single 1024px full-bleed PNG an iOS asset catalog wants, instead
// of the ten-file macOS iconset. `--mac-assets` writes those same ten files as an asset
// catalog rather than an iconset, which is the form the App Store build needs — the icns is
// still what `make app` copies into the bundle. Same drawing in all three; the artwork is
// not forked.
let flags: Set<String> = ["--ios", "--mac-assets"]
let args = CommandLine.arguments.filter { !flags.contains($0) }
let iOS = CommandLine.arguments.contains("--ios")
let macAssets = CommandLine.arguments.contains("--mac-assets")
let out = URL(fileURLWithPath: args.count > 1
              ? args[1]
              : (iOS ? "Sources/MergeRightiOS/Assets.xcassets/AppIcon.appiconset"
                     : macAssets ? "Resources/macOS-Assets.xcassets/AppIcon.appiconset"
                                 : "Resources/AppIcon.iconset"))
try? FileManager.default.removeItem(at: out)
try FileManager.default.createDirectory(at: out, withIntermediateDirectories: true)

if iOS {
    // One 1024px image: since Xcode 14 iOS asks for a single size and derives the rest.
    write(render(side: 1024, fullBleed: true), to: out.appendingPathComponent("icon-1024.png"))
    let contents = """
    {
      "images" : [
        {
          "filename" : "icon-1024.png",
          "idiom" : "universal",
          "platform" : "ios",
          "size" : "1024x1024"
        }
      ],
      "info" : {
        "author" : "xcode",
        "version" : 1
      }
    }
    """
    try contents.write(to: out.appendingPathComponent("Contents.json"), atomically: true,
                       encoding: .utf8)
} else {
    // The ten files iconutil expects. Every one is drawn at its own size, never downsampled.
    let bases = [16, 32, 128, 256, 512]
    for base in bases {
        write(render(side: base),     to: out.appendingPathComponent("icon_\(base)x\(base).png"))
        write(render(side: base * 2), to: out.appendingPathComponent("icon_\(base)x\(base)@2x.png"))
    }
    if macAssets {
        // All ten sizes, not just the 1024: macOS would otherwise downsample the largest, and
        // the small cuts here are drawn simplified on purpose because the full mark turns to
        // mud below ~40px. The single-size shortcut the iOS catalog gets throws that away.
        let images = bases.flatMap { base in
            [(1, "icon_\(base)x\(base).png"), (2, "icon_\(base)x\(base)@2x.png")].map { scale, name in
                """
                    {
                      "filename" : "\(name)",
                      "idiom" : "mac",
                      "scale" : "\(scale)x",
                      "size" : "\(base)x\(base)"
                    }
                """.trimmingCharacters(in: .whitespacesAndNewlines)
            }
        }
        let info = """
          "info" : {
            "author" : "xcode",
            "version" : 1
          }
        """.trimmingCharacters(in: .whitespacesAndNewlines)
        try """
        {
          "images" : [
        \(images.map { "    " + $0 }.joined(separator: ",\n"))
          ],
          \(info)
        }
        """.write(to: out.appendingPathComponent("Contents.json"), atomically: true, encoding: .utf8)
        // The catalog's own Contents.json, one level up. `out` is wiped and recreated above;
        // this sits beside it and is written once.
        try """
        {
          \(info)
        }
        """.write(to: out.deletingLastPathComponent().appendingPathComponent("Contents.json"),
                  atomically: true, encoding: .utf8)
    }
}
print("wrote \(out.path)")
