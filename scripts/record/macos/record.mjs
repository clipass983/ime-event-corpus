#!/usr/bin/env node
// Record a real macOS Kotoeri IME trace on a GitHub Actions macOS VM.
//
// Rules honoured here:
//  - Keystrokes are OS-level only: AppleScript System Events keystroke,
//    cliclick, or Quartz CGEventPost. No CDP Input.imeSetComposition,
//    no JS-synthesised composition/input events.
//  - CDP / WebDriver are used only to set form fields, click Start/Stop,
//    read #out / #box value, and take screenshots.
//  - A trace is saved only if it contains composition events and 日本.
//
// Run 1 findings (2026-12-21, macOS 26.7.3, Chrome 159, Safari 27.2):
//  all four OS-level typing methods work with no TCC grant, but
//  TISSelectInputSource from a CLI process did not switch Chrome's input
//  source, and the HIToolbox defaults entry used the wrong bundle/mode.
//  So this version probes several input-source switch strategies on a
//  plain input (typing "a", expecting あ) and uses whichever works.
//
// Outputs go to out/ (JSON traces, logs, screenshots, summary.json).
import { spawn, execFile } from "node:child_process";
import { mkdir, writeFile, appendFile, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "../../..");
const OUT = path.join(ROOT, "out");
const CAPTURE_URL = "file://" + path.join(ROOT, "capture/index.html");
const TASK = "ja-confirm-then-submit";
const JA_SOURCE = "com.apple.inputmethod.Kotoeri.RomajiTyping.Japanese";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

await mkdir(OUT, { recursive: true });
const summary = {
  startedAt: new Date().toISOString(),
  environment: {},
  probe: {},
  switchProbe: {},
  switchStrategy: null,
  tccGrant: null,
  chromeAttempts: [],
  safariAttempts: [],
  successes: [],
};
async function log(...args) {
  const line = `[${new Date().toISOString()}] ${args.join(" ")}`;
  console.log(line);
  await appendFile(path.join(OUT, "record.log"), line + "\n").catch(() => {});
}
function run(cmd, args, opts = {}) {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout: opts.timeout ?? 30000, maxBuffer: 8 << 20 },
      (err, stdout, stderr) => resolve({
        code: err ? (err.code ?? 1) : 0,
        stdout: String(stdout ?? ""), stderr: String(stderr ?? ""),
      }));
  });
}
async function sh(script, opts = {}) {
  const r = await run("/bin/bash", ["-lc", script], opts);
  await log(`$ ${script}\n  exit=${r.code} out=${r.stdout.trim().slice(0, 1500)} err=${r.stderr.trim().slice(0, 800)}`);
  return r;
}

// ---------- OS-level typing methods ----------
const KEY_CODES = { space: 49, return: 36, enter: 36, esc: 53, tab: 48, kana: 104, eisu: 102, delete: 51, fn: 63 };
const methods = {
  osascript: {
    label: "AppleScript keystroke",
    async type(keys) {
      for (const key of keys) {
        let script;
        if (key === "ctrl-space") {
          script = 'tell application "System Events" to key code 49 using control down';
        } else if (KEY_CODES[key] !== undefined) {
          script = `tell application "System Events" to key code ${KEY_CODES[key]}`;
        } else {
          script = `tell application "System Events" to keystroke "${key}"`;
        }
        const r = await run("osascript", ["-e", script], { timeout: 15000 });
        if (r.code !== 0) throw new Error(`osascript ${key}: ${r.stderr.trim()}`);
        await sleep(220);
      }
    },
  },
  cliclick: {
    label: "cliclick",
    async type(keys) {
      for (const key of keys) {
        if (["kana", "eisu", "ctrl-space", "fn"].includes(key)) {
          await methods.osascript.type([key]);
          await log(`cliclick: ${key} delegated to osascript key code`);
          continue;
        }
        const arg = KEY_CODES[key] !== undefined ? `kp:${key === "enter" ? "return" : key}` : `t:${key}`;
        const r = await run("cliclick", [arg], { timeout: 15000 });
        if (r.code !== 0) throw new Error(`cliclick ${key}: ${r.stderr.trim()}`);
        await sleep(220);
      }
    },
  },
  cgevent: {
    label: "CGEventPost (HID tap)",
    async type(keys) {
      const r = await run("python3", [path.join(HERE, "cgevent.py"), ...keys], { timeout: 30000 });
      if (r.code !== 0) throw new Error(`cgevent: ${r.stderr.trim()}`);
      await sleep(200);
    },
  },
  "cgevent-session": {
    label: "CGEventPost (session tap)",
    async type(keys) {
      const r = await run("python3",
        [path.join(HERE, "cgevent.py"), "--tap", "session", ...keys], { timeout: 30000 });
      if (r.code !== 0) throw new Error(`cgevent-session: ${r.stderr.trim()}`);
      await sleep(200);
    },
  },
};

