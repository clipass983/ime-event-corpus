#!/usr/bin/env bash
# Record one Android emulator IME trace through the real keyboard app.
# Input reaches Gboard only via adb taps / keyevents. CDP is used only for
# field setup, Start/Stop and reading #out. See STATUS.md.
set -u
cd "$(dirname "$0")/../../.."
OUT=out; mkdir -p "$OUT/dumps" "$OUT/shots"
SUM="$OUT/summary.txt"; : > "$SUM"
log(){ echo "[$(date +%T)] $*" >&2; }
kv(){ echo "$1=$2" >> "$SUM"; log "$1=$2"; }
export ANDROID_HOME="${ANDROID_HOME:-/usr/local/lib/android/sdk}"
export ANDROID_AVD_HOME="$HOME/.android/avd"; mkdir -p "$ANDROID_AVD_HOME"
export PATH="$ANDROID_HOME/platform-tools:$ANDROID_HOME/emulator:$ANDROID_HOME/cmdline-tools/latest/bin:$PATH"
ADB_BIN=$(command -v adb); log "ANDROID_HOME=$ANDROID_HOME adb=$ADB_BIN avdmanager=$(command -v avdmanager) emulator=$(command -v emulator)"
adb(){ timeout 60 "$ADB_BIN" "$@"; }

dump(){ adb shell uiautomator dump /sdcard/ui.xml >/dev/null 2>&1; adb pull /sdcard/ui.xml "$OUT/dumps/$1.xml" >/dev/null 2>&1; }
shot(){ adb exec-out screencap -p > "$OUT/shots/$1.png" 2>/dev/null; }
snap(){ dump "$1"; shot "$1"; log "--- ui $1"; python3 scripts/record/android/ui.py "$OUT/dumps/$1.xml" list 2>/dev/null | head -n 60; }
tap_xy(){ log "tap $1 $2"; adb shell input tap "$1" "$2"; sleep "${3:-1}"; }
# tap_text <dumpname> <text> [contains] ; returns 1 if not found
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
cdp(){ node scripts/record/android/cdp.mjs eval "$1" 2>>"$OUT/cdp.log"; }

# ---------- emulator ----------
log "creating AVD"
echo no | avdmanager create avd -n emu -k "system-images;android-34;google_apis_playstore;x86_64" -d pixel_6 --force >"$OUT/avdmanager.log" 2>&1
cat "$OUT/avdmanager.log" >&2; avdmanager list avd >&2; emulator -list-avds >&2; ls -la "$ANDROID_AVD_HOME" >&2
CFG="$HOME/.android/avd/emu.avd/config.ini"
{ echo "hw.ramSize=4096"; echo "disk.dataPartition.size=8192M"; echo "hw.cpu.ncore=4"; echo "hw.keyboard=no"; } >> "$CFG"
python3 -m http.server 8000 --bind 127.0.0.1 >"$OUT/http.log" 2>&1 &
log "booting emulator"
nohup emulator -avd emu -no-window -no-audio -no-boot-anim -gpu swiftshader_indirect \
  -accel on -memory 4096 -cores 4 -no-snapshot -wipe-data >"$OUT/emulator.log" 2>&1 &
adb wait-for-device
for i in $(seq 1 90); do
  B=$(adb shell getprop sys.boot_completed 2>/dev/null | tr -d '\r')
  [ "$B" = 1 ] && break
  if ! pgrep -f "emulator -avd emu" >/dev/null; then log "emulator process died"; tail -n 50 "$OUT/emulator.log"; break; fi
  [ $((i % 6)) = 0 ] && log "boot wait $i boot_completed=${B:-?} $(adb devices | tail -n +2 | head -1)"
  sleep 5
done
kv boot_completed "${B:-timeout}"
if [ "${B:-}" != 1 ]; then tail -n 80 "$OUT/emulator.log" >&2; exit 1; fi
sleep 5
adb shell wm dismiss-keyguard >/dev/null 2>&1
adb shell settings put global window_animation_scale 0 >/dev/null 2>&1
adb shell settings put global transition_animation_scale 0 >/dev/null 2>&1
adb shell settings put global animator_duration_scale 0 >/dev/null 2>&1
adb shell svc power stayon true >/dev/null 2>&1
adb reverse tcp:8000 tcp:8000
adb shell "echo 'chrome --disable-fre --no-first-run' > /data/local/tmp/chrome-command-line" 2>&1 | head -2

