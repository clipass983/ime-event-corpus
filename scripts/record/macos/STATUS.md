# macOS VM recording — status

Goal: capture a real Kotoeri (macOS Japanese input) IME trace on a
GitHub Actions `macos-latest` VM for task `ja-confirm-then-submit`
(にほん → convert → Enter to confirm → Enter again), with provenance `vm`.

## How it works

- `.github/workflows/record-macos.yml` runs on `workflow_dispatch` and on
  pushes to branch `record-macos` touching the workflow or this directory.
- `record.mjs` (Node 22, no dependencies) drives Chrome via CDP and Safari
  via `safaridriver` WebDriver **only** to set form fields, click
  Start/Stop, read `#out`/`#box`, and take screenshots.
- Keystrokes are OS-level only — AppleScript System Events `keystroke`,
  `cliclick`, or Quartz `CGEventPost` (`cgevent.py`) — so they pass through
  the real Kotoeri input method. No `Input.imeSetComposition`, no JS
  synthetic composition events.
- Japanese input source is enabled/selected via Carbon TIS
  (`tis.py`: `TISEnableInputSource` + `TISSelectInputSource` for
  `com.apple.inputmethod.Kotoeri.RomajiTyping.Japanese`), with
  `defaults write com.apple.HIToolbox` as a fallback, plus かな-key and
  Ctrl+Space switch strategies.
- Typing adapts to live conversion: after typing `nihonn` the script reads
  `#box`; it presses Space only while the value is still kana, until it
  shows 日本, then Enter (confirm) and Enter again.
- A trace is kept only if it contains composition events and 日本 and is
  not synthetic. Provenance is rewritten `device` → `vm` and the id is a
  deterministic slug, e.g.
  `vm-chrome-<major>-macos-<version>-kotoeri-ja-confirm-then-submit`.
- Results (traces, logs, screenshots, diagnostics, `summary.json`) are
  uploaded as an artifact and force-pushed to the orphan branch
  `record-output-macos` under `out/`, success or failure.
- Typing methods are probed first on a plain input; if none work, the
  script attempts to grant Accessibility via direct TCC.db inserts
  (possible when SIP is disabled on the runner) and re-probes.

## Status

- 2026-12-21: first implementation pushed to `record-macos`; awaiting
  first Actions run results.
