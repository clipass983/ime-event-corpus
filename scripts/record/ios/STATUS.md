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
- All input is HID taps / flick swipes on the simulator screen via AXe
  (`axe tap` / `axe swipe`, idb as fallback): tap Start, flick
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

- 2026-12-21: first implementation pushed to `record-ios`; awaiting first
  Actions run result.