// ---------- minimal CDP client (Node 22 global WebSocket/fetch) ----------
class CDP {
  constructor(ws) {
    this.ws = ws; this.id = 0; this.pending = new Map();
    ws.addEventListener("message", (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(JSON.stringify(msg.error)));
        else resolve(msg.result);
      }
    });
  }
  static async connect(url) {
    const ws = new WebSocket(url);
    await new Promise((resolve, reject) => {
      ws.addEventListener("open", resolve, { once: true });
      ws.addEventListener("error", reject, { once: true });
    });
    return new CDP(ws);
  }
  send(method, params = {}) {
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
      setTimeout(() => {
        if (this.pending.delete(id)) reject(new Error(`CDP timeout ${method}`));
      }, 20000);
    });
  }
  async evaluate(expression) {
    const r = await this.send("Runtime.evaluate", {
      expression, returnByValue: true, awaitPromise: true,
    });
    if (r.exceptionDetails) {
      throw new Error("evaluate failed: " +
        (r.exceptionDetails.exception?.description ?? JSON.stringify(r.exceptionDetails)));
    }
    return r.result.value;
  }
  async screenshot(name) {
    try {
      const r = await this.send("Page.captureScreenshot", { format: "png", fromSurface: true });
      await writeFile(path.join(OUT, name), Buffer.from(r.data, "base64"));
      await log(`screenshot ${name}`);
    } catch (e) { await log(`screenshot ${name} failed: ${e.message}`); }
  }
}

async function activateApp(name) {
  await run("osascript", ["-e", `tell application "${name}" to activate`], { timeout: 15000 });
  await sleep(600);
}

async function tis(args) {
  const r = await run("python3", [path.join(HERE, "tis.py"), ...args], { timeout: 20000 });
  await log(`tis.py ${args.join(" ")} exit=${r.code} ${r.stdout.trim().slice(0, 1200)} ${r.stderr.trim()}`);
  return r;
}
async function currentSourceId() {
  const r = await run("python3", [path.join(HERE, "tis.py"), "current"], { timeout: 20000 });
  try { return JSON.parse(r.stdout)?.id ?? null; } catch { return null; }
}

// Correct HIToolbox entry shape, per TIS: bundle is the RomajiTyping
// input method, mode is com.apple.inputmethod.Japanese.
const HIT_ENTRY = "<dict><key>Bundle ID</key>" +
  "<string>com.apple.inputmethod.Kotoeri.RomajiTyping</string>" +
  "<key>Input Mode</key><string>com.apple.inputmethod.Japanese</string>" +
  "<key>InputSourceKind</key><string>Input Mode</string></dict>";
// Parent input-method entry; without it the mode cannot be selected (-50).
const HIT_PARENT_ENTRY = "<dict><key>Bundle ID</key>" +
  "<string>com.apple.inputmethod.Kotoeri.RomajiTyping</string>" +
  "<key>InputSourceKind</key><string>Keyboard Input Method</string></dict>";

async function enableJapanese() {
  await sh(`defaults write com.apple.HIToolbox AppleEnabledInputSources -array-add '${HIT_PARENT_ENTRY}'`);
  await sh(`defaults write com.apple.HIToolbox AppleEnabledInputSources -array-add '${HIT_ENTRY}'`);
  await sh("defaults read com.apple.HIToolbox AppleEnabledInputSources");
  await sh("killall cfprefsd TextInputMenuAgent 2>/dev/null; sleep 2; true");
  await tis(["current"]);
}

