# Windows VM recording

Records `traces/vm/` traces on a GitHub Actions `windows-latest` VM through
the real Microsoft IME. See `STATUS.md` for the current state and the
comparison against the real-device trace.

- `.github/workflows/record-windows.yml` — runs on `workflow_dispatch` and
  on pushes to `record-windows` touching the workflow or this directory.
  Results (trace JSON, screenshots, logs, IME state) go to an artifact and
  are mirrored to the `record-output-windows` branch under `out/`, because
  artifacts/logs require authentication to read.
- `setup-ime.ps1` — installs the language (Install-Language, falling back to
  `Language.Basic`/`Language.IME` Features on Demand), puts it first in
  `Set-WinUserLanguageList`, sets `Set-WinDefaultInputMethodOverride` to the
  registered Microsoft IME InputTip, restarts ctfmon, and writes measured
  OS facts to `out/env.json`.
- `get-autohotkey.ps1` — portable AutoHotkey v1 (no admin install).
- `record.mjs` — launches headed Chrome/Edge with a CDP port, probes IME
  toggle strategies on a throwaway textarea until romaji composes into
  kana, then records the task on `capture/index.html`. CDP is used only for
  fields, Start/Stop, `#out` and page screenshots — never for composition
  or key injection.
- `send-keys.ahk` — OS-level keystrokes via SendInput (the real IME
  processes them), plus IME open-status / keyboard-layout logging.
- `screenshot.ps1` — full-desktop screenshot (shows the IME candidate
  window, which a page screenshot cannot).

A recording only counts as success when composition events and the expected
converted text (e.g. 日本) are actually present; anything else is kept as
diagnostics in `out/` and not saved as a trace. Trace ids are deterministic:
`vm-<browser>-<major>-<os-slug>-microsoft-ime-<task>`.
