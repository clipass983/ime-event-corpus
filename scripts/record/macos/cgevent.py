#!/usr/bin/env python3
"""Post real OS-level keyboard events via Quartz CGEventPost (ctypes).

Usage: cgevent.py [--tap hid|session|annotated] key [key ...]
Keys: single letters, space, return, esc, kana (かな), eisu (英数),
      ctrl-space, tab, delete.
These are hardware-style key events delivered through the window server,
so the active input method (Kotoeri) processes them like physical typing.
"""
import ctypes
import sys
import time

AS = ctypes.CDLL(
    "/System/Library/Frameworks/ApplicationServices.framework/ApplicationServices")
CF = ctypes.CDLL("/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation")

AS.CGEventCreateKeyboardEvent.argtypes = [ctypes.c_void_p, ctypes.c_uint16, ctypes.c_bool]
AS.CGEventCreateKeyboardEvent.restype = ctypes.c_void_p
AS.CGEventPost.argtypes = [ctypes.c_uint32, ctypes.c_void_p]
AS.CGEventSetFlags.argtypes = [ctypes.c_void_p, ctypes.c_uint64]
AS.AXIsProcessTrusted.argtypes = []
AS.AXIsProcessTrusted.restype = ctypes.c_bool
CF.CFRelease.argtypes = [ctypes.c_void_p]

KEYCODES = {
    "a": 0, "s": 1, "d": 2, "f": 3, "h": 4, "g": 5, "z": 6, "x": 7, "c": 8,
    "v": 9, "b": 11, "q": 12, "w": 13, "e": 14, "r": 15, "y": 16, "t": 17,
    "o": 31, "u": 32, "i": 34, "p": 35, "return": 36, "enter": 36, "l": 37,
    "j": 38, "k": 40, "n": 45, "m": 46, "tab": 48, "space": 49,
    "delete": 51, "esc": 53, "escape": 53, "eisu": 102, "kana": 104,
    "ctrl": 59,
}
TAPS = {"hid": 0, "session": 1, "annotated": 2}
FLAG_CONTROL = 0x00040000  # kCGEventFlagMaskControl


def post(tap, code, down, flags=0):
    ev = AS.CGEventCreateKeyboardEvent(None, code, down)
    if not ev:
        raise RuntimeError("CGEventCreateKeyboardEvent returned NULL")
    if flags:
        AS.CGEventSetFlags(ev, flags)
    AS.CGEventPost(tap, ev)
    CF.CFRelease(ev)


def main():
    args = sys.argv[1:]
    tap = TAPS["hid"]
    if args and args[0] == "--tap":
        tap = TAPS[args[1]]
        args = args[2:]
    if args and args[0] == "--check":
        print(f"AXIsProcessTrusted={AS.AXIsProcessTrusted()}")
        return 0
    for key in args:
        if key == "ctrl-space":
            post(tap, KEYCODES["ctrl"], True, FLAG_CONTROL)
            time.sleep(0.05)
            post(tap, KEYCODES["space"], True, FLAG_CONTROL)
            time.sleep(0.05)
            post(tap, KEYCODES["space"], False, FLAG_CONTROL)
            time.sleep(0.05)
            post(tap, KEYCODES["ctrl"], False, 0)
        else:
            code = KEYCODES[key.lower()]
            post(tap, code, True)
            time.sleep(0.05)
            post(tap, code, False)
        time.sleep(0.12)
    return 0


if __name__ == "__main__":
    sys.exit(main())
