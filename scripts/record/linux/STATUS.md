# Linux VM recording — status

Automated recording of `provenance: "vm"` traces on GitHub Actions
(`ubuntu-latest`) with a real fcitx5 stack. Keystrokes are OS-level X11
input via xdotool, so they pass through the actual IME (mozc / hangul /
pinyin). CDP (Chrome) and WebDriver/geckodriver (Firefox) are used only
to fill metadata fields, click Start/Stop, read `#out`, and screenshot.
No `Input.imeSetComposition`, no synthetic composition injection.

## How it works

- Workflow: `.github/workflows/record-linux.yml`
  (`workflow_dispatch`, or push to `record-linux` touching the workflow or
  `scripts/record/linux/**`). `permissions: contents: write`.
- `run.sh`: Xvfb `:99` + dbus + openbox, writes an fcitx5 profile
  (keyboard-us, mozc, hangul, pinyin), exports `GTK_IM_MODULE=fcitx`,
  `QT_IM_MODULE=fcitx`, `XMODIFIERS=@im=fcitx`, starts fcitx5.
- `record.mjs` (Node 22, no dependencies, global WebSocket/fetch):
  per combo — select IM with `fcitx5-remote -s <im>` + `-o`, fill capture
  fields, click Start, activate the browser window and click the textarea
  via xdotool, type the task keys with xdotool, click Stop, read `#out`,
  rewrite `provenance` to `vm` and `id` to the deterministic
  `vm-<browser>-<os>-<ime>-<task>` slug (no random suffix, re-recording
  overwrites). A combo only succeeds if composition events exist and the
  converted text (日本 / 한 / 你好) appears in the trace; otherwise nothing
  is saved for that combo.
- Environment metadata is measured on the runner (OS release, Chrome /
  Firefox major version, fcitx5 version), e.g.
  `os: "Ubuntu 24.04 (GitHub Actions VM)"`, `ime: "fcitx5-mozc"`,
  `device: "GitHub Actions ubuntu-latest VM"`,
  `keyboard: "virtual (xdotool)"`.
- Output: workflow artifact plus a force-push of `out/` (trace JSON,
  page + desktop screenshots, logs, `status.txt`) to the orphan
  `record-output-linux` branch. That branch is transport only (artifacts
  and logs are not readable unauthenticated); it is never merged.
  Successful traces are reviewed, validated (`npm run validate`,
  `npm test`), and committed to `traces/vm/` by hand on `record-linux`.

## Combos attempted

| Browser | Language | IME | Task | Keys (xdotool) |
|---|---|---|---|---|
| Chrome | ja | fcitx5-mozc | ja-confirm-then-submit | `nihon` Space Return Return |
| Chrome | ko | fcitx5-hangul | ko-select-then-submit | `gks` Space Return |
| Chrome | zh-Hans | fcitx5-pinyin | zh-candidate-select | `nihao` Space Return |
| Firefox | ja | fcitx5-mozc | ja-confirm-then-submit | `nihon` Space Return Return |
| Firefox | ko | fcitx5-hangul | ko-select-then-submit | `gks` Space Return |
| Firefox | zh-Hans | fcitx5-pinyin | zh-candidate-select | `nihao` Space Return |

## Status

All six combos succeeded on the first run (2026-12-21, run 50793484700;
Ubuntu 26.04 runner, Chrome 159.0.8154.58, Firefox 162.0.1, fcitx5 5.1.19).
Traces committed under `traces/vm/`:

| Trace | Events | Converted |
|---|---|---|
| `vm-chrome-159-ubuntu-26-04-github-actions-vm-fcitx5-mozc-ja-confirm-then-submit` | 42 | にほん → 日本 |
| `vm-chrome-159-ubuntu-26-04-github-actions-vm-fcitx5-hangul-ko-select-then-submit` | 31 | gks → 한 |
| `vm-chrome-159-ubuntu-26-04-github-actions-vm-fcitx5-pinyin-zh-candidate-select` | 38 | nihao → 你好 |
| `vm-firefox-162-ubuntu-26-04-github-actions-vm-fcitx5-mozc-ja-confirm-then-submit` | 43 | にほん → 日本 |
| `vm-firefox-162-ubuntu-26-04-github-actions-vm-fcitx5-hangul-ko-select-then-submit` | 31 | gks → 한 |
| `vm-firefox-162-ubuntu-26-04-github-actions-vm-fcitx5-pinyin-zh-candidate-select` | 39 | nihao → 你好 |

Notes from the traces: the confirming Enter in the Japanese task arrives
as `key: "Process", keyCode: 229, isComposing: true`; only the second
Enter is a plain `Enter` (13, not composing). Chrome marks
`compositionend` `isTrusted: false` even for this real IME input (the
capture page already exempts it); Firefox events are all trusted.
No failures so far; nothing was dropped.
