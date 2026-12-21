# Windows VM recording status

Workflow: `.github/workflows/record-windows.yml` (windows-latest,
workflow_dispatch). Scripts in this directory. Results are uploaded as
an artifact and force-pushed to `record-output-windows` (`out/`) as
transport; verified traces are committed to `traces/vm/` manually.

## Success (2026-12-21)

Measured environment: Windows Server 2025 Datacenter (GitHub Actions VM,
build 26100), Chrome 159 / Edge 159, Microsoft IME, AutoHotkey SendInput
keystrokes through the real IME; CDP only for fields, Start/Stop, and
reading `#out`.

| Trace | Events | Result |
|---|---|---|
| vm-chrome-159-windows-server-2025-microsoft-ime-ja-confirm-then-submit | 48 | 日本 + newline |
| vm-edge-159-windows-server-2025-microsoft-ime-ja-confirm-then-submit | 48 | 日本 + newline |
| vm-chrome-159-windows-server-2025-microsoft-ime-ko-select-then-submit | 32 | 한 + space + newline |
| vm-edge-159-windows-server-2025-microsoft-ime-ko-select-then-submit | 32 | 한 + space + newline |

Key finding: the windows-latest image already has the Microsoft IME TIP
registered, so no language pack install is needed —
`Set-WinUserLanguageList` (ja first) +
`Set-WinDefaultInputMethodOverride` (0411:{03B5835F-…}{A76C93D9-…},
read back from the registered tip) + Hankaku/Zenkaku key (vkF3sc029)
enables the real MS IME in ~10 seconds. Fallbacks (FOD,
Install-Language) remain for images without the TIP. Korean uses the
Hangul key (vk15) to turn the IME on.

## VM vs. device event order (ja, Chrome 159)

Core order identical to the Windows 11 device trace (56 events):
keydown (Process/229) → compositionstart/update → beforeinput → input;
Space conversion; Enter confirm ending in compositionend
(`isTrusted: false` in both); plain second Enter. Differences (48 vs
56): no Hankaku keyup at the start (IME enabled before recording), and
SendInput emits only the Process keyup during composition where the
physical keyboard also emits the real key's keyup. Chrome VM and Edge
VM type sequences are identical.

## Failures

- Chinese (Microsoft Pinyin): probe converts 你好 and persists, but the
  recorded run lost focus between AutoHotkey phases
  (blur → compositionend → focus) and ended as `ni'hao`; rejected by
  the success check and not saved. `RECORD_LANGS` is therefore
  `"ja ko"`. Fix candidate: one AutoHotkey phase for zh.
- `WM_IME_CONTROL` (IMC_SETOPENSTATUS) SendMessage fails; vkF3 toggle
  is used instead.
- Win+Space switches the input language itself to en and breaks later
  probes; it is only a last-resort strategy.
- First run: Install-Language took ~29 minutes and keystrokes landed
  in the omnibox (IME itself worked — にほん in the address bar).
  Fixed by the TIP shortcut and clicking the textarea with a real
  mouse click before typing.

Actions runs: 4 (2 failures above, then ja success, then ja+ko success
with zh rejected).