ANDROID_VER=$(adb shell getprop ro.build.version.release | tr -d '\r')
MODEL=$(adb shell getprop ro.product.model | tr -d '\r')
CHROME_VER=$(adb shell dumpsys package com.android.chrome 2>/dev/null | grep -m1 versionName | sed 's/.*versionName=//' | tr -d '\r')
GBOARD_VER=$(adb shell dumpsys package com.google.android.inputmethod.latin 2>/dev/null | grep -m1 versionName | sed 's/.*versionName=//' | tr -d '\r')
kv android_ver "$ANDROID_VER"; kv model "$MODEL"; kv chrome_ver "$CHROME_VER"; kv gboard_ver "$GBOARD_VER"
adb shell pm list packages > "$OUT/packages.txt" 2>&1
adb shell ime list -a > "$OUT/ime-list.txt" 2>&1; grep -E 'mId|mSettingsActivity' "$OUT/ime-list.txt" | head
adb shell settings get secure default_input_method | tee -a "$SUM"
snap home

# ---------- Gboard: add Japanese QWERTY ----------
log "=== Gboard setup"
adb shell am start -n com.google.android.inputmethod.latin/com.google.android.apps.inputmethod.latin.preference.SettingsActivity >/dev/null 2>&1
sleep 4; snap gboard-settings
if ! tap_text gboard-settings "Languages" contains; then
  adb shell am start -a android.settings.INPUT_METHOD_SETTINGS >/dev/null 2>&1; sleep 3; snap input-settings
  tap_text input-settings "On-screen keyboard" contains || true
  dump onscreen; tap_text onscreen "Gboard" contains || true
  dump gboard-settings2; tap_text gboard-settings2 "Languages" contains || true
fi
sleep 2; snap gboard-languages
tap_text gboard-languages "Add keyboard" contains || tap_desc gboard-languages "Add" || true
sleep 2; snap gboard-add
if tap_desc gboard-add "Search"; then
  adb shell input text Japanese; sleep 2; snap gboard-add-search
  tap_text gboard-add-search "Japanese" || tap_text gboard-add-search "Japanese" contains || true
else
  # scroll the list looking for Japanese
  for i in 1 2 3 4 5 6; do
    if tap_text gboard-add "Japanese"; then break; fi
    adb shell input swipe 540 1800 540 700 300; sleep 1; dump gboard-add
  done
fi
sleep 2; snap gboard-layout
tap_text gboard-layout "QWERTY" contains || true
dump gboard-layout2
log "12keys checked: $(python3 scripts/record/android/ui.py "$OUT/dumps/gboard-layout2.xml" checked '12' 2>/dev/null || echo '?')"
log "QWERTY checked: $(python3 scripts/record/android/ui.py "$OUT/dumps/gboard-layout2.xml" checked 'QWERTY' 2>/dev/null || echo '?')"
# If 12-key layout is also enabled, tapping it should uncheck it.
if [ "$(python3 scripts/record/android/ui.py "$OUT/dumps/gboard-layout2.xml" checked '12' 2>/dev/null)" = true ]; then
  tap_text gboard-layout2 "12" contains || true
fi
dump gboard-layout3; snap gboard-layout3
tap_text gboard-layout3 "Done" || true
sleep 2; snap gboard-after

# ---------- Chrome + capture page ----------
log "=== Chrome"
adb shell am start -a android.intent.action.VIEW -d 'http://127.0.0.1:8000/capture/' com.android.chrome >/dev/null 2>&1
sleep 5
for i in $(seq 1 10); do
  snap "chrome-fre-$i"
  if grep -q "IME Event Corpus" "$OUT/dumps/chrome-fre-$i.xml" 2>/dev/null; then log "capture page visible"; break; fi
  tapped=0
  for t in "Use without an account" "No thanks" "Don't allow" "Continue" "Got it" "Skip" "Not now" "Allow"; do
    if tap_text "chrome-fre-$i" "$t"; then tapped=1; break; fi
  done
  [ "$tapped" = 0 ] && { log "FRE: nothing to tap"; break; }
