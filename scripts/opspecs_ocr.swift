// 讀掃描版 OpSpec 的 Part C 6.4 核准機場表，輸出每一列的文字（JSON）。由 build_opspecs.py 呼叫。
// 用格線切出儲存格後逐格辨識，避免整頁辨識漏掉單一字母。
import Foundation
import PDFKit
import Vision

let path = CommandLine.arguments[1]
let doc = PDFDocument(url: URL(fileURLWithPath: path))!
let debug = CommandLine.arguments.contains("--debug")

struct Page { let cg: CGImage; let w: Int, h: Int; let px: [UInt8] }

func render(_ doc: PDFDocument, _ n: Int, _ scale: CGFloat) -> Page {
  let pg = doc.page(at: n)!, b = pg.bounds(for: .mediaBox), rot = pg.rotation % 180 != 0
  let w = Int((rot ? b.height : b.width) * scale), h = Int((rot ? b.width : b.height) * scale)
  var px = [UInt8](repeating: 255, count: w * h)
  let ctx = CGContext(data: &px, width: w, height: h, bitsPerComponent: 8, bytesPerRow: w, space: CGColorSpaceCreateDeviceGray(), bitmapInfo: 0)!
  ctx.setFillColor(gray: 1, alpha: 1); ctx.fill(CGRect(x: 0, y: 0, width: w, height: h))
  ctx.scaleBy(x: scale, y: scale)
  pg.draw(with: .mediaBox, to: ctx)
  let cg = ctx.makeImage()!
  return Page(cg: cg, w: w, h: h, px: Array(UnsafeBufferPointer(start: ctx.data!.assumingMemoryBound(to: UInt8.self), count: w * h)))
}

func ocr(_ cg: CGImage, fast: Bool = false) -> [(String, CGRect)] {
  let r = VNRecognizeTextRequest()
  r.recognitionLevel = fast ? .fast : .accurate
  r.recognitionLanguages = ["en-US"]; r.usesLanguageCorrection = false
  try? VNImageRequestHandler(cgImage: cg).perform([r])
  return (r.results ?? []).compactMap { o in o.topCandidates(1).first.map { ($0.string, o.boundingBox) } }
}

// 合併相鄰座標成一條線
func lines(_ hits: [Int]) -> [Int] {
  var out: [[Int]] = []
  for v in hits { if let l = out.last?.last, v - l <= 4 { out[out.count - 1].append(v) } else { out.append([v]) } }
  return out.map { $0[$0.count / 2] }
}

func table(_ p: Page) -> (xs: [Int], ys: [Int])? {
  let dark = { (x: Int, y: Int) -> Bool in p.px[y * p.w + x] < 175 }
  // 橫線：在頁寬 15%–85% 之間幾乎全黑；外框更寬，用左右延伸排除
  let xa = p.w * 15 / 100, xb = p.w * 85 / 100
  let ys = lines((3..<(p.h - 3)).filter { y in
    var c = 0
    for x in stride(from: xa, to: xb, by: 2) where dark(x, y) || dark(x, y - 2) || dark(x, y + 2) { c += 2 }
    return Double(c) > Double(xb - xa) * 0.8
  }).filter { y in y > p.h * 15 / 100 && y < p.h * 92 / 100 }
  guard ys.count > 3 else { return nil }
  let y0 = ys.first!, y1 = ys.last!
  let xs = lines((3..<(p.w - 3)).filter { x in
    var c = 0
    for y in stride(from: y0, to: y1, by: 2) where dark(x, y) || dark(x - 2, y) || dark(x + 2, y) { c += 2 }
    return Double(c) > Double(y1 - y0) * 0.9
  })
  return (xs, ys)
}

// 儲存格內的墨跡範圍（去掉格線附近，並忽略少於 12 點的掃描雜點；破折號約 25 點）
func ink(_ p: Page, _ x0: Int, _ x1: Int, _ y0: Int, _ y1: Int) -> CGRect? {
  let ax = x0 + 10, bx = x1 - 10, ay = y0 + 7, by = y1 - 6, w = bx - ax, h = by - ay
  guard w > 0, h > 0 else { return nil }
  var on = [Bool](repeating: false, count: w * h)
  for y in 0..<h { for x in 0..<w { on[y * w + x] = p.px[(ay + y) * p.w + ax + x] < 140 } }
  var box: CGRect? = nil
  for k in 0..<(w * h) where on[k] {
    var stack = [k], a = w, b = 0, c = h, d = 0, n = 0
    on[k] = false
    while let q = stack.popLast() {
      let x = q % w, y = q / w
      n += 1; a = min(a, x); b = max(b, x); c = min(c, y); d = max(d, y)
      for (u, v) in [(x - 1, y), (x + 1, y), (x, y - 1), (x, y + 1), (x - 1, y - 1), (x + 1, y + 1), (x - 1, y + 1), (x + 1, y - 1)] where u >= 0 && v >= 0 && u < w && v < h && on[v * w + u] {
        on[v * w + u] = false; stack.append(v * w + u)
      }
    }
    // 上下緣的殘留格線又扁又長，也不算字
    if n < 12 || (d - c < 10 && (d < h / 5 || c > h * 4 / 5)) { continue }
    let r = CGRect(x: ax + a, y: ay + c, width: b - a + 1, height: d - c + 1)
    box = box?.union(r) ?? r
  }
  return box
}

