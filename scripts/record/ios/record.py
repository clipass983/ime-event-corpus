#!/usr/bin/env python3
"""Record a ja-tap-candidate IME trace on the iOS Simulator.

Input path (the part that matters): real taps / flick swipes are sent to the
simulator screen with AXe (HID), so text goes through the genuine iOS
Japanese on-screen keyboard into Safari. No JS synthetic events, no
WebDriver value injection. JavaScript is never evaluated in the page at all:
fields are pre-filled by the capture page itself (simulator locale = ja),
Start/Stop/Copy are tapped on screen, and the resulting JSON is read back
from the simulator pasteboard (Copy JSON button) or the Safari download.

A calibration page (plain textarea) is used first to verify the flick
gestures produce にほん and that the 日本 candidate appears, so the actual
recording is a single clean run.
"""
import json
import os
import re
import shutil
import subprocess
import sys
import threading
import time
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
OUT = Path(os.environ.get("OUT_DIR", ROOT / "out")).resolve()
OUT.mkdir(parents=True, exist_ok=True)
LOG = open(OUT / "log.txt", "a", encoding="utf-8")
RESULT = {"success": False, "stage": "init", "notes": []}


def log(*args):
    msg = " ".join(str(a) for a in args)
    print(msg, flush=True)
    LOG.write(msg + "\n")
    LOG.flush()


def run(cmd, timeout=120, check=False, quiet=False):
    log("$", " ".join(str(c) for c in cmd))
    try:
        p = subprocess.run(cmd, capture_output=True, text=True, timeout=timeout)
    except subprocess.TimeoutExpired:
        log("  TIMEOUT")
        return 124, "", "timeout"
    if p.stdout.strip() and not quiet:
        log("  out:", p.stdout.strip()[:600])
    if p.stderr.strip():
        log("  err:", p.stderr.strip()[:600])
    if check and p.returncode != 0:
        raise RuntimeError(f"command failed: {cmd}")
    return p.returncode, p.stdout, p.stderr


def simctl(*args, **kw):
    return run(["xcrun", "simctl", *args], **kw)


# ---------------------------------------------------------------- simulator
def pick_device():
    _, out, _ = simctl("list", "devices", "available", "-j")
    data = json.loads(out)
    cands = []
    for runtime, devices in data.get("devices", {}).items():
        m = re.search(r"iOS[- ](\d+)[-.](\d+)", runtime)
        if not m:
            continue
        ver = (int(m.group(1)), int(m.group(2)))
        for d in devices:
            if not d.get("isAvailable", True):
                continue
            if not d["name"].startswith("iPhone"):
                continue
            plain = 0 if re.fullmatch(r"iPhone \d+", d["name"]) else 1
            cands.append((ver, plain, d["name"], d["udid"], runtime))
    if not cands:
        raise RuntimeError("no available iPhone simulator")
    cands.sort(key=lambda c: (c[0], -c[1]), reverse=True)
    # prefer plain model within the newest runtime
    newest = cands[0][0]
    same = [c for c in cands if c[0] == newest]
    same.sort(key=lambda c: (c[1], c[2]))
    ver, _, name, udid, runtime = same[0]
    RESULT.update(device=name, udid=udid, runtime=runtime,
                  ios_version=f"{ver[0]}.{ver[1]}")
    log("device:", name, udid, runtime)
    return udid


def boot(udid):
    simctl("boot", udid)
    simctl("bootstatus", udid, "-b", timeout=300)


