// Renders a 44x44 (@2x Retina, 22x22pt) transparent macOS menu bar template icon.
// Run: swift scripts/make-tray-icon.swift src-tauri/icons/tray.png
import AppKit

let size: CGFloat = 44
let out = CommandLine.arguments.count > 1 ? CommandLine.arguments[1] : "src-tauri/icons/tray.png"
let rep = NSBitmapImageRep(
    bitmapDataPlanes: nil,
    pixelsWide: Int(size),
    pixelsHigh: Int(size),
    bitsPerSample: 8,
    samplesPerPixel: 4,
    hasAlpha: true,
    isPlanar: false,
    colorSpaceName: .deviceRGB,
    bytesPerRow: 0,
    bitsPerPixel: 0
)!

NSGraphicsContext.saveGraphicsState()
NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
let ctx = NSGraphicsContext.current!.cgContext

ctx.clear(CGRect(x: 0, y: 0, width: size, height: size))

// Shield silhouette sized to Apple HIG menu bar glyph box (~14x17pt = 28x34px inside 44x44px).
let cx = size / 2
let shield = CGMutablePath()
shield.move(to: CGPoint(x: cx, y: 39))
shield.addLine(to: CGPoint(x: cx + 14, y: 34))
shield.addLine(to: CGPoint(x: cx + 14, y: 22.5))
shield.addCurve(
    to: CGPoint(x: cx, y: 5),
    control1: CGPoint(x: cx + 14, y: 13.5),
    control2: CGPoint(x: cx + 7.8, y: 7.8)
)
shield.addCurve(
    to: CGPoint(x: cx - 14, y: 22.5),
    control1: CGPoint(x: cx - 7.8, y: 7.8),
    control2: CGPoint(x: cx - 14, y: 13.5)
)
shield.addLine(to: CGPoint(x: cx - 14, y: 34))
shield.closeSubpath()

ctx.setFillColor(NSColor.black.cgColor)
ctx.addPath(shield)
ctx.fillPath()

// Punch out a transparent exit arrow through the shield so background wallpaper shines through.
ctx.setBlendMode(.clear)
ctx.setLineWidth(3.8)
ctx.setLineCap(.round)
ctx.setLineJoin(.round)
let ay: CGFloat = 22.5
ctx.move(to: CGPoint(x: cx - 6.8, y: ay))
ctx.addLine(to: CGPoint(x: cx + 6.2, y: ay))
ctx.strokePath()
ctx.move(to: CGPoint(x: cx + 1.0, y: ay + 5.2))
ctx.addLine(to: CGPoint(x: cx + 6.6, y: ay))
ctx.addLine(to: CGPoint(x: cx + 1.0, y: ay - 5.2))
ctx.strokePath()

NSGraphicsContext.restoreGraphicsState()
try! rep.representation(using: .png, properties: [:])!.write(to: URL(fileURLWithPath: out))
print("wrote \(out)")
