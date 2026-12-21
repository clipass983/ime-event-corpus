# iOS Simulator automated recording — status

Goal: record `ja-tap-candidate` （にほん → tap 日本 → 改行） on the iOS
Simulator in GitHub Actions (macos-latest), through the real iOS Japanese
on-screen keyboard, and land it in `traces/simulator/`.

## How it works

- `.github/workflows/record-ios.yml` runs on `workflow_dispatch` and on
  pushes to `record-ios` touching the workflow or `scripts/record/ios/**`
  (except this file).
- `record.py` picks the newest available iPhone simulator, erases it, sets
  Japanese locale + Japanese kana keyboard via `simctl spawn defaults`
  (`AppleLanguages`, `AppleLocale`, `AppleKeyboards` =
  `ja_JP@sw=Kana;hw=Automatic` first), and reboots.
- The unmodified `capture/index.html` is served from
  `http://127.0.0.1:8000/capture/` and opened in Simulator Safari with
  `simctl openurl`. Locale `ja` makes the page pre-fill the environment
  fields and select the `ja-tap-candidate` task by itself.
- All input is HID taps / flick swipes on the simulator screen via idb
  (`idb ui tap` / `idb ui swipe`; AXe input was refused in CI, so AXe is
  used for `describe-ui` only): tap Start, flick
  な←（に)・は↓（ほ)・わ↑（ん), tap the 日本 candidate, tap 改行， tap Stop,
  tap Copy JSON. No JS is evaluated in the page; no synthetic events.
- Before recording, a calibration textarea page verifies the flick
  parameters actually produce にほん and a 日本 candidate, so the recorded
  run is clean.
- The JSON is read from the simulator pasteboard (`simctl pbpaste`) after
  tapping Copy JSON, with the Safari download as fallback. Provenance is
  rewritten to `simulator`, the id to a deterministic slug, and environment
  metadata to measured values (iOS version from the runtime, Safari version
  from the page's own pre-fill).
- Success requires 日本 in the recorded values plus keydown/input events.
  Note: iOS Safari does not fire `composition*` events for the Japanese
  keyboard — the real-device trace has none either; it fires
  keydown/beforeinput/input per kana.
- Every run (success or failure) mirrors logs, screenshots, accessibility
  dumps and `result.json` to the orphan branch `record-output-ios` under
  `out/`, plus a workflow artifact. A successful trace is validated
  (`npm test`, `npm run validate`) and committed to `record-ios`.

## Status

- 2026-12-21: **working.** Run 3 (50797765340) recorded
  `traces/simulator/simulator-safari-26-5-ios-26-5-ios-keyboard-ja-tap-candidate.json`
  (iPhone 17 simulator, iOS 26.5, Safari 26.5; 30 events, all
  `isTrusted: true`) and committed it to `record-ios`; `npm test` and
  `npm run validate` pass.
- Unlike the iOS 18.7 real-device trace (no composition events), iOS 26.5
  Safari fires `compositionstart/update/end` with
  `insertCompositionText`; the candidate tap arrives as
  `deleteCompositionText` + `insertFromComposition` with no keydown.
- Event timestamps include automation pauses (seconds between steps);
  ordering and payloads are the real keyboard's.
- Runs 1-2 failed and were fixed: (1) Safari web content is not in the
  accessibility tree, so page buttons are located by Vision-framework OCR
  of screenshots (`ocr.swift`, strict standalone-label matching so
  instruction text mentioning 記録開始/停止 is not tapped); (2) candidate
  AX labels carry a reading suffix (`日本, ニチヨウビノニチ、…`), matched
  by the part before the comma.
- Re-running: push to `record-ios` touching the workflow or
  `scripts/record/ios/**` (except this file), or dispatch the workflow
  manually. A re-record overwrites the same deterministic trace id when
  the simulator iOS/Safari version is unchanged.
