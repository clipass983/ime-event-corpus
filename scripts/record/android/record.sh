#!/usr/bin/env bash
# Record one Android emulator IME trace through the real keyboard app.
# Input reaches Gboard only via adb taps/keyevents. CDP is used only for
# field setup, Start/Stop and reading #out / field values.
set -u
cd "$(dirname "$0")/../../.."
OUT=out; mkdir -p "$OUT/dumps" "$OUT/shots"
SUM="$OUT/summary.txt"; : > "$SUM"
log(){ echo "[$(date +%T)] $*" >&2; }
kv(){ echo "$1=$2" >> "$SUM"; log "$1=$2"; }
export ANDROID_HOME="${ANDROID_HOME:-/usr/local/lib/android/sdk}"
export ANDROID_AVD_HOME="$HOME/.android/avd"; mkdir -p "$ANDROID_AVD_HOME"
export PATH="$ANDROID_HOME/platform-tools:$ANDROID_HOME/emulator:$ANDROID_HOME/cmdline-tools/latest/bin:$PATH"
ADB_BIN=$(command -v adb); log "ANDROID_HOME=$ANDROID_HOME adb=$ADB_BIN"
adb(){ timeout 60 "$ADB_BIN" "$@"; }

dump(){ adb shell uiautomator dump /sdcard/ui.xml >/dev/null 2>&1; adb pull /sdcard/ui.xml "$OUT/dumps/$1.xml" >/dev/null 2>&1; }
shot(){ adb exec-out screencap -p > "$OUT/shots/$1.png" 2>/dev/null; }
snap(){ dump "$1"; shot "$1"; log "--- ui $1"; python3 scripts/record/android/ui.py "$OUT/dumps/$1.xml" list 2>/dev/null | head -n 60 >&2; }
tap_xy(){ log "tap $1 $2"; adb shell input tap "$1" "$2"; sleep "${3:-1}"; }
tap_text(){
  local xy
  if [ "${3:-}" = contains ]; then
    xy=$(python3 scripts/record/android/ui.py "$OUT/dumps/$1.xml" find "$2" --contains 2>/dev/null) || return 1
  else
    xy=$(python3 scripts/record/android/ui.py "$OUT/dumps/$1.xml" find "$2" 2>/dev/null) || return 1
  fi
  log "tap_text '$2' at $xy"; adb shell input tap $xy; sleep 2
}
tap_desc(){
  local xy; xy=$(python3 scripts/record/android/ui.py "$OUT/dumps/$1.xml" find "$2" --desc --contains 2>/dev/null) || return 1
  log "tap_desc '$2' at $xy"; adb shell input tap $xy; sleep 2
}
cdp(){
  local out
  out=$(node scripts/record/android/cdp.mjs eval "$1" 2>>"$OUT/cdp.log") && { echo "$out"; return; }
  adb forward tcp:9222 localabstract:chrome_devtools_remote >/dev/null 2>&1; sleep 2
  node scripts/record/android/cdp.mjs eval "$1" 2>>"$OUT/cdp.log"
}
chrome_foreground(){ # dump name
  grep -q 'pkg="com.android.chrome"' "$OUT/dumps/$1.xml" 2>/dev/null || grep -q "pkg=com.android.chrome" "$OUT/dumps/$1.xml" 2>/dev/null || grep -q "com.android.chrome" "$OUT/dumps/$1.xml" 2>/dev/null
}
relaunch_chrome(){
  log "relaunching Chrome to foreground"
  adb shell am start -a android.intent.action.VIEW -d 'http://127.0.0.1:8000/capture/' com.android.chrome >/dev/null 2>&1
  sleep 5; snap relaunch
  adb forward tcp:9222 localabstract:chrome_devtools_remote >/dev/null 2>&1
  kv relaunch_title "$(cdp 'document.title')"
}
field_val(){ cdp 'document.getElementById("keyboard").value'; }
box_val(){ cdp 'document.getElementById("box").value'; }
has_kana(){ python3 -c "import sys,re; sys.exit(0 if re.search(r'[぀-ヿ一-鿿]', sys.stdin.read()) else 1)"; }

