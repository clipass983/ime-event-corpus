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

- Run 1 (2026-12-21, macOS 26.7.3, Chrome 159, Safari 27.2): all four
  OS-level typing methods work with no TCC grant (probe x/y/z/q), but
  `TISSelectInputSource` from a CLI process did not switch Chrome's
  input source (typed `nihonn` in ASCII), the HIToolbox entry used the
  wrong bundle/mode, and Safari WebDriver did not load the `file://`
  capture page. No trace saved.
- Run 2 changes: correct HIToolbox entry
  (`com.apple.inputmethod.Kotoeri.RomajiTyping` +
  `com.apple.inputmethod.Japanese`), probe switch strategies on a plain
  input (TIS, AppleSelectedInputSources, かな key, Ctrl+Space with
  symbolic hotkeys enabled, fn key, `macism`, a self-activating GUI app
  calling TISSelect, menu-bar click), use whichever yields kana, and
  serve the capture page over localhost http for Safari.
- Run 2: all 8 switch strategies failed; `TISSelectInputSource`
  returned -50 (paramErr) even from a self-activating GUI app, current
  source stayed U.S. Root cause candidate: the parent input method
  `com.apple.inputmethod.Kotoeri.RomajiTyping` was `enabled=false`
  (only the mode entry had been added to HIToolbox). Also `brew install
  cliclick macism` failed as a whole (no macism formula), so cliclick
  was missing; Safari page loaded over http but keystrokes did not
  reach it. Run 3: add parent HIToolbox entry + `TISEnableInputSource`
  on the parent before selecting the mode, scan all menu-bar items,
  split brew installs, add Safari frontmost/window diagnostics.
- Run 3: parent entry fixed selection (`selectStatus=0`, current =
  Kotoeri RomajiTyping.Japanese) but Chrome still typed ASCII, and
  Safari never became frontmost (Chrome stayed front). Run 4:
  experiments to isolate (TextEdit probe, かな key, Ctrl+Space cycle
  with hotkeys enabled, Chrome restart after enable+select, Control
  Center menu dump); record in whatever state first yields kana
  without re-switching; quit Chrome before Safari and force Safari
  frontmost.
- Run 4: record step hung >11 min (TextEdit experiment is slow, ~68 s
  in run 5; fetches had no timeout). Cancelled by pushing timeouts.
- Run 5: **Chrome trace recorded** —
  `traces/vm/vm-chrome-159-macos-26-7-3-kotoeri-ja-confirm-then-submit.json`
  (43 events, macOS 26.7.3, Chrome 159, live conversion
  にほn → 日本, Enter confirms, Enter again; `npm run validate` and
  `npm test` pass). Working recipe: add parent + mode HIToolbox
  entries, `TISEnableInputSource` parent+mode, `TISSelectInputSource`
  mode, then press the かな key (key code 104) with Chrome frontmost —
  probe then types あ. Typing methods all work without a TCC grant
  (osascript/cliclick/CGEventPost HID+session).
- Safari in run 5: quitting Chrome made Safari frontmost, but
  WebDriver JS execution wedged (30 s timeout) after activation.
  Run 6: focus via JS before activation, 60 s WebDriver timeout,
  tolerant box reads (blind Enter/Enter fallback; trace still only
  kept if it contains composition events and 日本), and the かな-key
  experiment moved before the slow TextEdit one.
- Run 6: Chrome trace reproduced (43 events; this time kana-key alone
  was not enough, Ctrl+Space cycle after the TextEdit experiment
  yielded あ — the experiment sequence as a whole is the recipe).
  Safari WebDriver wedged on every JS/screenshot call after typing
  (60 s timeouts ate the 10 min step budget, no summary.json).
  Run 7: Safari box reads / Stop / #out via AppleScript
  `do JavaScript` (AllowJavaScriptFromAppleEvents enabled), WebDriver
  only for navigation/fields/Start, 20 s timeouts, no Safari
  screenshots.
- Run 7: Chrome reproduced again (ctrl-space-cycle recipe). Safari
  WebDriver navigate itself timed out (20 s). Run 8: Safari driven
  entirely by AppleScript (`open -a Safari <localhost url>` +
  `do JavaScript` for fields/Start/focus/read/Stop), strategies
  tis-kana then Ctrl+Space cycle.
- Run 8: Chrome reproduced a 4th time. Safari AppleScript
  `do JavaScript` also wedges (20 s timeout, exit 1, no stderr) on
  this VM, as did safaridriver WebDriver navigate/JS in runs 1-7.
  Safari trace not obtained; Chrome trace is committed and the
  workflow reproduces it. Further Safari work would need a different
  read-back channel than WebDriver/AppleScript JS.