done
adb shell am start -a android.intent.action.VIEW -d 'http://127.0.0.1:8000/capture/' com.android.chrome >/dev/null 2>&1
sleep 5; snap capture-page
adb forward tcp:9222 localabstract:chrome_devtools_remote
node scripts/record/android/cdp.mjs list > "$OUT/cdp-targets.json" 2>"$OUT/cdp.log" && kv cdp ok || kv cdp fail
cat "$OUT/cdp-targets.json" 2>/dev/null | head -n 40
UA=$(cdp 'navigator.userAgent'); kv user_agent "$UA"
TITLE=$(cdp 'document.title'); kv page_title "$TITLE"

# ---------- typing experiment in #keyboard field ----------
kb_bounds(){ dump kb; python3 scripts/record/android/ui.py "$OUT/dumps/kb.xml" kbounds com.google.android.inputmethod.latin 2>/dev/null; }
# letter -> "row xfraction"
letter_pos(){ case "$1" in
  n) echo "2 0.70";; i) echo "0 0.75";; h) echo "1 0.60";; o) echo "0 0.85";;
esac }
tap_letter(){
  local row xf; read -r row xf <<<"$(letter_pos "$1")"
  local x y
  x=$(python3 -c "print(int($KB_L + ($KB_R-$KB_L)*$xf))")
  y=$(python3 -c "print(int($KB_T + ($KB_B-$KB_T)*(0.13+($row+0.5)*0.2175)))")
  log "tap letter $1 at $x $y"; adb shell input tap "$x" "$y"; sleep 0.6
}
tap_row3(){ # xf
  local x y
  x=$(python3 -c "print(int($KB_L + ($KB_R-$KB_L)*$1))")
  y=$(python3 -c "print(int($KB_T + ($KB_B-$KB_T)*(0.13+3.5*0.2175)))")
  log "tap row3 xf=$1 at $x $y"; adb shell input tap "$x" "$y"; sleep 1
}
key_nihon(){ for c in 42 37 36 43 42; do adb shell input keyevent $c; sleep 0.5; done; }
field_val(){ cdp 'document.getElementById("keyboard").value'; }
clear_field(){ cdp '(()=>{const e=document.getElementById("keyboard");e.focus();e.value="";return e.value})()' >/dev/null; sleep 1; }

experiment(){ # $1 = tap|key ; echoes value
  clear_field
  if [ "$1" = tap ]; then for l in n i h o n; do tap_letter $l; done; else key_nihon; fi
  sleep 1.5; snap "exp-$1"
  field_val
}
METHOD=""; CANDIDATE_TAP=no
for attempt in 1 2; do
  cdp 'document.getElementById("keyboard").focus()' >/dev/null; sleep 2
  snap "kb-focus-$attempt"
  # dismiss first-run keyboard popups if present
  for t in "Got it" "OK" "Not now" "No thanks"; do tap_text "kb-focus-$attempt" "$t" && break; done
  read -r KB_L KB_T KB_R KB_B <<<"$(kb_bounds)"
  if [ -z "${KB_L:-}" ]; then read -r W H <<<"$(adb shell wm size | sed 's/.*: //;s/x/ /' | tr -d '\r')"; KB_L=0; KB_R=$W; KB_T=$((H*55/100)); KB_B=$H; fi
  kv "kb_bounds_$attempt" "$KB_L,$KB_T,$KB_R,$KB_B"
  V=$(experiment tap); kv "exp_tap_value_$attempt" "$V"
  if echo "$V" | python3 -c "import sys,re; sys.exit(0 if re.search(r'[\u3040-\u30ff\u4e00-\u9fff]', sys.stdin.read()) else 1)"; then METHOD=tap; break; fi
  if [ "$attempt" = 1 ]; then
    log "tap experiment no kana; trying language switch (globe key)"
    cdp 'document.getElementById("keyboard").focus()' >/dev/null; sleep 1
    tap_row3 0.14; sleep 1; snap after-globe
    # if a language menu appeared, pick Japanese
    tap_text after-globe "日本語" contains || true
    sleep 1; snap after-lang-switch
    read -r KB_L KB_T KB_R KB_B <<<"$(kb_bounds)"
    [ -z "${KB_L:-}" ] && { KB_L=0; KB_R=1080; KB_T=1320; KB_B=2400; }
  fi