def configure(udid):
    """Japanese locale + Japanese kana keyboard, then reboot to apply."""
    simctl("shutdown", udid)
    simctl("erase", udid)
    boot(udid)
    keyboards = ["ja_JP@sw=Kana;hw=Automatic",
                 "en_US@sw=QWERTY;hw=Automatic",
                 "emoji@sw=Emoji"]
    writes = [
        ["NSGlobalDomain", "AppleLanguages", "-array", "ja-JP", "en-US"],
        ["NSGlobalDomain", "AppleLocale", "ja_JP"],
        ["NSGlobalDomain", "AppleKeyboards", "-array", *keyboards],
        ["com.apple.keyboard.preferences", "AppleKeyboards", "-array", *keyboards],
        ["com.apple.keyboard.preferences", "KeyboardShowPrediction", "-bool", "true"],
    ]
    for w in writes:
        simctl("spawn", udid, "defaults", "write", *w)
    for domain, key in [("NSGlobalDomain", "AppleKeyboards"),
                        ("NSGlobalDomain", "AppleLanguages"),
                        ("com.apple.keyboard.preferences", "AppleKeyboards")]:
        simctl("spawn", udid, "defaults", "read", domain, key)
    # host-side: never connect a hardware keyboard (headless CI anyway)
    run(["defaults", "write", "com.apple.iphonesimulator",
         "ConnectHardwareKeyboard", "-bool", "false"])
    simctl("shutdown", udid)
    boot(udid)


# ------------------------------------------------------------------- server
def serve():
    serve_dir = Path("/tmp/ime-serve")
    if serve_dir.exists():
        shutil.rmtree(serve_dir)
    (serve_dir / "capture").mkdir(parents=True)
    shutil.copy(ROOT / "capture" / "index.html", serve_dir / "capture" / "index.html")
    (serve_dir / "calibrate.html").write_text(
        "<!doctype html><meta charset=utf-8>"
        "<meta name=viewport content='width=device-width,initial-scale=1'>"
        "<title>calibrate</title>"
        "<p id=ua></p>"
        "<textarea id=box placeholder='calibrate here' autocomplete=off "
        "autocapitalize=off spellcheck=false "
        "style='width:100%;height:220px;font-size:24px'></textarea>"
        "<script>document.getElementById('ua').textContent="
        "navigator.userAgent+' | '+navigator.language</script>",
        encoding="utf-8")
    handler = partial(SimpleHTTPRequestHandler, directory=str(serve_dir))
    httpd = ThreadingHTTPServer(("127.0.0.1", 8000), handler)
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    log("serving", serve_dir, "on 127.0.0.1:8000")
    return httpd


# ------------------------------------------------------------------ AX / HID
class UI:
    def __init__(self, udid):
        self.udid = udid
        self.elements = []
        self.screen = (393, 852)
        self.shot_n = 0

    def describe(self, tag):
        rc, out, _ = run(["axe", "describe-ui", "--udid", self.udid], timeout=60, quiet=True)
        (OUT / f"describe-{tag}.json").write_text(out, encoding="utf-8")
        self.elements = parse_elements(out)
        for e in self.elements:
            if e["type"] == "Application" and e["w"] > 0:
                self.screen = (e["w"], e["h"])
                break
        summary = "\n".join(
            f"{e['type']!r} label={e['label']!r} value={e['value']!r} "
            f"frame=({e['x']:.0f},{e['y']:.0f},{e['w']:.0f}x{e['h']:.0f})"
            for e in self.elements if e["label"] or e["value"])
        (OUT / f"elements-{tag}.txt").write_text(summary, encoding="utf-8")
        log(f"describe[{tag}]: {len(self.elements)} elements, screen={self.screen}")
        return self.elements

    def screenshot(self, tag):
        self.shot_n += 1
        path = OUT / f"{self.shot_n:02d}-{tag}.png"
        simctl("io", self.udid, "screenshot", str(path))
        return path

    def tap(self, x, y, what=""):
        log(f"tap {what} ({x:.0f},{y:.0f})")
        rc, _, _ = run(["idb", "ui", "tap", "--udid", self.udid,
                        str(round(x)), str(round(y))], timeout=60)
        if rc != 0:
            log("idb tap failed, trying axe")
            run(["axe", "tap", "-x", str(round(x)), "-y", str(round(y)),
                 "--udid", self.udid], timeout=60)
        time.sleep(0.6)

    def tap_el(self, e, what=""):
        self.tap(e["cx"], e["cy"], what or e["label"])

    def swipe(self, x1, y1, x2, y2, duration=0.15, what=""):
        log(f"swipe {what} ({x1:.0f},{y1:.0f})->({x2:.0f},{y2:.0f}) {duration}s")
        rc, _, _ = run(["idb", "ui", "swipe", "--udid", self.udid,
                        str(round(x1)), str(round(y1)),
                        str(round(x2)), str(round(y2)),
                        "--duration", str(duration)], timeout=60)
        if rc != 0:
            log("idb swipe failed, trying axe")
            run(["axe", "swipe", "--start-x", str(round(x1)),
                 "--start-y", str(round(y1)), "--end-x", str(round(x2)),
                 "--end-y", str(round(y2)), "--duration", str(duration),
                 "--udid", self.udid], timeout=60)
        time.sleep(0.5)

    def find(self, labels, exact=True):
        for e in self.elements:
            for lab in labels:
                if exact and e["label"] == lab:
                    return e
                if not exact and lab in e["label"]:
                    return e
        return None

    def find_value(self, needle):
        for e in self.elements:
            if needle in e["value"] or needle in e["label"]:
                return e
        return None


