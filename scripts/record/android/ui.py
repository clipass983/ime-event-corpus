#!/usr/bin/env python3
"""Find nodes in a uiautomator dump. Usage:
  ui.py dump.xml list
  ui.py dump.xml find <text> [--contains] [--desc]   -> prints "x y" of center
  ui.py dump.xml kbounds <package>                  -> largest bounds of package
"""
import sys, re
import xml.etree.ElementTree as ET

def bounds(s):
    m = re.match(r"\[(\d+),(\d+)\]\[(\d+),(\d+)\]", s or "")
    return tuple(map(int, m.groups())) if m else (0, 0, 0, 0)

def main():
    path, cmd = sys.argv[1], sys.argv[2]
    root = ET.parse(path).getroot()
    nodes = list(root.iter("node"))
    if cmd == "list":
        for n in nodes:
            t, d = n.get("text", ""), n.get("content-desc", "")
            if t or d:
                print(f"text={t!r} desc={d!r} pkg={n.get('package')} "
                      f"bounds={n.get('bounds')} checked={n.get('checked')} "
                      f"clickable={n.get('clickable')} class={n.get('class')}")
        return
    if cmd == "kbounds":
        pkg = sys.argv[3]
        best = None
        for n in nodes:
            if n.get("package") == pkg:
                b = bounds(n.get("bounds"))
                area = (b[2]-b[0]) * (b[3]-b[1])
                if best is None or area > best[0]:
                    best = (area, b)
        if best and best[0] > 0:
            print(*best[1]); return
        sys.exit(1)
    if cmd == "checked":
        needle = sys.argv[3]
        for n in nodes:
            if needle.lower() in (n.get("text", "") or "").lower():
                print(n.get("checked")); return
        sys.exit(1)
    if cmd == "find":
        needle = sys.argv[3]
        contains = "--contains" in sys.argv
        attr = "content-desc" if "--desc" in sys.argv else "text"
        min_y = int(sys.argv[sys.argv.index("--min-y")+1]) if "--min-y" in sys.argv else 0
        hits = []
        for n in nodes:
            v = n.get(attr, "") or ""
            if (needle.lower() in v.lower()) if contains else (v.lower() == needle.lower()):
                b = bounds(n.get("bounds"))
                if b[2] > b[0] and b[3] > b[1] and b[1] >= min_y:
                    hits.append((b, n))
        if not hits:
            sys.exit(1)
        # Prefer clickable / smallest area (most specific)
        hits.sort(key=lambda h: (h[1].get("clickable") != "true",
                                 (h[0][2]-h[0][0]) * (h[0][3]-h[0][1])))
        b = hits[0][0]
        print((b[0]+b[2])//2, (b[1]+b[3])//2)
        return
    sys.exit(2)

if __name__ == "__main__":
    main()
