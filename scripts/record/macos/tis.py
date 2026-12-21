#!/usr/bin/env python3
"""Enumerate / enable / select macOS input sources via Carbon TIS (ctypes).

Usage:
  tis.py list            -> JSON list of all installed input sources
  tis.py current         -> JSON of current keyboard input source
  tis.py select-japanese -> enable + select Kotoeri RomajiTyping Japanese,
                            print JSON describing what happened
No synthetic text injection here; this only switches the real input source.
"""
import ctypes
import json
import sys

Carbon = ctypes.CDLL("/System/Library/Frameworks/Carbon.framework/Carbon")
CF = ctypes.CDLL("/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation")

CF.CFArrayGetCount.argtypes = [ctypes.c_void_p]
CF.CFArrayGetCount.restype = ctypes.c_long
CF.CFArrayGetValueAtIndex.argtypes = [ctypes.c_void_p, ctypes.c_long]
CF.CFArrayGetValueAtIndex.restype = ctypes.c_void_p
CF.CFStringGetLength.argtypes = [ctypes.c_void_p]
CF.CFStringGetLength.restype = ctypes.c_long
CF.CFStringGetCString.argtypes = [ctypes.c_void_p, ctypes.c_char_p, ctypes.c_long, ctypes.c_uint32]
CF.CFStringGetCString.restype = ctypes.c_bool
CF.CFBooleanGetValue.argtypes = [ctypes.c_void_p]
CF.CFBooleanGetValue.restype = ctypes.c_bool
CF.CFRelease.argtypes = [ctypes.c_void_p]
CF.CFGetTypeID.argtypes = [ctypes.c_void_p]
CF.CFGetTypeID.restype = ctypes.c_ulong
CF.CFStringGetTypeID.restype = ctypes.c_ulong
CF.CFBooleanGetTypeID.restype = ctypes.c_ulong

Carbon.TISCreateInputSourceList.argtypes = [ctypes.c_void_p, ctypes.c_bool]
Carbon.TISCreateInputSourceList.restype = ctypes.c_void_p
Carbon.TISGetInputSourceProperty.argtypes = [ctypes.c_void_p, ctypes.c_void_p]
Carbon.TISGetInputSourceProperty.restype = ctypes.c_void_p
Carbon.TISEnableInputSource.argtypes = [ctypes.c_void_p]
Carbon.TISEnableInputSource.restype = ctypes.c_int32
Carbon.TISSelectInputSource.argtypes = [ctypes.c_void_p]
Carbon.TISSelectInputSource.restype = ctypes.c_int32
Carbon.TISCopyCurrentKeyboardInputSource.argtypes = []
Carbon.TISCopyCurrentKeyboardInputSource.restype = ctypes.c_void_p


def const(name):
    return ctypes.c_void_p.in_dll(Carbon, name).value


PROP_ID = const("kTISPropertyInputSourceID")
PROP_NAME = const("kTISPropertyLocalizedName")
PROP_ENABLED = const("kTISPropertyInputSourceIsEnabled")
PROP_SELECTABLE = const("kTISPropertyInputSourceIsSelectCapable")
PROP_CATEGORY = const("kTISPropertyInputSourceCategory")
PROP_MODE = const("kTISPropertyInputModeID")
PROP_BUNDLE = const("kTISPropertyBundleID")


def cfstr(ptr):
    if not ptr:
        return None
    if CF.CFGetTypeID(ptr) == CF.CFBooleanGetTypeID():
        return bool(CF.CFBooleanGetValue(ptr))
    if CF.CFGetTypeID(ptr) != CF.CFStringGetTypeID():
        return f"<typeid {CF.CFGetTypeID(ptr)}>"
    length = CF.CFStringGetLength(ptr)
    buf = ctypes.create_string_buffer(length * 4 + 16)
    if CF.CFStringGetCString(ptr, buf, len(buf), 0x08000100):  # UTF-8
        return buf.value.decode("utf-8", "replace")
    return None


