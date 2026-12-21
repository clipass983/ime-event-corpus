#!/usr/bin/env bash
# Set up Xvfb + fcitx5 (mozc/hangul/pinyin) and record VM traces.
# Keystrokes are xdotool OS-level input through the real IME; see record.mjs.
set -u
cd "$(dirname "$0")/../../.."
export RECORD_OUT="${RECORD_OUT:-$PWD/out}"
mkdir -p "$RECORD_OUT"
exec > >(tee -a "$RECORD_OUT/run.log") 2>&1

echo "== versions =="
uname -a; cat /etc/os-release | head -3
google-chrome --version || true
"${FIREFOX_BIN:-firefox}" --version || true
fcitx5 --version || true
node --version
ls /usr/share/fcitx5/inputmethod/ || true
ls /usr/lib/x86_64-linux-gnu/gtk-3.0/3.0.0/immodules/ 2>/dev/null || true

echo "== Xvfb / dbus / window manager =="
export DISPLAY=:99
Xvfb :99 -screen 0 1400x1200x24 >"$RECORD_OUT/xvfb.log" 2>&1 &
for i in $(seq 1 30); do xdotool getdisplaygeometry >/dev/null 2>&1 && break; sleep 0.5; done
xdotool getdisplaygeometry || true
eval "$(dbus-launch --sh-syntax)"
echo "DBUS_SESSION_BUS_ADDRESS=$DBUS_SESSION_BUS_ADDRESS"
openbox >"$RECORD_OUT/openbox.log" 2>&1 &
sleep 1

echo "== fcitx5 profile =="
mkdir -p ~/.config/fcitx5
cat > ~/.config/fcitx5/profile <<'EOF'
[Groups/0]
Name=Default
Default Layout=us
DefaultIM=mozc

[Groups/0/Items/0]
Name=keyboard-us
Layout=

[Groups/0/Items/1]
Name=mozc
Layout=

[Groups/0/Items/2]
Name=hangul
Layout=

[Groups/0/Items/3]
Name=pinyin
Layout=

[GroupOrder]
0=Default
EOF
cat ~/.config/fcitx5/profile

export GTK_IM_MODULE=fcitx
export QT_IM_MODULE=fcitx
export XMODIFIERS=@im=fcitx
export SDL_IM_MODULE=fcitx
export GLFW_IM_MODULE=ibus

fcitx5 --disable=wayland >"$RECORD_OUT/fcitx5.log" 2>&1 &
for i in $(seq 1 40); do fcitx5-remote >/dev/null 2>&1 && break; sleep 0.5; done
echo "fcitx5-remote state: $(fcitx5-remote 2>&1) current: $(fcitx5-remote -n 2>&1)"
fcitx5-remote -s mozc; fcitx5-remote -o; sleep 1
echo "after select mozc: state=$(fcitx5-remote 2>&1) current=$(fcitx5-remote -n 2>&1)"
# Mozc server may need a moment on first start.
pgrep -a mozc || true
pgrep -a fcitx5 || true

echo "== record =="
node scripts/record/linux/record.mjs
code=$?
echo "record.mjs exit=$code"
echo "== fcitx5 log tail =="; tail -50 "$RECORD_OUT/fcitx5.log" || true
ls -la "$RECORD_OUT"
cat "$RECORD_OUT/status.txt" 2>/dev/null || true
exit $code