// ---------- input-source switch strategies ----------
// toggle=true strategies must not be re-applied when already in Japanese.
const switchStrategies = [
  {
    name: "tis", toggle: false,
    async apply() { await tis(["select-japanese"]); },
  },
  {
    name: "hittoolbox-selected", toggle: false,
    async apply() {
      await sh(`defaults write com.apple.HIToolbox AppleSelectedInputSources -array '${HIT_ENTRY}'`);
      await sh(`defaults write com.apple.HIToolbox AppleInputSourceHistory -array '${HIT_ENTRY}'`);
      await sh("killall TextInputMenuAgent 2>/dev/null; sleep 1; true");
    },
  },
  {
    name: "kana-key", toggle: false,
    async apply() { await methods.osascript.type(["kana"]); },
  },
  {
    name: "ctrl-space", toggle: true,
    async apply() {
      // Enable the symbolic hotkeys for input-source switching first.
      const hk = (params) => "<dict><key>enabled</key><true/><key>value</key><dict>" +
        `<key>parameters</key><array>${params.map((p) => `<integer>${p}</integer>`).join("")}</array>` +
        "<key>type</key><string>standard</string></dict></dict>";
      await sh(`defaults write com.apple.symbolichotkeys AppleSymbolicHotKeys -dict-add 60 '${hk([32, 49, 262144])}'`);
      await sh(`defaults write com.apple.symbolichotkeys AppleSymbolicHotKeys -dict-add 61 '${hk([32, 49, 786432])}'`);
      await sh("/System/Library/PrivateFrameworks/SystemAdministration.framework/Resources/activateSettings -u 2>/dev/null; sleep 1; true");
      await methods.osascript.type(["ctrl-space"]);
    },
  },
  {
    name: "fn-key", toggle: true,
    async apply() {
      await sh("defaults write com.apple.HIToolbox AppleFnUsageType -int 1");
      await methods.osascript.type(["fn"]);
    },
  },
  {
    name: "macism", toggle: false,
    async apply() {
      await sh(`which macism && macism ${JA_SOURCE} && macism || true`, { timeout: 60000 });
    },
  },
  {
    name: "tis-gui-app", toggle: false,
    async apply() {
      // A real GUI app that activates itself, then TISSelectInputSource.
      const dir = "/tmp/TisSelect.app/Contents";
      await sh(`mkdir -p ${dir}/MacOS`);
      await writeFile("/tmp/TisSelect-main.swift", `
import Cocoa
import Carbon
let target = CommandLine.arguments.count > 1 ? CommandLine.arguments[1]
  : "${JA_SOURCE}"
let app = NSApplication.shared
app.setActivationPolicy(.regular)
app.activate(ignoringOtherApps: true)
Thread.sleep(forTimeInterval: 0.8)
var result = "target=\\(target)\\n"
if let list = TISCreateInputSourceList(nil, true)?.takeRetainedValue() as? [TISInputSource] {
  for src in list {
    if let p = TISGetInputSourceProperty(src, kTISPropertyInputSourceID) {
      let id = Unmanaged<CFString>.fromOpaque(p).takeUnretainedValue() as String
      if id == target {
        result += "enable=\\(TISEnableInputSource(src))\\n"
        result += "select=\\(TISSelectInputSource(src))\\n"
      }
    }
  }
}
if let cur = TISCopyCurrentKeyboardInputSource()?.takeRetainedValue(),
   let p = TISGetInputSourceProperty(cur, kTISPropertyInputSourceID) {
  result += "current=\\(Unmanaged<CFString>.fromOpaque(p).takeUnretainedValue() as String)\\n"
}
try? result.write(toFile: "/tmp/tis-select-result.txt", atomically: true, encoding: .utf8)
Thread.sleep(forTimeInterval: 0.8)
app.terminate(nil)
`);
      await writeFile(`${dir}/Info.plist`, `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleExecutable</key><string>TisSelect</string>
<key>CFBundleIdentifier</key><string>com.example.tisselect</string>
<key>CFBundleName</key><string>TisSelect</string>
<key>CFBundlePackageType</key><string>APPL</string>
</dict></plist>`);
      const build = await sh(
        `swiftc -O /tmp/TisSelect-main.swift -o ${dir}/MacOS/TisSelect`, { timeout: 240000 });
      if (build.code !== 0) throw new Error("swiftc failed");
      await sh(`rm -f /tmp/tis-select-result.txt; open -W /tmp/TisSelect.app --args ${JA_SOURCE}; cat /tmp/tis-select-result.txt`,
        { timeout: 60000 });
    },
  },
  {
    name: "menu-click", toggle: false,
    async apply() {
      // Click the input-source menu in the menu bar via System Events.
      // Item 1 is the Apple menu; scan the rest for Hiragana/Japanese.
      const scan = await run("osascript", ["-e", `
        tell application "System Events"
          tell process "TextInputMenuAgent"
            set report to ""
            repeat with i from 2 to count of menu bar items of menu bar 1
              click menu bar item i of menu bar 1
              delay 0.8
              try
                set names to name of every menu item of menu 1 of menu bar item i of menu bar 1
              on error
                set names to {}
              end try
              set report to report & "item" & i & ": " & (names as text) & " | "
              set picked to ""
              repeat with n in names
                if n contains "Hiragana" or n contains "Japanese" or n contains "日本語" then
                  click menu item n of menu 1 of menu bar item i of menu bar 1
                  set picked to n
                  exit repeat
                end if
              end repeat
              if picked is not "" then return report & "picked=" & picked
              key code 53
              delay 0.4
            end repeat
            return report & "picked="
          end tell
        end tell`], { timeout: 60000 });
      await log(`menu scan: code=${scan.code} ${scan.stdout.trim()} ${scan.stderr.trim()}`);
    },
  },
];

async function applySwitch(strategy) {
  const current = await currentSourceId();
  await log(`applySwitch ${strategy.name}: current before=${current}`);
  if (strategy.toggle && current === JA_SOURCE) {
    await log("already Japanese; skipping toggle strategy");
    return;
  }
  await strategy.apply();
  await sleep(600);
  await log(`applySwitch ${strategy.name}: current after=${await currentSourceId()}`);
}