def describe(source):
    return {
        "id": cfstr(Carbon.TISGetInputSourceProperty(source, PROP_ID)),
        "name": cfstr(Carbon.TISGetInputSourceProperty(source, PROP_NAME)),
        "enabled": cfstr(Carbon.TISGetInputSourceProperty(source, PROP_ENABLED)),
        "selectable": cfstr(Carbon.TISGetInputSourceProperty(source, PROP_SELECTABLE)),
        "category": cfstr(Carbon.TISGetInputSourceProperty(source, PROP_CATEGORY)),
        "mode": cfstr(Carbon.TISGetInputSourceProperty(source, PROP_MODE)),
        "bundle": cfstr(Carbon.TISGetInputSourceProperty(source, PROP_BUNDLE)),
    }


def all_sources():
    arr = Carbon.TISCreateInputSourceList(None, True)
    if not arr:
        return [], None
    out = []
    for i in range(CF.CFArrayGetCount(arr)):
        src = CF.CFArrayGetValueAtIndex(arr, i)
        out.append((src, describe(src)))
    return out, arr


def main():
    cmd = sys.argv[1] if len(sys.argv) > 1 else "list"
    if cmd == "list":
        sources, arr = all_sources()
        print(json.dumps([d for _, d in sources], ensure_ascii=False, indent=1))
        if arr:
            CF.CFRelease(arr)
    elif cmd == "current":
        src = Carbon.TISCopyCurrentKeyboardInputSource()
        print(json.dumps(describe(src) if src else None, ensure_ascii=False))
        if src:
            CF.CFRelease(src)
    elif cmd == "select-japanese":
        sources, arr = all_sources()
        candidates = [
            (src, d) for src, d in sources
            if d["id"] and "Kotoeri" in d["id"] and d["selectable"]
        ]
        # Prefer RomajiTyping Japanese, then any Japanese mode, then any Kotoeri.
        def rank(d):
            sid = d["id"]
            if sid == "com.apple.inputmethod.Kotoeri.RomajiTyping.Japanese":
                return 0
            if "RomajiTyping" in sid and sid.endswith("Japanese"):
                return 1
            if sid.endswith("Japanese"):
                return 2
            return 3
        candidates.sort(key=lambda sd: rank(sd[1]))
        result = {"candidates": [d for _, d in candidates]}
        if not candidates:
            result["error"] = "no selectable Kotoeri source found"
            print(json.dumps(result, ensure_ascii=False))
            return 2
        src, desc = candidates[0]
        result = {"candidateIds": [d["id"] for _, d in candidates],
                  "chosenId": desc["id"], "chosenEnabled": desc["enabled"]}
        # The parent input method (e.g. ...Kotoeri.RomajiTyping) is a
        # separate, non-selectable source; selecting a mode returns -50
        # (paramErr) while the parent is disabled. Enable it first.
        for psrc, pdesc in sources:
            if pdesc["id"] == desc["bundle"]:
                result["parentId"] = pdesc["id"]
                result["parentEnabledBefore"] = pdesc["enabled"]
                result["parentEnableStatus"] = Carbon.TISEnableInputSource(psrc)
                result["parentEnabledAfter"] = describe(psrc)["enabled"]
        result["enableStatus"] = Carbon.TISEnableInputSource(src)
        result["selectStatus"] = Carbon.TISSelectInputSource(src)
        cur = Carbon.TISCopyCurrentKeyboardInputSource()
        result["currentAfterId"] = describe(cur)["id"] if cur else None
        if cur:
            CF.CFRelease(cur)
        print(json.dumps(result, ensure_ascii=False))
        if arr:
            CF.CFRelease(arr)
        return 0 if result["selectStatus"] == 0 else 3
    elif cmd == "select" and len(sys.argv) > 2:
        target = sys.argv[2]
        sources, arr = all_sources()
        result = {"target": target, "found": False}
        for src, desc in sources:
            if desc["id"] == target:
                result["found"] = True
                result["enabledBefore"] = desc["enabled"]
                result["enableStatus"] = Carbon.TISEnableInputSource(src)
                result["selectStatus"] = Carbon.TISSelectInputSource(src)
                break
        cur = Carbon.TISCopyCurrentKeyboardInputSource()
        result["currentAfterId"] = describe(cur)["id"] if cur else None
        if cur:
            CF.CFRelease(cur)
        print(json.dumps(result, ensure_ascii=False))
        if arr:
            CF.CFRelease(arr)
        return 0 if result.get("selectStatus") == 0 else 3
    else:
        print(f"unknown command {cmd}", file=sys.stderr)
        return 64
    return 0


if __name__ == "__main__":
    sys.exit(main())
