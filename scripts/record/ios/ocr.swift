// OCR a screenshot with the Vision framework; print one JSON object per
// recognized text observation: {"text": ..., "cx": ..., "cy": ...} where
// cx/cy are normalized 0-1 coordinates from the top-left of the image.
// Used only to locate web-page buttons (Safari web content is not in the
// accessibility tree); input itself is always HID taps.
import Foundation
import Vision

let path = CommandLine.arguments[1]
let url = URL(fileURLWithPath: path)
let request = VNRecognizeTextRequest()
request.recognitionLanguages = ["ja-JP", "en-US"]
request.recognitionLevel = .accurate
request.usesLanguageCorrection = false
let handler = VNImageRequestHandler(url: url, options: [:])
try handler.perform([request])
for obs in request.results ?? [] {
    guard let cand = obs.topCandidates(1).first else { continue }
    let bb = obs.boundingBox
    let obj: [String: Any] = [
        "text": cand.string,
        "cx": bb.minX + bb.width / 2,
        "cy": 1.0 - (bb.minY + bb.height / 2),
        "w": bb.width,
        "h": bb.height,
        "conf": cand.confidence,
    ]
    let data = try JSONSerialization.data(withJSONObject: obj)
    print(String(data: data, encoding: .utf8)!)
}
