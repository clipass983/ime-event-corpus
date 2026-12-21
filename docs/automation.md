# Automated recording in virtual environments

Device traces (`traces/device/`) are contributed by people on real
hardware. In addition, the same capture page is recorded automatically
in virtual environments, through the **real IME** of each platform:
keystrokes are injected at OS level (xdotool, AutoHotkey SendInput,
AppleScript keystroke, adb taps, simulator taps), never synthesized as
DOM composition events. CDP/WebDriver/WebInspector are used only to set
the environment fields, press Start/Stop, and read the resulting JSON.

The capture page generates `provenance: "device"`; the recording
scripts rewrite `provenance` and the id prefix to `vm`, `emulator`, or
`simulator`, and traces are stored in the matching `traces/<provenance>/`
directory. Ids are deterministic slugs (no random suffix), so
re-recording the same environment overwrites the same file. A recording
without composition events or without the converted text (e.g. 日本)
is treated as a failure and is not saved.

## Status (2026-12-21)

| Environment | Workflow | Result |
|---|---|---|
| Linux, Chrome 159, fcitx5-mozc (ja) | record-linux | ✅ 42 events, にほん→日本 |
| Linux, Chrome 159, fcitx5-hangul (ko) | record-linux | ✅ 31 events, gks→한 |
| Linux, Chrome 159, fcitx5-pinyin (zh) | record-linux | ✅ 38 events, nihao→你好 |
| Linux, Firefox 162, fcitx5-mozc/hangul/pinyin | record-linux | ✅ 43/31/39 events |
| Windows Server 2025, Chrome 159, Microsoft IME (ja) | record-windows | ✅ 48 events, にほん→日本 |
| Windows Server 2025, Edge 159, Microsoft IME (ja) | record-windows | ✅ 48 events |
| Windows Server 2025, Chrome/Edge 159, Microsoft Korean IME (ko) | record-windows | ✅ 32 events each, 한 |
| Windows, Microsoft Pinyin (zh) | record-windows | ❌ probe converts 你好, but the recorded run lost focus between phases and ended as `ni'hao`; not saved. Fix candidate: single AutoHotkey phase for zh |
| macOS 26.7.3, Chrome 159, Kotoeri (ja) | record-macos | ✅ 43 events, live conversion to 日本 |
| macOS, Safari 27.2, Kotoeri (ja) | record-macos | ❌ safaridriver WebDriver and AppleScript `do JavaScript` both wedge; no read-back path |
| Android 14 emulator, Chrome 113, Gboard Japanese QWERTY (ja) | record-android | ✅ 73 events, にほん→日本 |
| iOS 26.5 Simulator, Safari 26.5, iOS Keyboard kana flick (ja) | record-ios | ✅ 30 events, にほん→日本 tap |

Per-environment details, procedures, and failure notes live in
`scripts/record/<env>/STATUS.md` (Windows: `STATUS.md` next to its
scripts).

## Windows VM vs. real device

The Windows VM trace (Chrome 159 / Windows Server 2025 / Microsoft IME,
48 events) was compared with the device trace (Chrome 159 / Windows 11 /
Microsoft IME, 56 events). The core order is identical: keydown
(Process/229) → compositionstart/update → beforeinput → input per key,
Space conversion, Enter confirm (compositionend with
`isTrusted: false` in both), then a plain Enter. Differences: the
device trace starts with a Hankaku keyup (IME toggle during recording;
the VM enables IME before recording) and the physical keyboard emits an
extra keyup per key during composition (Process/229 plus the real key),
which SendInput does not. Chrome VM and Edge VM type sequences are
identical to each other.

## How re-recording works

Each environment has a manually dispatched workflow
(`.github/workflows/record-<env>.yml`, `workflow_dispatch`). It uploads
the traces, screenshots, and logs as an artifact and also force-pushes
them to an orphan `record-output-<env>` branch under `out/`, because
artifacts and logs are not downloadable without authentication. That
branch is transport only: traces are verified (`npm run validate`,
`npm test`, composition + converted text present) before being
committed to `traces/` on `main`. Workflows never commit to `main`.

Known weaknesses: Android emulator recording is intermittently flaky
(emulator/Chrome backgrounding; the output branch keeps the evidence
for a re-run), its Chrome 113 is the API 34 image's bundled version,
and simulator/emulator event timestamps include automation waits —
event order and payloads are the real keyboard's, timings are not
human.