def parse_elements(text):
    try:
        data = json.loads(text)
    except Exception:
        # idb style: one JSON object per line
        data = []
        for line in text.splitlines():
            line = line.strip()
            if line.startswith("{"):
                try:
                    data.append(json.loads(line))
                except Exception:
                    pass
    elements = []

    def frame_of(d):
        for key in ("frame", "rect", "AXFrame"):
            v = d.get(key)
            if isinstance(v, dict):
                try:
                    return (float(v.get("x", 0)), float(v.get("y", 0)),
                            float(v.get("width", v.get("w", 0))),
                            float(v.get("height", v.get("h", 0))))
                except Exception:
                    pass
            if isinstance(v, str):
                nums = re.findall(r"-?\d+\.?\d*", v)
                if len(nums) >= 4:
                    return tuple(float(n) for n in nums[:4])
        return None

    def walk(node):
        if isinstance(node, dict):
            fr = frame_of(node)
            if fr and fr[2] > 0 and fr[3] > 0:
                label = str(node.get("label") or node.get("AXLabel") or
                            node.get("title") or node.get("identifier") or "")
                value = str(node.get("value") or node.get("AXValue") or "")
                elements.append({
                    "label": label, "value": value,
                    "type": str(node.get("type") or node.get("AXType") or
                                node.get("role") or ""),
                    "x": fr[0], "y": fr[1], "w": fr[2], "h": fr[3],
                    "cx": fr[0] + fr[2] / 2, "cy": fr[1] + fr[3] / 2,
                })
            for v in node.values():
                walk(v)
        elif isinstance(node, list):
            for v in node:
                walk(v)

    walk(data)
    return elements


# ------------------------------------------------------------------ keyboard
KANA_KEYS = ["あ", "か", "さ", "た", "な", "は", "ま", "や", "ら", "わ"]


def find_candidate(ui):
    for e in ui.elements:
        if e["label"].split(",")[0].strip() == "日本":
            return e
    return None


def keyboard_kind(ui):
    labels = [e["label"] for e in ui.elements]
    if sum(1 for k in KANA_KEYS if k in labels) >= 6:
        return "kana"
    if "改行" in labels:
        return "romaji"
    if "return" in [l.lower() for l in labels]:
        return "english"
    return None


def ensure_japanese_keyboard(ui, tag):
    for attempt in range(5):
        ui.describe(f"{tag}-kb{attempt}")
        kind = keyboard_kind(ui)
        log("keyboard kind:", kind)
        if kind in ("kana", "romaji"):
            return kind
        if kind is None:
            return None
        globe = None
        for e in ui.elements:
            low = e["label"].lower()
            if "次のキーボード" in e["label"] or "next keyboard" in low or \
                    "キーボードを切り替え" in e["label"]:
                globe = e
                break
        if globe:
            ui.tap_el(globe, "globe")
        else:
            w, h = ui.screen
            ui.tap(35, h - 45, "globe-fallback")
        time.sleep(1.0)
    return keyboard_kind(ui)