done
if [ -z "$METHOD" ]; then
  V=$(experiment key); kv exp_key_value "$V"
  if echo "$V" | python3 -c "import sys,re; sys.exit(0 if re.search(r'[\u3040-\u30ff\u4e00-\u9fff]', sys.stdin.read()) else 1)"; then METHOD=keyevent; fi
fi
kv method "${METHOD:-none}"
# candidate visible? (dump from last experiment)
LAST_EXP=$(ls -t "$OUT"/dumps/exp-*.xml | head -1)
if python3 scripts/record/android/ui.py "$LAST_EXP" find "日本" --contains >/dev/null 2>&1; then CANDIDATE_TAP=yes; fi
kv candidate_tap "$CANDIDATE_TAP"
if [ -z "$METHOD" ]; then log "FAIL: no kana from tap or keyevent"; exit 1; fi
if [ "$CANDIDATE_TAP" = yes ]; then TASK=ja-tap-candidate; else TASK=ja-confirm-then-submit; fi
kv task "$TASK"

# ---------- record ----------
CHROME_MAJOR=$(echo "$CHROME_VER" | cut -d. -f1)
cat > "$OUT/meta.json" <<EOF
{"os":"Android $ANDROID_VER (emulator)","browser":"Chrome $CHROME_VER","browserMajor":"$CHROME_MAJOR","androidVer":"$ANDROID_VER","ime":"Gboard (Japanese)","imeSlug":"gboard","device":"Android Emulator (google_apis_playstore x86_64)","task":"$TASK"}
EOF
cdp "(()=>{const s=(id,v)=>{const e=document.getElementById(id);e.value=v;e.dispatchEvent(new Event('input',{bubbles:true}));e.dispatchEvent(new Event('change',{bubbles:true}))};
s('language','ja');s('os','Android $ANDROID_VER (emulator)');s('browser','Chrome $CHROME_VER');
s('ime','Gboard (Japanese)');s('device','Android Emulator (google_apis_playstore x86_64)');
s('keyboard','on-screen');s('task','$TASK');return document.getElementById('task').value})()"
cdp 'document.getElementById("start").click(); document.getElementById("status").textContent'
sleep 2; snap rec-start
read -r KB_L KB_T KB_R KB_B <<<"$(kb_bounds)"
[ -z "${KB_L:-}" ] && { KB_L=0; KB_R=1080; KB_T=1320; KB_B=2400; }
kv kb_bounds_rec "$KB_L,$KB_T,$KB_R,$KB_B"
if [ "$METHOD" = tap ]; then for l in n i h o n; do tap_letter $l; done; else key_nihon; fi
sleep 2; snap rec-typed
kv box_value_typed "$(cdp 'document.getElementById("box").value')"
if [ "$CANDIDATE_TAP" = yes ]; then
  tap_text rec-typed "日本" contains || tap_text rec-typed "日本" || true
  sleep 1.5; snap rec-candidate
  kv box_value_candidate "$(cdp 'document.getElementById("box").value')"
  if [ "$METHOD" = tap ]; then tap_row3 0.92; else adb shell input keyevent 66; sleep 1; fi
else
  if [ "$METHOD" = tap ]; then tap_row3 0.45; else adb shell input keyevent 62; sleep 1; fi
  snap rec-converted
  kv box_value_converted "$(cdp 'document.getElementById("box").value')"
  if [ "$METHOD" = tap ]; then tap_row3 0.92; tap_row3 0.92; else adb shell input keyevent 66; sleep 1; adb shell input keyevent 66; sleep 1; fi
fi
sleep 1.5; snap rec-done
kv box_value_final "$(cdp 'document.getElementById("box").value')"
cdp 'document.getElementById("stop").click(); document.getElementById("status").textContent'
sleep 1
cdp 'document.getElementById("out").textContent' > "$OUT/raw.json"
wc -c "$OUT/raw.json"; head -c 600 "$OUT/raw.json"; echo
node scripts/record/android/finalize.mjs "$OUT/raw.json" "$OUT/meta.json" "$OUT" | tee "$OUT/finalize.json"
RC=${PIPESTATUS[0]}
kv finalize_rc "$RC"
[ "$RC" = 0 ] && npm run validate && npm test 2>&1 | tail -5
exit "$RC"