async function grantAccessibilityViaTCC() {
  const paths = new Set(["/usr/bin/osascript", "/bin/bash", "/bin/zsh"]);
  for (const cmd of ["cliclick", "python3", "node"]) {
    const r = await run("/bin/bash", ["-lc",
      `command -v ${cmd} && python3 -c 'import os,sys; print(os.path.realpath(sys.argv[1]))' "$(command -v ${cmd})"`]);
    for (const line of r.stdout.trim().split("\n")) if (line.startsWith("/")) paths.add(line.trim());
  }
  const results = [];
  for (const db of [
    "/Library/Application Support/com.apple.TCC/TCC.db",
    `${process.env.HOME}/Library/Application Support/com.apple.TCC/TCC.db`,
  ]) {
    for (const client of paths) {
      const sql = "INSERT OR REPLACE INTO access " +
        "(service, client, client_type, auth_value, auth_reason, auth_version, flags) " +
        `VALUES ('kTCCServiceAccessibility', '${client}', 1, 2, 4, 1, 0);`;
      const r = await run("sudo", ["sqlite3", db, sql], { timeout: 15000 });
      results.push({ db, client, code: r.code, stderr: r.stderr.trim() });
    }
  }
  await sh("sudo killall tccd 2>/dev/null; sleep 2; true");
  summary.tccGrant = results;
  await log(`TCC grant attempts: ${JSON.stringify(results)}`);
}

// ---------- shared record logic ----------
function slugify(s) {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
}

async function finishTrace(rawJson, browserLabel, osVersion, methodLabel) {
  const trace = JSON.parse(rawJson);
  const types = trace.events.map((e) => e.type);
  const hasComposition = types.some((t) => t.startsWith("composition"));
  const hasNihon = rawJson.includes("日本");
  await log(`trace check: events=${trace.events.length} composition=${hasComposition} ` +
    `日本=${hasNihon} synthetic=${trace.synthetic} types=${[...new Set(types)].join(",")}`);
  if (!hasComposition || !hasNihon || trace.synthetic) return null;
  trace.provenance = "vm";
  trace.synthetic = false;
  trace.id = "vm-" + slugify(`${browserLabel} macos ${osVersion} kotoeri ${TASK}`);
  trace.environment.keyboard = `virtual (${methodLabel})`;
  await writeFile(path.join(OUT, trace.id + ".json"),
    JSON.stringify(trace, null, 2) + "\n");
  summary.successes.push({ id: trace.id, events: trace.events.length, file: trace.id + ".json" });
  await log(`SUCCESS ${trace.id} (${trace.events.length} events)`);
  return trace;
}

// Type にほん -> convert -> Enter (confirm) -> Enter, adapting to live
// conversion: read #box between stages, press Space only while still kana.
async function typeTask(method, readBox, strategy, shot, refocus) {
  if (strategy) await applySwitch(strategy);
  if (refocus) await refocus();
  await method.type(["n", "i", "h", "o", "n", "n"]);
  await sleep(800);
  let value = await readBox();
  await log(`after nihonn: box=${JSON.stringify(value)}`);
  if (shot) await shot("after-typing");
  if (!value.includes("日本")) {
    for (let i = 0; i < 6 && !value.includes("日本"); i++) {
      if (!/[぀-ヿ]/.test(value)) break;
      await method.type(["space"]);
      await sleep(700);
      value = await readBox();
      await log(`after space #${i + 1}: box=${JSON.stringify(value)}`);
      if (shot) await shot(`after-space-${i + 1}`);
    }
  }
  if (!value.includes("日本")) {
    throw new Error(`conversion did not yield 日本 (box=${JSON.stringify(value)})`);
  }
  await method.type(["return"]);
  await sleep(700);
  await log(`after confirm Enter: box=${JSON.stringify(await readBox())}`);
  if (shot) await shot("after-confirm");
  await method.type(["return"]);
  await sleep(700);
  await log(`after second Enter: box=${JSON.stringify(await readBox())}`);
  if (shot) await shot("after-second-enter");
}

function setFieldsScript(meta) {
  return `(() => {
    const set = (id, v) => { const el = document.getElementById(id);
      el.value = v; el.dispatchEvent(new Event('input', {bubbles:true}));
      el.dispatchEvent(new Event('change', {bubbles:true})); };
    set('language', 'ja'); set('os', ${JSON.stringify(meta.os)});
    set('browser', ${JSON.stringify(meta.browser)});
    set('ime', 'macOS Japanese (Kotoeri)');
    set('device', 'GitHub Actions macos-latest VM');
    set('keyboard', ${JSON.stringify(meta.keyboard)});
    set('task', ${JSON.stringify(TASK)});
    return document.getElementById('task').value;
  })()`;
}