def flick(ui, key_label, dx, dy, dist, duration):
    e = ui.find([key_label])
    if not e:
        raise RuntimeError(f"key {key_label} not found")
    ui.swipe(e["cx"], e["cy"], e["cx"] + dx * dist, e["cy"] + dy * dist,
             duration, f"flick {key_label}")


def type_nihon(ui, kind, dist, duration):
    """にほん via kana flicks (な←, は↓, わ↑) or romaji taps (n i h o n n)."""
    if kind == "kana":
        flick(ui, "な", -1, 0, dist, duration)   # に
        flick(ui, "は", 0, 1, dist, duration)    # ほ
        flick(ui, "わ", 0, -1, dist, duration)   # ん
    else:
        for ch in "nihonn":
            e = ui.find([ch]) or ui.find([ch.upper()])
            if not e:
                raise RuntimeError(f"romaji key {ch} not found")
            ui.tap_el(e, f"key {ch}")
            time.sleep(0.25)


def calibrate(ui, udid):
    """Verify flicks on a throwaway textarea; return (kind, dist, duration)."""
    attempts = [(55, 0.12), (75, 0.2), (45, 0.08), (60, 0.45), (90, 0.3)]
    for i, (dist, duration) in enumerate(attempts):
        RESULT["stage"] = f"calibrate-{i}"
        simctl("openurl", udid, f"http://127.0.0.1:8000/calibrate.html?a={i}")
        time.sleep(3)
        ui.describe(f"cal{i}-page")
        ui.screenshot(f"cal{i}-page")
        kind = None
        for tap_try in range(4):
            w, _ = ui.screen
            ui.tap(w / 2, 220, "calibrate textarea")
            time.sleep(1.5)
            kind = ensure_japanese_keyboard(ui, f"cal{i}")
            if kind:
                break
            log(f"cal{i}: keyboard not up yet (try {tap_try})")
        ui.screenshot(f"cal{i}-keyboard")
        if not kind:
            RESULT["notes"].append(f"cal{i}: no Japanese keyboard")
            continue
        type_nihon(ui, kind, dist, duration)
        time.sleep(1.5)
        ui.describe(f"cal{i}-typed")
        ui.screenshot(f"cal{i}-typed")
        cand = find_candidate(ui)
        text_ok = ui.find_value("にほん") is not None
        log(f"cal{i}: kind={kind} dist={dist} dur={duration} "
            f"candidate={'yes' if cand else 'no'} text_nihon={text_ok}")
        if cand or text_ok:
            RESULT.update(keyboard_kind=kind, flick_dist=dist,
                          flick_duration=duration,
                          candidate_frame=[cand["x"], cand["y"], cand["w"], cand["h"]]
                          if cand else None)
            return kind, dist, duration
        RESULT["notes"].append(
            f"cal{i}: kind={kind} dist={dist} dur={duration} no 日本/にほん")
    raise RuntimeError("calibration failed: could not type にほん / no 日本 candidate")


# ----------------------------------------------------------------------- OCR
# Safari web content is absent from the accessibility tree, so page buttons
# are located by OCR-ing screenshots (Vision framework, ocr.swift). This is
# only for finding where to tap; input remains HID taps on the real keyboard.
OCR_BIN = "/tmp/ime-ocr"


def build_ocr():
    rc, _, _ = run(["swiftc", "-O", "-o", OCR_BIN,
                    str(Path(__file__).parent / "ocr.swift")], timeout=300)
    RESULT["ocr_built"] = rc == 0
    return rc == 0