# ---------- emulator ----------
log "creating AVD"
echo no | avdmanager create avd -n emu -k "system-images;android-34;google_apis_playstore;x86_64" -d pixel_6 --force >"$OUT/avdmanager.log" 2>&1
CFG="$ANDROID_AVD_HOME/emu.avd/config.ini"
{ echo "hw.ramSize=6144"; echo "disk.dataPartition.size=8192M"; echo "hw.cpu.ncore=4"; echo "hw.keyboard=no"; } >> "$CFG"
python3 -m http.server 8000 --bind 127.0.0.1 >"$OUT/http.log" 2>&1 &
mkdir -p "$HOME/.android"
[ -f "$HOME/.android/adbkey" ] || "$ADB_BIN" keygen "$HOME/.android/adbkey" >/dev/null 2>&1
"$ADB_BIN" start-server >/dev/null 2>&1
B=""
for attempt in 1 2; do
  log "booting emulator (attempt $attempt)"
  nohup emulator -avd emu -no-window -no-audio -no-boot-anim -gpu swiftshader_indirect \
    -accel on -memory 6144 -cores 4 -no-snapshot -wipe-data -no-metrics >"$OUT/emulator.log" 2>&1 &
  EMU_PID=$!
  adb wait-for-device
  for i in $(seq 1 90); do
    B=$(adb shell getprop sys.boot_completed 2>/dev/null | tr -d '\r')
    [ "$B" = 1 ] && break
    if ! kill -0 $EMU_PID 2>/dev/null; then log "emulator process died"; break; fi
    [ $((i % 6)) = 0 ] && log "boot wait $i boot_completed=${B:-?} state=$(adb get-state 2>&1)"
    sleep 5
  done
  [ "$B" = 1 ] && break
  log "boot attempt $attempt failed; restarting adb + emulator"
  kill $EMU_PID 2>/dev/null; sleep 3; "$ADB_BIN" kill-server >/dev/null 2>&1; sleep 2
  "$ADB_BIN" start-server >/dev/null 2>&1
done
kv boot_completed "${B:-timeout}"
if [ "${B:-}" != 1 ]; then tail -n 80 "$OUT/emulator.log" >&2; exit 1; fi
sleep 5
adb shell wm dismiss-keyguard >/dev/null 2>&1
for k in window_animation_scale transition_animation_scale animator_duration_scale; do
  adb shell settings put global $k 0 >/dev/null 2>&1
done
adb shell svc power stayon true >/dev/null 2>&1
adb reverse tcp:8000 tcp:8000

ANDROID_VER=$(adb shell getprop ro.build.version.release | tr -d '\r')
MODEL=$(adb shell getprop ro.product.model | tr -d '\r')
CHROME_VER=$(adb shell dumpsys package com.android.chrome 2>/dev/null | grep -m1 versionName | sed 's/.*versionName=//' | tr -d '\r')
GBOARD_VER=$(adb shell dumpsys package com.google.android.inputmethod.latin 2>/dev/null | grep -m1 versionName | sed 's/.*versionName=//' | tr -d '\r')
kv android_ver "$ANDROID_VER"; kv model "$MODEL"; kv chrome_ver "$CHROME_VER"; kv gboard_ver "$GBOARD_VER"
adb shell ime list -a > "$OUT/ime-list.txt" 2>&1
snap home

# ---------- Gboard: add Japanese QWERTY ----------
log "=== Gboard setup"
adb shell am start -n com.google.android.inputmethod.latin/com.google.android.apps.inputmethod.latin.preference.SettingsActivity >/dev/null 2>&1
sleep 4; snap gboard-settings
tap_text gboard-settings "Languages" contains || true
sleep 2; snap gboard-languages
tap_text gboard-languages "ADD KEYBOARD" || tap_text gboard-languages "Add keyboard" contains || true
sleep 2; snap gboard-add
if tap_desc gboard-add "Search"; then
  sleep 1; adb shell input text Japanese; sleep 2; snap gboard-add-search
  XY=$(python3 scripts/record/android/ui.py "$OUT/dumps/gboard-add-search.xml" find "Japanese" --min-y 300 2>/dev/null) && { log "tap Japanese result at $XY"; adb shell input tap $XY; sleep 2; }
