# Android emulator recording — status

Automated recording of an IME trace on an Android emulator with a real
keyboard app (Gboard). Composition input comes only from adb taps/keyevents
into Gboard; CDP is used only for field setup, Start/Stop, and reading
`#out`. No JS-synthesized composition, no `Input.imeSetComposition`.

## How it runs

- Workflow: `.github/workflows/record-android.yml`
  (`workflow_dispatch`, or push to `record-android` touching the workflow or
  `scripts/record/android/**` except this file).
- `record.sh`: boots a `google_apis_playstore` x86_64 API 34 emulator
  (pixel_6 profile, KVM), adds the Japanese QWERTY layout in Gboard settings
  via uiautomator dump + taps, dismisses Chrome first-run, serves the repo
  over `adb reverse tcp:8000`, opens `http://127.0.0.1:8000/capture/`.
- Typing is first tried in the `#keyboard` field (tap coordinates derived
  from the Gboard window bounds in the uiautomator dump; adb keyevents as
  fallback). Only if kana appears does recording start. Task is
  `ja-tap-candidate` when the 日本 candidate is visible in the dump,
  otherwise `ja-confirm-then-submit` (Space, Enter, Enter).
- `finalize.mjs` rejects the trace unless composition events and 日本 are
  present and the trace is not synthetic; it rewrites provenance/id/metadata
  to measured emulator values and validates against the schema rules.
- Every run (success or failure) publishes logs, screenshots, uiautomator
  dumps and any trace JSON to the orphan branch `record-output-android`
  under `out/`, plus a workflow artifact. A successful trace is promoted to
  `traces/emulator/` on `record-android` after local `npm test` /
  `npm run validate`.

## Status

- 2026-12-21: pipeline created; first runs in progress (see
  `record-output-android` branch `out/summary.txt` for the latest attempt).

- 2026-12-21: **working.** Run 50805595746 produced
  `traces/emulator/emulator-chrome-113-android-14-gboard-ja-confirm-then-submit.json`
  (73 events, compositionstart/update/end, final value `日本\n`).
  Environment: Android 14 google_apis_playstore x86_64 emulator (pixel_6
  profile), Chrome 113.0.5672.136, Gboard 12.4 Japanese QWERTY.
  Input was adb taps on the on-screen Gboard keys (n/i/h/o/n, 変換, Enter,
  Enter); CDP only set fields, clicked Start/Stop and read `#out`/values.
  Candidate-bar nodes do not appear in uiautomator dumps, so the task is
  `ja-confirm-then-submit`, not `ja-tap-candidate`.
- Key lessons: CDP socket only answers while Chrome is foreground; a real
  tap on the field is needed to raise the keyboard reliably; Japanese
  QWERTY row 1 has 10 keys (a–l, ー) so `h` is at x=0.55 of screen width;
  the 変換 key is at x=0.45; removing English in Gboard language settings
  makes Japanese the default; Chrome occasionally backgrounds mid-run, so
  the script checks foreground and relaunches. Runs are still somewhat
  flaky (emulator/Chrome instability) — a failed run publishes full logs,
  dumps and screenshots to `record-output-android` for diagnosis.