def ocr(ui, tag):
    path = ui.screenshot(tag)
    rc, out, _ = run([OCR_BIN, str(path)], timeout=60, quiet=True)
    items = []
    for line in out.splitlines():
        try:
            d = json.loads(line)
        except Exception:
            continue
        w, h = ui.screen
        items.append({"text": d["text"], "cx": d["cx"] * w, "cy": d["cy"] * h,
                      "conf": d.get("conf", 0)})
    (OUT / f"ocr-{tag}.txt").write_text(
        "\n".join(f"{i['text']!r} @ ({i['cx']:.0f},{i['cy']:.0f})" for i in items),
        encoding="utf-8")
    log(f"ocr[{tag}]:", [(i["text"], round(i["cx"]), round(i["cy"])) for i in items][:30])
    return items


def ocr_find(items, needle, strict=False):
    """Find needle in OCR items; tolerate spaces / split observations."""
    norm = lambda t: t.replace(" ", "").replace("　", "")
    # prefer a standalone button label over instruction sentences that
    # merely mention the same word (e.g. 「記録開始」を押し…)
    for i in items:
        if norm(i["text"]) == needle:
            return i
    for i in items:
        if needle in norm(i["text"]) and len(norm(i["text"])) <= len(needle) + 3:
            return i
    if not strict:
        for i in items:
            if needle in norm(i["text"]):
                return i
    # split across neighbouring items on roughly the same line
    items = sorted(items, key=lambda i: (round(i["cy"] / 20), i["cx"]))
    for a in range(len(items)):
        joined, group = "", []
        for b in range(a, min(a + 6, len(items))):
            if abs(items[b]["cy"] - items[a]["cy"]) > 25:
                break
            joined += norm(items[b]["text"])
            group.append(items[b])
            if needle in joined and (not strict or len(joined) <= len(needle) + 3):
                return {"text": joined,
                        "cx": sum(g["cx"] for g in group) / len(group),
                        "cy": items[a]["cy"]}
    return None


# ------------------------------------------------------------------- capture
def find_button(ui, labels):
    e = ui.find(labels)
    if e:
        return e
    for lab in labels:
        e = ui.find([lab], exact=False)
        if e:
            return e
    return None


def scroll_down(ui):
    w, h = ui.screen
    ui.swipe(w / 2, h * 0.65, w / 2, h * 0.3, 0.3, "scroll page")
    time.sleep(0.8)