// 裁出一塊並貼在白底上放大，單一字母才辨識得到
func patch(_ p: Page, _ r: CGRect, _ zoom: CGFloat) -> CGImage {
  let src = p.cg.cropping(to: r.insetBy(dx: -4, dy: -4))!
  let w = Int(CGFloat(src.width) * zoom), h = Int(CGFloat(src.height) * zoom), pad = 60
  let ctx = CGContext(data: nil, width: w + pad * 2, height: h + pad * 2, bitsPerComponent: 8, bytesPerRow: 0, space: CGColorSpaceCreateDeviceGray(), bitmapInfo: 0)!
  ctx.setFillColor(gray: 1, alpha: 1); ctx.fill(CGRect(x: 0, y: 0, width: w + pad * 2, height: h + pad * 2))
  ctx.interpolationQuality = .high
  ctx.draw(src, in: CGRect(x: pad, y: pad, width: w, height: h))
  return ctx.makeImage()!
}
// 多字元格（A, S）的第一個字母，供字形複核；逗號低於底線，所以只量這個字母自己的下緣
func firstGlyph(_ p: Page, _ r: CGRect) -> CGRect {
  let x0 = Int(r.minX), y0 = Int(r.minY), y1 = Int(r.maxY)
  let dark = { (x: Int, y: Int) -> Bool in p.px[y * p.w + x] < 140 }
  var x = x0
  while x < Int(r.maxX), (y0..<y1).contains(where: { dark(x, $0) }) { x += 1 }
  let end = max(x, x0 + 1)
  let bottom = (y0..<y1).last(where: { y in (x0..<end).contains(where: { dark($0, y) }) }) ?? (y1 - 1)
  return CGRect(x: x0, y: y0, width: end - x0, height: bottom - y0 + 1)
}
// 24×12 灰階特徵，供 Python 端比對字形
func shape(_ p: Page, _ r: CGRect) -> [Int] {
  let n = 24, m = 12
  let ctx = CGContext(data: nil, width: n, height: m, bitsPerComponent: 8, bytesPerRow: n, space: CGColorSpaceCreateDeviceGray(), bitmapInfo: 0)!
  ctx.interpolationQuality = .high
  ctx.draw(p.cg.cropping(to: r)!, in: CGRect(x: 0, y: 0, width: n, height: m))
  return UnsafeBufferPointer(start: ctx.data!.assumingMemoryBound(to: UInt8.self), count: n * m).map { Int($0) }
}

var found: [Int] = []
let lock = NSLock()
DispatchQueue.concurrentPerform(iterations: doc.pageCount) { n in
  autoreleasepool {
    let mine = PDFDocument(url: URL(fileURLWithPath: path))   // PDFKit 不保證多執行緒共用
    guard let mine else { return }
    // 先找有「8 條直線、多列」表格的頁，再由標題確認
    guard let t = table(render(mine, n, 4)), t.xs.count >= 8, t.ys.count > 5 else { return }
    lock.lock(); found.append(n); lock.unlock()
  }
}

if debug { for n in found.sorted() { FileHandle.standardError.write("候選頁 \(n + 1)\n".data(using: .utf8)!) } }
for n in found.sorted() {
  let p = render(doc, n, 4)
  guard let (xs, ys) = table(p) else { continue }
  let all = ocr(p.cg).map { (t: $0.0, y: Int((1 - $0.1.midY) * CGFloat(p.h)), x: Int($0.1.midX * CGFloat(p.w))) }
  let head = all.map { $0.t }.joined(separator: " ").uppercased()
  guard ["A321-2", "A330-9", "A350-9", "A350-1", "LOCATION"].filter({ head.contains($0) }).count >= 3 else {
    if debug { FileHandle.standardError.write("第 \(n + 1) 頁有表格但標題不符\n".data(using: .utf8)!) }
    continue
  }
  let text = all.filter { $0.y > ys.last! }.sorted { ($0.y / 40, $0.x) < ($1.y / 40, $1.x) }.map { $0.t }
  var rows: [[String: Any]] = []
  // 外框可能也被抓成直線，只取表格內側的 8 條
  let vx = xs.count > 8 ? Array(xs.dropFirst((xs.count - 8) / 2).prefix(8)) : xs
  if vx.count == 8 {
    for i in 0..<(ys.count - 1) where ys[i + 1] - ys[i] > 30 {
      var cells: [String] = [], shapes: [Any] = []
      for c in [0, 3, 4, 5, 6] {
        guard let r = ink(p, vx[c], vx[c + 1], ys[i], ys[i + 1]) else { cells.append(""); shapes.append([]); continue }
        if c > 0 && r.height < 14 { cells.append("-"); shapes.append([]); continue }
        cells.append(ocr(patch(p, r, c == 0 ? 2 : 3)).map { $0.0 }.joined(separator: " "))
        var s: [String: Any] = ["ar": Double(r.width / r.height), "px": shape(p, r)]
        if r.width / r.height >= 1.4 { s["first"] = shape(p, firstGlyph(p, r)) }
        shapes.append(s)
      }
      let name = all.filter { $0.y > ys[i] && $0.y < ys[i + 1] && $0.x > vx[1] && $0.x < vx[2] }.sorted { $0.y < $1.y }.map { $0.t }.joined(separator: " ")
      let code = all.filter { $0.y > ys[i] && $0.y < ys[i + 1] && $0.x < vx[1] }.map { $0.t }
      rows.append(["code": code, "cells": cells, "shapes": shapes, "name": name])
    }
  }
  let o: [String: Any] = ["page": n + 1, "columns": vx.count, "head": head, "bottom": Double(ys.last!) / Double(p.h), "footer": text, "rows": rows]
  print(String(data: try! JSONSerialization.data(withJSONObject: o), encoding: .utf8)!)
}