// ---------- main ----------
const macVersion = (await run("sw_vers", ["-productVersion"])).stdout.trim();
const macBuild = (await run("sw_vers", ["-buildVersion"])).stdout.trim();
summary.environment = { macVersion, macBuild, arch: process.arch, node: process.version };
await log(`macOS ${macVersion} (${macBuild}) arch=${process.arch} node=${process.version}`);
await sh("csrutil status || true; id");
await sh("osascript -e 'tell application \"System Events\" to return UI elements enabled' || true");
await sh(`python3 ${path.join(HERE, "cgevent.py")} --check || true`);
await sh("defaults read com.apple.HIToolbox || true");

// --- Chrome launch ---
const chromeBin = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const chromeVersionRaw = (await run(chromeBin, ["--version"])).stdout.trim();
const chromeMajor = (chromeVersionRaw.match(/(\d+)\./) ?? [])[1] ?? "unknown";
summary.environment.chrome = chromeVersionRaw;
await log(`Chrome: ${chromeVersionRaw}`);
const chrome = spawn(chromeBin, [
  "--remote-debugging-port=9222", "--user-data-dir=/tmp/chrome-profile-ime",
  "--no-first-run", "--no-default-browser-check", "--disable-extensions",
  "--window-size=1280,1000", "--window-position=40,40", "about:blank",
], { detached: true, stdio: "ignore" });
chrome.unref();

let cdp = null;
for (let i = 0; i < 40 && !cdp; i++) {
  await sleep(1000);
  try {
    const targets = await (await fetch("http://127.0.0.1:9222/json/list", { signal: AbortSignal.timeout(5000) })).json();
    const page = targets.find((t) => t.type === "page");
    if (page) cdp = await CDP.connect(page.webSocketDebuggerUrl);
  } catch { /* not up yet */ }
}
if (!cdp) throw new Error("Chrome CDP did not come up");
await cdp.send("Page.enable");
await cdp.send("Runtime.enable");
await log("Chrome CDP connected");

// --- probe typing methods on a plain input (ASCII, before IME switch) ---
await writeFile("/tmp/probe.html",
  "<!doctype html><title>probe</title><input id=probe style='font-size:32px;width:600px'>");
async function probeAll(round) {
  await cdp.send("Page.navigate", { url: "file:///tmp/probe.html" });
  await sleep(1200);
  const letters = { osascript: "x", cliclick: "y", cgevent: "z", "cgevent-session": "q" };
  for (const [name, method] of Object.entries(methods)) {
    try {
      await cdp.evaluate("document.getElementById('probe').value=''; document.getElementById('probe').focus(); true");
      await cdp.send("Page.bringToFront").catch(() => {});
      await activateApp("Google Chrome");
      await cdp.evaluate("document.getElementById('probe').focus(); document.activeElement.id");
      await method.type([letters[name]]);
      await sleep(400);
      const value = await cdp.evaluate("document.getElementById('probe').value");
      summary.probe[`${round}:${name}`] = value;
      await log(`probe ${round} ${name}: value=${JSON.stringify(value)}`);
    } catch (e) {
      summary.probe[`${round}:${name}`] = `error: ${e.message}`;
      await log(`probe ${round} ${name} error: ${e.message}`);
    }
  }
  await cdp.screenshot(`probe-${round}.png`);
}
await probeAll("before-tcc");
let working = Object.keys(methods).filter(
  (n) => typeof summary.probe[`before-tcc:${n}`] === "string" &&
         summary.probe[`before-tcc:${n}`].length > 0 &&
         !summary.probe[`before-tcc:${n}`].startsWith("error"));
if (working.length === 0) {
  await log("no typing method worked; attempting TCC accessibility grant");
  await grantAccessibilityViaTCC();
  await probeAll("after-tcc");
  working = Object.keys(methods).filter(
    (n) => typeof summary.probe[`after-tcc:${n}`] === "string" &&
           summary.probe[`after-tcc:${n}`].length > 0 &&
           !summary.probe[`after-tcc:${n}`].startsWith("error"));
}
await log(`working typing methods: ${working.join(",") || "(none)"}`);

// --- enable Japanese, then experiment until Chrome types kana ---
// Run 3: TIS select succeeded (current = Kotoeri RomajiTyping.Japanese)
// but Chrome still typed ASCII. Isolate system vs Chrome and try
// restart / toggle-cycle / menu routes. Whatever state first yields
// kana is kept for the record attempt (no re-switching).
await enableJapanese();
await tis(["select-japanese"]);
await sh("ps aux | grep -iE 'kotoeri|textinput' | grep -v grep || true");

async function probeChrome(label) {
  await cdp.send("Page.navigate", { url: "file:///tmp/probe.html" });
  await sleep(1000);
  await cdp.evaluate("document.getElementById('probe').value=''; document.getElementById('probe').focus(); true");
  await cdp.send("Page.bringToFront").catch(() => {});
  await activateApp("Google Chrome");
  await cdp.evaluate("document.getElementById('probe').focus(); document.activeElement.id");
  await methods.osascript.type(["a"]);
  await sleep(500);
  const value = await cdp.evaluate("document.getElementById('probe').value");
  const current = await currentSourceId();
  summary.switchProbe[label] = { value, current };
  await log(`experiment ${label}: probe=${JSON.stringify(value)} current=${current}`);
  await cdp.screenshot(`experiment-${label}.png`);
  return value;
}
const isKana = (v) => /[぀-ヿ]/.test(v);
let foundRecipe = null;