def record(ui, udid, kind, dist, duration):
    RESULT["stage"] = "capture-open"
    simctl("openurl", udid, "http://127.0.0.1:8000/capture/")
    time.sleep(4)
    ui.describe("capture-page")

    # Scroll until the Start button （記録開始） is on screen (OCR-located).
    RESULT["stage"] = "capture-start"
    start = None
    for i in range(8):
        items = ocr(ui, f"capture-scroll{i}")
        start = ocr_find(items, "記録開始", strict=True)
        if start and start["cy"] < ui.screen[1] - 120:
            break
        start = None
        scroll_down(ui)
    if not start:
        raise RuntimeError("Start button （記録開始） not found via OCR")
    ui.tap(start["cx"], start["cy"], "記録開始 Start")
    time.sleep(2)
    ui.describe("after-start")
    ui.screenshot("after-start")
    if keyboard_kind(ui) is None:
        # keyboard did not appear from programmatic focus; tap the textarea
        items = ocr(ui, "after-start-ocr")
        label = ocr_find(items, "ここに入力")
        if label:
            ui.tap(label["cx"], label["cy"] + 70, "textarea")
        else:
            w, _ = ui.screen
            ui.tap(w / 2, 320, "textarea fallback")
        time.sleep(1.5)
    kind2 = ensure_japanese_keyboard(ui, "record")
    if not kind2:
        ui.screenshot("record-no-japanese-keyboard")
        raise RuntimeError("Japanese keyboard not available during recording")
    kind = kind2

    RESULT["stage"] = "capture-type"
    type_nihon(ui, kind, dist, duration)
    time.sleep(1.5)
    ui.describe("typed")
    ui.screenshot("typed")
    cand = find_candidate(ui)
    if cand:
        ui.tap_el(cand, "candidate 日本")
    elif RESULT.get("candidate_frame"):
        x, y, w, h = RESULT["candidate_frame"]
        RESULT["notes"].append("candidate not in AX tree; tapped calibrated frame")
        ui.tap(x + w / 2, y + h / 2, "candidate 日本 (calibrated frame)")
    else:
        raise RuntimeError("日本 candidate not found during recording")
    time.sleep(1.2)
    ui.describe("candidate-tapped")
    ui.screenshot("candidate-tapped")

    RESULT["stage"] = "capture-return"
    ret = find_button(ui, ["改行", "return", "Return"])
    if not ret:
        raise RuntimeError("return key not found")
    ui.tap_el(ret, "改行")
    time.sleep(1.2)
    ui.describe("after-return")
    ui.screenshot("after-return")

    RESULT["stage"] = "capture-stop"
    # Dismiss keyboard via the accessory-bar 完了 (topmost 完了, right side),
    # then OCR-locate the 停止 button.
    dones = [e for e in ui.elements if e["label"] == "完了"]
    if dones:
        ui.tap_el(min(dones, key=lambda e: e["y"]), "完了 dismiss keyboard")
        time.sleep(1.2)
    stop = None
    for i in range(8):
        items = ocr(ui, f"find-stop{i}")
        start2 = ocr_find(items, "記録開始", strict=True)
        stop = ocr_find(items, "停止", strict=True)
        if stop and start2 and abs(stop["cy"] - start2["cy"]) > 40:
            stop = None  # instruction text mentioning 停止, not the button
        if stop and stop["cy"] < ui.screen[1] - 110:
            break
        if start2 and start2["cy"] < ui.screen[1] - 110:
            # button row visible but 停止 OCR missed: it sits right of Start
            stop = {"cx": start2["cx"] + 90, "cy": start2["cy"]}
            RESULT["notes"].append("停止 located relative to 記録開始")
            break
        stop = None
        scroll_down(ui)
    if not stop:
        raise RuntimeError("Stop button （停止） not found via OCR")
    ui.tap(stop["cx"], stop["cy"], "停止 Stop")
    time.sleep(1.5)
    ui.describe("after-stop")
    ui.screenshot("after-stop")

    RESULT["stage"] = "extract-clipboard"
    raw = None
    for i in range(6):
        items = ocr(ui, f"find-copy{i}")
        copy_btn = ocr_find(items, "JSONをコピー", strict=True) or ocr_find(items, "をコピー", strict=True)
        if copy_btn and copy_btn["cy"] < ui.screen[1] - 110:
            ui.tap(copy_btn["cx"], copy_btn["cy"], "JSONをコピー Copy")
            time.sleep(1.5)
            ui.screenshot("after-copy")
            rc, out, _ = simctl("pbpaste", udid)
            (OUT / "clipboard.txt").write_text(out, encoding="utf-8")
            try:
                raw = json.loads(out)
                log("clipboard JSON ok, id:", raw.get("id"))
            except Exception as e:
                log("clipboard not JSON:", e)
            break
        scroll_down(ui)
    if raw is None:
        RESULT["stage"] = "extract-download"
        for i in range(6):
            items = ocr(ui, f"find-download{i}")
            dl = ocr_find(items, "JSONをダウンロード", strict=True) or ocr_find(items, "をダウンロード", strict=True)
            if dl and dl["cy"] < ui.screen[1] - 110:
                ui.tap(dl["cx"], dl["cy"], "JSONをダウンロード Download")
                time.sleep(2)
                ui.describe("download-prompt")
                ui.screenshot("download-prompt")
                confirm = find_button(ui, ["ダウンロード", "Download"])
                if confirm:
                    ui.tap_el(confirm, "confirm download")
                    time.sleep(2)
                device_dir = Path.home() / "Library/Developer/CoreSimulator/Devices" / udid
                jsons = sorted(device_dir.rglob("device-*.json"),
                               key=lambda p: p.stat().st_mtime, reverse=True)
                log("downloaded json candidates:", [str(p) for p in jsons[:5]])
                if jsons:
                    raw = json.loads(jsons[0].read_text(encoding="utf-8"))
                break
            scroll_down(ui)
    if raw is None:
        raise RuntimeError("could not extract trace JSON (clipboard + download failed)")
    return raw