else
  for i in 1 2 3 4 5 6 7 8; do
    if tap_text gboard-add "Japanese"; then break; fi
    adb shell input swipe 540 1800 540 700 300; sleep 1; dump gboard-add
  done
fi
sleep 2; snap gboard-layout
tap_text gboard-layout "QWERTY" contains || tap_desc gboard-layout "QWERTY" || true
dump gboard-layout2
if grep -q "2 selected" "$OUT/dumps/gboard-layout2.xml"; then
  log "deselecting 12 keys layout"
  tap_text gboard-layout2 "12 keys" || true
  dump gboard-layout2
  grep -o "[0-9] selected" "$OUT/dumps/gboard-layout2.xml" | head -1 >&2
fi
log "QWERTY checked: $(python3 scripts/record/android/ui.py "$OUT/dumps/gboard-layout2.xml" checked 'QWERTY' 2>/dev/null || echo '?')"
if [ "$(python3 scripts/record/android/ui.py "$OUT/dumps/gboard-layout2.xml" checked '12' 2>/dev/null)" = true ]; then
  tap_text gboard-layout2 "12" contains || true; dump gboard-layout2
fi
snap gboard-layout3
tap_text gboard-layout3 "Done" || true
sleep 2; snap gboard-after
if tap_desc gboard-after "Edit"; then
  sleep 2; snap gboard-edit
  # checkbox at left of the English (US) row (row bounds y 620-882)
  tap_xy 84 751 2
  snap gboard-edit-checked
  tap_desc gboard-edit-checked "Remove" || tap_desc gboard-edit "Remove" || true
  sleep 2; snap gboard-edit2
  tap_text gboard-edit2 "Remove" || tap_text gboard-edit2 "Delete" || tap_text gboard-edit2 "OK" || true
  sleep 2; snap gboard-after-edit
fi

# ---------- Chrome FRE, then capture page via CDP ----------
log "=== Chrome"
adb shell am start -a android.intent.action.VIEW -d 'http://127.0.0.1:8000/capture/' com.android.chrome >/dev/null 2>&1
sleep 5
for i in $(seq 1 10); do
  snap "chrome-fre-$i"
  if grep -q "127.0.0.1:8000/capture" "$OUT/dumps/chrome-fre-$i.xml" 2>/dev/null; then log "capture page loaded"; break; fi
  tapped=0
  for t in "Use without an account" "No thanks" "Don't allow" "Continue" "Got it" "Skip" "Not now" "Allow"; do
    if tap_text "chrome-fre-$i" "$t"; then tapped=1; break; fi
  done
  [ "$tapped" = 0 ] && { log "FRE: nothing to tap"; break; }
done
# CDP diagnostic (foreground Chrome this time)
adb shell "cat /proc/net/unix" 2>/dev/null | grep -i devtools > "$OUT/devtools-sockets.txt" || true
cat "$OUT/devtools-sockets.txt" >&2
adb forward tcp:9222 localabstract:chrome_devtools_remote >/dev/null 2>&1
if curl -s -m 5 http://127.0.0.1:9222/json/version > "$OUT/cdp-version.json" 2>/dev/null && [ -s "$OUT/cdp-version.json" ]; then
  kv cdp ok; cat "$OUT/cdp-version.json" >&2
else kv cdp fail; fi
adb shell dumpsys window windows 2>/dev/null | grep -m2 -E "mCurrentFocus|mFocusedApp" >&2 || true

node scripts/record/android/cdp.mjs list > "$OUT/cdp-targets.json" 2>>"$OUT/cdp.log" || true
head -n 40 "$OUT/cdp-targets.json" >&2
kv page_title "$(cdp 'document.title')"
kv user_agent "$(cdp 'navigator.userAgent')"
snap capture-page