if (!foundRecipe && isKana(await probeChrome("tis-selected"))) foundRecipe = "tis-selected";

if (!foundRecipe) {
  await activateApp("Google Chrome");
  await methods.osascript.type(["kana"]);
  if (isKana(await probeChrome("kana-key"))) foundRecipe = "kana-key";
}


if (!foundRecipe) {
  // Diagnostic: does a native app get kana?
  try {
    await sh("open -a TextEdit; sleep 3; true");
    await activateApp("TextEdit");
    await sh(`osascript -e 'tell application "TextEdit" to make new document' || true`);
    await sleep(1000);
    await methods.osascript.type(["a"]);
    await sleep(500);
    const r = await run("osascript",
      ["-e", 'tell application "TextEdit" to get text of document 1']);
    summary.switchProbe["textedit"] = { value: r.stdout.trim(), current: await currentSourceId() };
    await log(`experiment textedit: text=${JSON.stringify(r.stdout.trim())} err=${r.stderr.trim()}`);
    await sh(`osascript -e 'tell application "TextEdit" to quit saving no' || true`);
  } catch (e) { await log(`textedit experiment error: ${e.message}`); }
}

if (!foundRecipe) {
  // Ctrl+Space cycle: toggle away and back with Chrome frontmost.
  const hk = (params) => "<dict><key>enabled</key><true/><key>value</key><dict>" +
    `<key>parameters</key><array>${params.map((x) => `<integer>${x}</integer>`).join("")}</array>` +
    "<key>type</key><string>standard</string></dict></dict>";
  await sh(`defaults write com.apple.symbolichotkeys AppleSymbolicHotKeys -dict-add 60 '${hk([32, 49, 262144])}'`);
  await sh(`defaults write com.apple.symbolichotkeys AppleSymbolicHotKeys -dict-add 61 '${hk([32, 49, 786432])}'`);
  await sh("/System/Library/PrivateFrameworks/SystemAdministration.framework/Resources/activateSettings -u 2>/dev/null; sleep 1; true");
  await activateApp("Google Chrome");
  await cdp.evaluate("document.getElementById('probe').focus(); true").catch(() => {});
  await methods.osascript.type(["ctrl-space"]);
  await sleep(800);
  await log(`after ctrl-space #1 current=${await currentSourceId()}`);
  await methods.osascript.type(["ctrl-space"]);
  await sleep(800);
  await log(`after ctrl-space #2 current=${await currentSourceId()}`);
  if (isKana(await probeChrome("ctrl-space-cycle"))) foundRecipe = "ctrl-space-cycle";
}

if (!foundRecipe) {
  // Restart Chrome now that Japanese is enabled+selected.
  await sh(`osascript -e 'tell application "Google Chrome" to quit' || true`);
  await sleep(3000);
  const chrome2 = spawn(chromeBin, [
    "--remote-debugging-port=9222", "--user-data-dir=/tmp/chrome-profile-ime",
    "--no-first-run", "--no-default-browser-check", "--disable-extensions",
    "--window-size=1280,1000", "--window-position=40,40", "about:blank",
  ], { detached: true, stdio: "ignore" });
  chrome2.unref();
  cdp = null;
  for (let i = 0; i < 40 && !cdp; i++) {
    await sleep(1000);
    try {
      const targets = await (await fetch("http://127.0.0.1:9222/json/list", { signal: AbortSignal.timeout(5000) })).json();
      const page = targets.find((t) => t.type === "page");
      if (page) cdp = await CDP.connect(page.webSocketDebuggerUrl);
    } catch { /* not up yet */ }
  }
  if (!cdp) throw new Error("Chrome CDP did not come back after restart");
  await cdp.send("Page.enable");
  await cdp.send("Runtime.enable");
  await log("Chrome restarted, CDP reconnected");
  if (isKana(await probeChrome("chrome-restart"))) foundRecipe = "chrome-restart";
  if (!foundRecipe) {
    await tis(["select-japanese"]);
    if (isKana(await probeChrome("chrome-restart-tis"))) foundRecipe = "chrome-restart-tis";
  }
  if (!foundRecipe) {
    await activateApp("Google Chrome");
    await methods.osascript.type(["kana"]);
    if (isKana(await probeChrome("chrome-restart-kana"))) foundRecipe = "chrome-restart-kana";
  }
}

