; OS-level key input for IME recording (AutoHotkey v1).
; Usage: AutoHotkeyU64.exe send-keys.ahk <exe-name> <log-file> <token>...
; Tokens: VK_F3 VK_F4 ALT_BACKQUOTE WIN_SPACE CTRL_SPACE IME_ON IME_OFF
;         TYPE:<ascii> KEY:<name> SLEEP:<ms>
; No composition is synthesized here: keys go through SendInput and the
; real Microsoft IME, exactly like a physical keyboard.
#NoEnv
#SingleInstance Force
#WinActivateForce
SetBatchLines, -1
SendMode, Input

exeName := A_Args[1]
logFile := A_Args[2]

Log(msg) {
    global logFile
    FileAppend, % A_Now " " msg "`n", %logFile%
}

; Pick the visible top-level browser window (Chrome/Edge also own hidden
; helper windows under the same exe name).
hwnd := 0
WinGet, idList, List, ahk_exe %exeName%
Loop, %idList% {
    thisId := idList%A_Index%
    WinGet, style, Style, ahk_id %thisId%
    WinGetTitle, thisTitle, ahk_id %thisId%
    WinGetClass, thisClass, ahk_id %thisId%
    Log("candidate hwnd=" thisId " class=" thisClass " style="
        . Format("{:08X}", style) " title=" thisTitle)
    if ((style & 0x10000000) and thisTitle != "") {
        hwnd := thisId
        break
    }
}
if (!hwnd)
    hwnd := WinExist("ahk_exe " exeName)
if (!hwnd) {
    Log("ERROR window not found for " exeName)
    ExitApp, 2
}
WinActivate, ahk_id %hwnd%
WinWaitActive, ahk_id %hwnd%,, 5
if (ErrorLevel)
    Log("WARN WinWaitActive timed out")
DllCall("BringWindowToTop", "Ptr", hwnd)
DllCall("SetForegroundWindow", "Ptr", hwnd)
Sleep, 400

LogState(label) {
    global hwnd
    threadId := DllCall("GetWindowThreadProcessId", "Ptr", hwnd, "Ptr", 0, "UInt")
    hkl := DllCall("GetKeyboardLayout", "UInt", threadId, "Ptr")
    imeWnd := DllCall("imm32\ImmGetDefaultIMEWnd", "Ptr", hwnd, "Ptr")
    openStatus := "?"
    if (imeWnd) {
        ; WM_IME_CONTROL (0x283), IMC_GETOPENSTATUS (0x005)
        SendMessage, 0x283, 0x005, 0,, ahk_id %imeWnd%
        openStatus := ErrorLevel
    }
    WinGetTitle, title, ahk_id %hwnd%
    WinGet, activeExe, ProcessName, A
    Log(label " activeExe=" activeExe " hkl=" Format("{:08X}", hkl)
        . " imeWnd=" imeWnd " imeOpen=" openStatus " title=" title)
}

LogState("before")

Loop, % A_Args.Length() - 2 {
    token := A_Args[A_Index + 2]
    Log("token " token)
    if (token = "VK_F3") {
        SendInput, {vkF3sc029}
    } else if (token = "VK_F4") {
        SendInput, {vkF4sc029}
    } else if (token = "VK_HANGUL") {
        SendInput, {vk15}
    } else if (token = "ALT_BACKQUOTE") {
        SendInput, !``
    } else if (token = "WIN_SPACE") {
        SendInput, #{Space}
    } else if (token = "CTRL_SPACE") {
        SendInput, ^{Space}
    } else if (token = "IME_ON" or token = "IME_OFF") {
        imeWnd := DllCall("imm32\ImmGetDefaultIMEWnd", "Ptr", hwnd, "Ptr")
        if (imeWnd) {
            ; WM_IME_CONTROL (0x283), IMC_SETOPENSTATUS (0x006)
            onOff := (token = "IME_ON") ? 1 : 0
            SendMessage, 0x283, 0x006, %onOff%,, ahk_id %imeWnd%
            Log(token " SendMessage result=" ErrorLevel)
        } else {
            Log(token " ERROR no default IME window")
        }
    } else if (SubStr(token, 1, 6) = "CLICK:") {
        coords := StrSplit(SubStr(token, 7), ",")
        MouseMove, % coords[1], % coords[2], 5
        Sleep, 200
        Click
        Sleep, 300
    } else if (SubStr(token, 1, 5) = "TYPE:") {
        text := SubStr(token, 6)
        Loop, Parse, text
        {
            SendInput, %A_LoopField%
            Sleep, 170
        }
    } else if (SubStr(token, 1, 4) = "KEY:") {
        key := SubStr(token, 5)
        SendInput, {%key%}
    } else if (SubStr(token, 1, 6) = "SLEEP:") {
        Sleep, % SubStr(token, 7)
    } else {
        Log("WARN unknown token " token)
    }
    Sleep, 250
}

LogState("after")
ExitApp, 0
