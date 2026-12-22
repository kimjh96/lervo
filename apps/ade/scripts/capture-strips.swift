// Reads the row strips of one window while a scroll scene runs in it (`scroll-scenes.mjs`): a
// column a few pixels wide, as the window server painted it, many times a second. Each strip's two
// halves name its row (`src/platform/measure/scroll/strips.ts`). It reads that one window by its
// number, never the screen, and also keeps a small picture of the window twice a second.
//
// Usage: capture-strips <window number> <strip left> <strip width> <shots.jsonl> <pictures dir>
// It writes one line per shot, {"at": Unix ms, "h": points, "runs": [[id, y], ...]}, where a run
// starts at `y`, an id of -1 is no row and 0 a row still fading in, and stops when its standard input closes.
import AppKit

let arguments = CommandLine.arguments
guard arguments.count == 6, let number = UInt32(arguments[1]), let left = Double(arguments[2]),
  let width = Double(arguments[3]), FileManager.default.createFile(atPath: arguments[4], contents: nil),
  let shots = FileHandle(forWritingAtPath: arguments[4])
else {
  FileHandle.standardError.write(Data("usage: see the header\n".utf8))
  exit(2)
}
let pictures = URL(fileURLWithPath: arguments[5])

let shotsPerSecond = 90.0
let pictureEveryMs = 500.0
/// How far a channel may lie from a strip's own level: less than a color mixed in a fade.
let tolerance = 0.24
let levels = 6
let step = 51.0
/// Halves further apart than this belong to a row painted through its fade; the ground has one color.
let ground = 4

// The SDK marks this call obsolete, though the system still answers it, and its replacement cannot
// read a window this often.
typealias Grab = @convention(c) (CGRect, UInt32, UInt32, UInt32) -> Unmanaged<CGImage>?
guard let symbol = dlsym(UnsafeMutableRawPointer(bitPattern: -2), "CGWindowListCreateImage") else {
  FileHandle.standardError.write(Data("no window capture on this system\n".utf8))
  exit(3)
}
let grab = unsafeBitCast(symbol, to: Grab.self)
let onlyThisWindow = CGWindowListOption.optionIncludingWindow.rawValue
let sharp = CGWindowImageOption([.boundsIgnoreFraming, .bestResolution]).rawValue
let small = CGWindowImageOption([.boundsIgnoreFraming, .nominalResolution]).rawValue

func bounds() -> CGRect? {
  let listed = CGWindowListCopyWindowInfo(.optionIncludingWindow, number) as? [[String: Any]]
  guard let box = listed?.first?[kCGWindowBounds as String] as? NSDictionary else { return nil }
  return CGRect(dictionaryRepresentation: box)
}

/// The row a pixel pair names: the far half must hold the complement of the near half. A pair that
/// names none is 0 when its halves differ, a row fading in, and -1 when they do not.
func row(_ near: UnsafePointer<UInt8>, _ far: UnsafePointer<UInt8>) -> Int {
  var id = 0
  var place = 1
  for channel in 0..<3 {
    let one = Double(near[channel]) / step
    let other = Double(far[channel]) / step
    let level = one.rounded()
    guard abs(one - level) <= tolerance, abs(other - (Double(levels - 1) - level)) <= tolerance
    else {
      let differ = (0..<3).contains { abs(Int(near[$0]) - Int(far[$0])) > ground }
      return differ ? 0 : -1
    }
    id += Int(level) * place
    place *= levels
  }
  return id
}

func shoot() {
  guard let window = bounds() else { return }
  let strip = CGRect(x: window.minX + left, y: window.minY, width: width, height: window.height)
  let before = Date().timeIntervalSince1970 * 1000
  guard let image = grab(strip, onlyThisWindow, number, sharp)?.takeRetainedValue() else { return }
  let at = (before + Date().timeIntervalSince1970 * 1000) / 2
  let wide = image.width
  let high = image.height
  var pixels = [UInt8](repeating: 0, count: wide * high * 4)
  guard
    let context = CGContext(
      data: &pixels, width: wide, height: high, bitsPerComponent: 8, bytesPerRow: wide * 4,
      space: CGColorSpace(name: CGColorSpace.sRGB)!,
      bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)
  else { return }
  context.draw(image, in: CGRect(x: 0, y: 0, width: wide, height: high))
  let scale = Double(high) / window.height
  var runs: [String] = []
  var last = Int.min
  pixels.withUnsafeBufferPointer { buffer in
    for y in 0..<high {
      let line = buffer.baseAddress! + y * wide * 4
      let id = row(line + (wide / 4) * 4, line + (wide * 3 / 4) * 4)
      if id != last {
        runs.append("[\(id),\(Double(y) / scale)]")
        last = id
      }
    }
  }
  let line = "{\"at\":\(at),\"h\":\(window.height),\"runs\":[\(runs.joined(separator: ","))]}\n"
  shots.write(Data(line.utf8))
}

func picture() {
  guard let image = grab(.null, onlyThisWindow, number, small)?.takeRetainedValue() else { return }
  let at = Int(Date().timeIntervalSince1970 * 1000)
  try? NSBitmapImageRep(cgImage: image)
    .representation(using: .jpeg, properties: [.compressionFactor: 0.5])?
    .write(to: pictures.appendingPathComponent("\(at).jpg"))
}

let shooting = DispatchSource.makeTimerSource(queue: DispatchQueue(label: "strips", qos: .userInteractive))
shooting.schedule(deadline: .now(), repeating: 1 / shotsPerSecond, leeway: .milliseconds(1))
shooting.setEventHandler { autoreleasepool { shoot() } }
shooting.resume()
let picturing = DispatchSource.makeTimerSource(queue: DispatchQueue(label: "pictures", qos: .utility))
picturing.schedule(deadline: .now(), repeating: pictureEveryMs / 1000)
picturing.setEventHandler { autoreleasepool { picture() } }
picturing.resume()
FileHandle.standardInput.readabilityHandler = { input in
  if input.availableData.isEmpty { exit(0) }
}
dispatchMain()