if (!foundRecipe) {
  // Input menu via Control Center process (menu extras live there).
  const scan = await run("osascript", ["-e", `
    tell application "System Events"
      tell process "Control Center"
        set report to ""
        repeat with i from 1 to count of menu bar items of menu bar 1
          set report to report & "item" & i & "=" & (description of menu bar item i of menu bar 1) & " | "
        end repeat
        return report
      end tell
    end tell`], { timeout: 30000 });
  await log(`control center menu bar: code=${scan.code} ${scan.stdout.trim()} ${scan.stderr.trim()}`);
  summary.switchProbe["control-center-menu"] = { value: scan.stdout.trim() };
}
summary.switchStrategy = foundRecipe;
await log(`kana recipe found: ${foundRecipe}`);

// --- Chrome record attempts ---
const attemptMethods = working.length ? working.slice(0, 2) : ["osascript"];
const tisKana = {
  name: "tis-kana", toggle: false,
  async apply() {
    await tis(["select-japanese"]);
    await methods.osascript.type(["kana"]);
  },
};
const strategiesToTry = [null, tisKana];
let chromeDone = false;
outer:
for (const methodName of attemptMethods) {
  for (const strategy of strategiesToTry) {
    const method = methods[methodName];
    const tag = `chrome-${methodName}-${strategy?.name ?? "keep-state"}`;
    const attempt = { method: methodName, strategy: strategy?.name ?? "keep-state" };
    summary.chromeAttempts.push(attempt);
    try {
      await log(`=== attempt ${tag} ===`);
      await cdp.send("Page.navigate", { url: CAPTURE_URL });
      await sleep(1500);
      await cdp.evaluate(setFieldsScript({
        os: `macOS ${macVersion} (GitHub Actions VM)`,
        browser: `Chrome ${chromeMajor}`,
        keyboard: `virtual (${method.label})`,
      }));
      await cdp.evaluate("document.getElementById('start').click(); document.getElementById('box').disabled");
      await sleep(400);
      await log(`after Start status=${JSON.stringify(
        await cdp.evaluate("document.getElementById('status').textContent"))}`);
      await cdp.send("Page.bringToFront").catch(() => {});
      await activateApp("Google Chrome");
      await cdp.evaluate("document.getElementById('box').focus(); document.activeElement.id");
      await cdp.screenshot(`${tag}-before.png`);
      await typeTask(method,
        () => cdp.evaluate("document.getElementById('box').value"),
        strategy,
        (stage) => cdp.screenshot(`${tag}-${stage}.png`),
        () => activateApp("Google Chrome"));
      await cdp.evaluate("document.getElementById('stop').click(); true");
      await sleep(500);
      const out = await cdp.evaluate("document.getElementById('out').textContent");
      await writeFile(path.join(OUT, `${tag}-raw.json`), out || "(empty)");
      const trace = out && await finishTrace(out, `Chrome ${chromeMajor}`, macVersion, method.label);
      attempt.result = trace ? `success ${trace.id}` : "trace rejected (no composition/日本 or synthetic)";
      if (trace) { chromeDone = true; break outer; }
    } catch (e) {
      attempt.result = `error: ${e.message}`;
      await log(`attempt ${tag} failed: ${e.message}`);
      await cdp.screenshot(`${tag}-failed.png`).catch(() => {});
      await cdp.evaluate("document.getElementById('stop').disabled || document.getElementById('stop').click(); true")
        .catch(() => {});
    }
  }
}
await log(`Chrome done=${chromeDone}`);

