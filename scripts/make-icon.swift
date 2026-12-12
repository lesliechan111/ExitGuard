// Renders the 1024x1024 app icon source. Run: swift scripts/make-icon.swift src-tauri/icons/source.png
import AppKit

let size: CGFloat = 1024
let out = CommandLine.arguments.count > 1 ? CommandLine.arguments[1] : "icon.png"
let rep = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: Int(size), pixelsHigh: Int(size), bitsPerSample: 8,
                           samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB,
                           bytesPerRow: 0, bitsPerPixel: 0)!
NSGraphicsContext.saveGraphicsState()
NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
let ctx = NSGraphicsContext.current!.cgContext

// Rounded-square background (macOS icon grid: 824pt body inside 1024 canvas).
let inset: CGFloat = 100
let bgRect = CGRect(x: inset, y: inset, width: size - inset * 2, height: size - inset * 2)
let bg = CGPath(roundedRect: bgRect, cornerWidth: 185, cornerHeight: 185, transform: nil)
ctx.addPath(bg)
ctx.clip()
let colors = [NSColor(red: 0.07, green: 0.10, blue: 0.16, alpha: 1).cgColor,
              NSColor(red: 0.03, green: 0.05, blue: 0.08, alpha: 1).cgColor] as CFArray
let grad = CGGradient(colorsSpace: CGColorSpaceCreateDeviceRGB(), colors: colors, locations: [0, 1])!
ctx.drawLinearGradient(grad, start: CGPoint(x: 0, y: size), end: CGPoint(x: 0, y: 0), options: [])

// Shield.
let cx = size / 2
let shield = CGMutablePath()
shield.move(to: CGPoint(x: cx, y: 800))
shield.addLine(to: CGPoint(x: cx + 250, y: 715))
shield.addLine(to: CGPoint(x: cx + 250, y: 520))
shield.addCurve(to: CGPoint(x: cx, y: 215), control1: CGPoint(x: cx + 250, y: 360), control2: CGPoint(x: cx + 140, y: 260))
shield.addCurve(to: CGPoint(x: cx - 250, y: 520), control1: CGPoint(x: cx - 140, y: 260), control2: CGPoint(x: cx - 250, y: 360))
shield.addLine(to: CGPoint(x: cx - 250, y: 715))
shield.closeSubpath()
ctx.saveGState()
ctx.addPath(shield)
ctx.clip()
let g2 = CGGradient(colorsSpace: CGColorSpaceCreateDeviceRGB(),
                    colors: [NSColor(red: 0.20, green: 0.83, blue: 0.60, alpha: 1).cgColor,
                             NSColor(red: 0.02, green: 0.55, blue: 0.40, alpha: 1).cgColor] as CFArray,
                    locations: [0, 1])!
ctx.drawLinearGradient(g2, start: CGPoint(x: cx, y: 800), end: CGPoint(x: cx, y: 215), options: [])
ctx.restoreGState()

// Exit arrow: a path leaving the shield.
ctx.setStrokeColor(NSColor.white.cgColor)
ctx.setLineWidth(54)
ctx.setLineCap(.round)
ctx.setLineJoin(.round)
ctx.move(to: CGPoint(x: cx - 120, y: 470))
ctx.addLine(to: CGPoint(x: cx + 110, y: 470))
ctx.strokePath()
ctx.move(to: CGPoint(x: cx + 20, y: 560))
ctx.addLine(to: CGPoint(x: cx + 115, y: 470))
ctx.addLine(to: CGPoint(x: cx + 20, y: 380))
ctx.strokePath()

NSGraphicsContext.restoreGraphicsState()
try! rep.representation(using: .png, properties: [:])!.write(to: URL(fileURLWithPath: out))
print("wrote \(out)")