def finalize(raw):
    RESULT["stage"] = "finalize"
    (OUT / "trace-raw.json").write_text(
        json.dumps(raw, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    events = raw.get("events", [])
    values = [e.get("valueAtEvent", "") for e in events]
    types = [e.get("type") for e in events]
    RESULT.update(event_count=len(events),
                  composition_events=sum(1 for t in types if t and t.startswith("composition")),
                  has_nihon_kanji=any("日本" in v for v in values),
                  all_trusted=all(e.get("isTrusted", True) for e in events))
    if raw.get("task") != "ja-tap-candidate":
        raise RuntimeError(f"unexpected task in trace: {raw.get('task')!r}")
    if not RESULT["has_nihon_kanji"]:
        raise RuntimeError(f"trace has no 日本 (values={values[-5:]})")
    if "keydown" not in types or "input" not in types:
        raise RuntimeError(f"trace missing keydown/input: {types}")
    if RESULT["composition_events"] == 0:
        RESULT["notes"].append(
            "no composition* events: matches the real-device iOS trace "
            "(iOS Safari fires keydown/beforeinput/input per kana instead)")
    ios = RESULT["ios_version"]
    safari = ""
    m = re.search(r"(\d+\.\d+)", str(raw.get("environment", {}).get("browser", "")))
    if m:
        safari = " " + m.group(1)
    slug = (f"simulator-safari{safari.replace('.', '-').replace(' ', '-')}"
            f"-ios-{ios.replace('.', '-')}-ios-keyboard-ja-tap-candidate")
    trace = {
        "schemaVersion": 2,
        "synthetic": False,
        "provenance": "simulator",
        "id": slug,
        "task": "ja-tap-candidate",
        "capturedAt": raw.get("capturedAt"),
        "environment": {
            "language": "ja",
            "os": f"iOS {ios} (Simulator)",
            "browser": f"Safari{safari} (Simulator)",
            "ime": "iOS Keyboard (Japanese)",
            "target": "textarea",
            "device": f"{RESULT['device']} Simulator",
            "keyboard": "on-screen",
        },
        "events": events,
    }
    dest_dir = ROOT / "traces" / "simulator"
    dest_dir.mkdir(parents=True, exist_ok=True)
    dest = dest_dir / f"{slug}.json"
    text = json.dumps(trace, ensure_ascii=False, indent=2) + "\n"
    dest.write_text(text, encoding="utf-8")
    (OUT / "trace.json").write_text(text, encoding="utf-8")
    RESULT.update(success=True, stage="done", trace_path=str(dest.relative_to(ROOT)),
                  trace_id=slug)
    log("SUCCESS", dest, len(events), "events")


def main():
    run(["sw_vers"])
    run(["xcodebuild", "-version"])
    build_ocr()
    simctl("list", "runtimes")
    udid = pick_device()
    RESULT["stage"] = "configure"
    configure(udid)
    serve()
    ui = UI(udid)
    kind, dist, duration = calibrate(ui, udid)
    raw = record(ui, udid, kind, dist, duration)
    finalize(raw)


if __name__ == "__main__":
    try:
        main()
    except Exception as e:
        RESULT["error"] = f"{type(e).__name__}: {e}"
        log("FAILED at", RESULT["stage"], RESULT["error"])
    finally:
        (OUT / "result.json").write_text(
            json.dumps(RESULT, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        log("result:", json.dumps(RESULT, ensure_ascii=False))
    sys.exit(0 if RESULT["success"] else 1)