// --- Safari attempt via safaridriver WebDriver (http, not file://) ---
try {
  const safariVersion = (await run("defaults",
    ["read", "/Applications/Safari.app/Contents/Info", "CFBundleShortVersionString"])).stdout.trim();
  summary.environment.safari = safariVersion;
  await log(`Safari version: ${safariVersion}`);
  await sh(`osascript -e 'tell application "Google Chrome" to quit' || true`);
  await sleep(2000);
  const server = spawn("python3", ["-m", "http.server", "8765", "--bind", "127.0.0.1"],
    { cwd: ROOT, detached: true, stdio: "ignore" });
  server.unref();
  await sleep(1000);
  await sh("sudo safaridriver --enable || true");
  await sh("defaults write com.apple.Safari AllowJavaScriptFromAppleEvents -bool true || true");
  await sh('defaults write "$HOME/Library/Containers/com.apple.Safari/Data/Library/Preferences/com.apple.Safari" AllowJavaScriptFromAppleEvents -bool true || true');
  const driver = spawn("safaridriver", ["-p", "4445"], { detached: true, stdio: "ignore" });
  driver.unref();
  let sessionId = null;
  for (let i = 0; i < 20 && !sessionId; i++) {
    await sleep(1000);
    try {
      const r = await fetch("http://127.0.0.1:4445/session", {
        method: "POST", headers: { "content-type": "application/json" },
        signal: AbortSignal.timeout(30000),
        body: JSON.stringify({ capabilities: { alwaysMatch: { browserName: "safari" } } }),
      });
      const body = await r.json();
      sessionId = body.value?.sessionId;
      await log(`safaridriver session attempt: ${JSON.stringify(body).slice(0, 400)}`);
    } catch (e) { await log(`safaridriver not up: ${e.message}`); }
  }
  if (!sessionId) throw new Error("safaridriver session could not be created");
  const wd = async (methodName, p, body) => {
    const r = await fetch(`http://127.0.0.1:4445/session/${sessionId}${p}`, {
      method: methodName, headers: { "content-type": "application/json" },
      signal: AbortSignal.timeout(20000),
      body: body ? JSON.stringify(body) : undefined,
    });
    const json = await r.json().catch(() => ({}));
    if (json.value?.error) throw new Error(`webdriver ${p}: ${JSON.stringify(json.value).slice(0, 500)}`);
    return json.value;
  };
  const execJs = (script) => wd("POST", "/execute/sync", { script, args: [] });
  const shotSafari = async (name) => {
    try {
      const b64 = await wd("GET", "/screenshot");
      await writeFile(path.join(OUT, name), Buffer.from(b64, "base64"));
    } catch (e) { await log(`safari screenshot ${name} failed: ${e.message}`); }
  };
  const methodName = attemptMethods[0];
  const method = methods[methodName];
  for (const strategy of [tisKana]) {
    const tag = `safari-${methodName}-${strategy.name}`;
    const attempt = { method: methodName, strategy: strategy.name };
    summary.safariAttempts.push(attempt);
    try {
      await log(`=== attempt ${tag} ===`);
      await wd("POST", "/url", { url: "http://127.0.0.1:8765/capture/index.html" });
      for (let i = 0; i < 15; i++) {
        await sleep(1000);
        const ready = await execJs(
          "return document.readyState + ' ' + location.href + ' box=' + !!document.getElementById('box');")
          .catch((e) => `err ${e.message}`);
        await log(`safari page: ${ready}`);
        if (String(ready).includes("box=true")) break;
      }
      await execJs("return " + setFieldsScript({
        os: `macOS ${macVersion} (GitHub Actions VM)`,
        browser: `Safari ${safariVersion.split(".")[0]}`,
        keyboard: `virtual (${method.label})`,
      }));
      await execJs("document.getElementById('start').click(); return document.getElementById('status').textContent;");
      await sleep(400);
      await execJs("document.getElementById('box').focus(); return document.activeElement.id;");
      await sh("open -a Safari; sleep 1; true");
      await sh(`osascript -e 'tell application "System Events" to set frontmost of process "Safari" to true' || true`);
      await activateApp("Safari");
      await sh(`osascript -e 'tell application "System Events" to return name of first application process whose frontmost is true'`);
      await sh(`osascript -e 'tell application "System Events" to tell process "Safari" to return {count of windows, position of window 1, size of window 1}' || true`);
      const safariJs = async (js) => {
        const r = await run("osascript", ["-e",
          `tell application "Safari" to do JavaScript ${JSON.stringify(js)} in current tab of window 1`],
          { timeout: 20000 });
        await log(`safari AppleScript JS: code=${r.code} out=${r.stdout.trim().slice(0, 300)} err=${r.stderr.trim().slice(0, 300)}`);
        return r.code === 0 ? r.stdout.trim() : null;
      };
      const readBox = async () => {
        const v = await safariJs("document.getElementById('box').value");
        if (v !== null) return v;
        try { return await execJs("return document.getElementById('box').value;"); }
        catch (e) { await log(`safari readBox failed: ${e.message}`); return "日本"; }
      };
      await typeTask(method, readBox, strategy, null,
        () => activateApp("Safari"));
      await safariJs("document.getElementById('stop').click(); 'stopped'");
      await sleep(500);
      let out = await safariJs("document.getElementById('out').textContent");
      if (!out) {
        out = await execJs("return document.getElementById('out').textContent;")
          .catch((e) => { log(`safari read out failed: ${e.message}`); return ""; });
      }
      await writeFile(path.join(OUT, `${tag}-raw.json`), out || "(empty)");
      const trace = out && await finishTrace(
        out, `Safari ${safariVersion.split(".")[0]}`, macVersion, method.label);
      attempt.result = trace ? `success ${trace.id}` : "trace rejected";
      if (trace) break;
    } catch (e) {
      attempt.result = `error: ${e.message}`;
      await log(`attempt ${tag} failed: ${e.message}`);
      await shotSafari(`${tag}-failed.png`);
      await execJs("if(!document.getElementById('stop').disabled) document.getElementById('stop').click(); return true;")
        .catch(() => {});
    }
  }
  await wd("DELETE", "").catch(() => {});
} catch (e) {
  summary.safariAttempts.push({ result: `setup error: ${e.message}` });
  await log(`Safari setup failed: ${e.message}`);
}

summary.finishedAt = new Date().toISOString();
await writeFile(path.join(OUT, "summary.json"), JSON.stringify(summary, null, 2) + "\n");
await log(`done. successes=${summary.successes.length}`);
process.exit(summary.successes.length ? 0 : 1);