# ---------- typing experiment ----------
read -r SCR_W SCR_H <<<"$(adb shell wm size | sed 's/.*: //;s/x/ /' | tr -d '\r')"
log "screen ${SCR_W}x${SCR_H}" 
letter_pos(){ case "$1" in
  n) echo "2 0.70";; i) echo "0 0.75";; h) echo "1 0.55";; o) echo "0 0.85";;
esac }
# Row y-centers as screen fractions, measured from a Gboard screenshot on
# this image/profile: suggestion strip ~0.67, qwerty 0.715, asdf 0.78,
# zxcv 0.845, space row 0.91.
ROW_Y=(0.715 0.78 0.845 0.91)
tap_letter(){
  local row xf; read -r row xf <<<"$(letter_pos "$1")"
  local x y
  x=$(python3 -c "print(int($SCR_W*$xf))")
  y=$(python3 -c "print(int($SCR_H*${ROW_Y[$row]}))")
  log "tap letter $1 at $x $y"; adb shell input tap "$x" "$y"; sleep 0.6
}
tap_row3(){
  local x y
  x=$(python3 -c "print(int($SCR_W*$1))")
  y=$(python3 -c "print(int($SCR_H*0.91))")
  log "tap row3 xf=$1 at $x $y"; adb shell input tap "$x" "$y"; sleep 1
}
key_nihon(){ for c in 42 37 36 43 42; do adb shell input keyevent $c; sleep 0.5; done; }
keyboard_up(){ # dump file $1: WebView bottom well above screen bottom
  python3 - "$OUT/dumps/$1.xml" <<'PY'
import re,sys
x=open(sys.argv[1],encoding='utf-8',errors='ignore').read()
m=re.search(r'class="android\.webkit\.WebView"[^>]*bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"',x) or re.search(r'bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"[^>]*class="android\.webkit\.WebView"',x)
sys.exit(0 if m and int(m.group(4))<2000 else 1)
PY
}
tap_field(){ # real tap on the #keyboard field (value text 'on-screen') to raise IME
  dump fieldtap
  local xy; xy=$(python3 scripts/record/android/ui.py "$OUT/dumps/fieldtap.xml" find "on-screen" 2>/dev/null) || return 1
  log "tap field at $xy"; adb shell input tap $xy; sleep 3
}
experiment(){ # tap|key
  cdp '(()=>{const e=document.getElementById("keyboard");e.value="on-screen";e.scrollIntoView({block:"center"});e.focus();return document.activeElement.id})()' >/dev/null
  sleep 3
  tap_field || true
  cdp 'document.getElementById("keyboard").value=""' >/dev/null
  sleep 1
  snap "kb-focus-$1"
  if ! chrome_foreground "kb-focus-$1"; then
    relaunch_chrome
    cdp '(()=>{const e=document.getElementById("keyboard");e.value="on-screen";e.scrollIntoView({block:"center"});e.focus()})()' >/dev/null; sleep 3
    tap_field || true
    cdp 'document.getElementById("keyboard").value=""' >/dev/null; sleep 1
    snap "kb-focus-$1"
  fi
  if keyboard_up "kb-focus-$1"; then log "keyboard up"; else log "keyboard NOT up; tapping field again"; tap_field || true; snap "kb-focus-$1"; fi
  for t in "Got it" "OK" "Not now" "No thanks"; do tap_text "kb-focus-$1" "$t" && break; done
  sleep 2
  if [ "$1" = tap ]; then for l in n i h o n; do tap_letter $l; done; else key_nihon; fi
  sleep 2; snap "exp-$1"
  kv "exp_$1_value" "$(field_val)"
}
METHOD=""
experiment tap
if field_val | has_kana; then METHOD=tap; fi
if [ -z "$METHOD" ]; then
  log "no kana; switching language via globe key"
  snap before-lang-switch
  tap_row3 0.30; sleep 2; snap after-globe
  if ! keyboard_up after-globe; then
    log "keyboard gone after globe tap; reopening via field tap"
    tap_field || true; snap after-lang-switch
  fi
  experiment tap
  if field_val | has_kana; then METHOD=tap; fi
fi
if [ -z "$METHOD" ]; then
  experiment key
  if field_val | has_kana; then METHOD=keyevent; fi
fi
kv method "${METHOD:-none}"
CANDIDATE_TAP=no
LAST_EXP=$(ls -t "$OUT"/dumps/exp-*.xml | head -1)
if python3 scripts/record/android/ui.py "$LAST_EXP" find "日本" --contains >/dev/null 2>&1; then CANDIDATE_TAP=yes; fi
kv candidate_tap "$CANDIDATE_TAP"
if [ -z "$METHOD" ]; then adb logcat -d -t 300 > "$OUT/logcat.txt" 2>&1; log "FAIL: no kana from tap or keyevent"; exit 1; fi
if [ "$CANDIDATE_TAP" = yes ]; then TASK=ja-tap-candidate; else TASK=ja-confirm-then-submit; fi
kv task "$TASK"

# ---------- record ----------
CHROME_MAJOR=$(echo "$CHROME_VER" | cut -d. -f1)
cat > "$OUT/meta.json" <<EOF
{"os":"Android $ANDROID_VER (emulator)","browser":"Chrome $CHROME_VER","browserMajor":"$CHROME_MAJOR","androidVer":"$ANDROID_VER","ime":"Gboard (Japanese)","imeSlug":"gboard","device":"Android Emulator (google_apis_playstore x86_64)","task":"$TASK"}
EOF
cdp "(()=>{const s=(id,v)=>{const e=document.getElementById(id);e.value=v;e.dispatchEvent(new Event('input',{bubbles:true}));e.dispatchEvent(new Event('change',{bubbles:true}))};s('language','ja');s('os','Android $ANDROID_VER (emulator)');s('browser','Chrome $CHROME_VER');s('ime','Gboard (Japanese)');s('device','Android Emulator (google_apis_playstore x86_64)');s('keyboard','on-screen');s('task','$TASK');return document.getElementById('task').value})()"
cdp 'document.getElementById("start").click(); document.getElementById("status").textContent'
sleep 2
snap rec-start; kv rec_start_box "$(box_val)"
if [ "$METHOD" = tap ]; then for l in n i h o n; do tap_letter $l; done; else key_nihon; fi
sleep 2; snap rec-typed; kv rec_typed_box "$(box_val)"
if [ "$CANDIDATE_TAP" = yes ]; then
  tap_text rec-typed "日本" contains || tap_text rec-typed "日本" || true
  sleep 1.5; snap rec-candidate; kv rec_candidate_box "$(box_val)"
  if [ "$METHOD" = tap ]; then tap_row3 0.92; else adb shell input keyevent 66; sleep 1; fi
else
  if [ "$METHOD" = tap ]; then tap_row3 0.45; else adb shell input keyevent 62; sleep 1; fi
  snap rec-converted; kv rec_converted_box "$(box_val)"
  if [ "$METHOD" = tap ]; then tap_row3 0.92; tap_row3 0.92; else adb shell input keyevent 66; sleep 1; adb shell input keyevent 66; sleep 1; fi
fi
sleep 1.5; snap rec-done; kv rec_done_box "$(box_val)"
cdp 'document.getElementById("stop").click(); document.getElementById("status").textContent'
sleep 1
cdp 'document.getElementById("out").textContent' > "$OUT/raw.json"
snap rec-stopped
if [ ! -s "$OUT/raw.json" ]; then log "FAIL: no raw.json from CDP"; exit 1; fi
wc -c "$OUT/raw.json" >&2; head -c 600 "$OUT/raw.json" >&2; echo >&2
node scripts/record/android/finalize.mjs "$OUT/raw.json" "$OUT/meta.json" "$OUT" | tee "$OUT/finalize.json"
RC=${PIPESTATUS[0]}
kv finalize_rc "$RC"
if [ "$RC" = 0 ]; then npm run validate && npm test 2>&1 | tail -5; fi
exit "$RC"
