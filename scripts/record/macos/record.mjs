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
// Outputs go to out/ (JSON traces, logs, screenshots, summary.json).
import { spawn, execFile } from "node:child_process";
import { mkdir, writeFile, appendFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "../../..");
const OUT = path.join(ROOT, "out");
const CAPTURE_URL = "file://" + path.join(ROOT, "capture/index.html");
const TASK = "ja-confirm-then-submit";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

await mkdir(OUT, { recursive: true });
const summary = {
  startedAt: new Date().toISOString(),
  environment: {},
  probe: {},
  tccGrant: null,
  inputSources: null,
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
  await log(`$ ${script}\n  exit=${r.code} out=${r.stdout.trim().slice(0, 2000)} err=${r.stderr.trim().slice(0, 1000)}`);
  return r;
}

// ---------- OS-level typing methods ----------
const KEY_CODES = { space: 49, return: 36, enter: 36, esc: 53, tab: 48, kana: 104, eisu: 102, delete: 51 };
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
        if (key === "kana" || key === "eisu" || key === "ctrl-space") {
          await methods.osascript.type([key]); // cliclick has no such key; note in log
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
  await log(`tis.py ${args.join(" ")} exit=${r.code} ${r.stdout.trim().slice(0, 3000)} ${r.stderr.trim()}`);
  return r;
}

async function enableJapanese() {
  // Belt and braces: HIToolbox defaults + Carbon TIS enable/select.
  await sh(`defaults write com.apple.HIToolbox AppleEnabledInputSources -array-add '<dict><key>Bundle ID</key><string>com.apple.inputmethod.Kotoeri</string><key>Input Mode</key><string>com.apple.inputmethod.Kotoeri.RomajiTyping.Japanese</string><key>InputSourceKind</key><string>Input Mode</string></dict>'`);
  await sh("defaults read com.apple.HIToolbox AppleEnabledInputSources || true");
  await sh("killall TextInputMenuAgent 2>/dev/null; true");
  const list = await tis(["list"]);
  try { summary.inputSources = JSON.parse(list.stdout); } catch { /* keep null */ }
  await tis(["current"]);
  return tis(["select-japanese"]);
}

async function grantAccessibilityViaTCC() {
  // GitHub macOS runners have historically shipped with SIP disabled, which
  // makes the TCC databases writable with sudo. Try; log everything.
  const paths = new Set(["/usr/bin/osascript", "/bin/bash", "/bin/zsh"]);
  for (const cmd of ["cliclick", "python3", "node"]) {
    const r = await run("/bin/bash", ["-lc", `command -v ${cmd} && python3 -c 'import os,sys; print(os.path.realpath(sys.argv[1]))' "$(command -v ${cmd})"`]);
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
    const check = await run("sudo", ["sqlite3", db,
      "SELECT service, client, auth_value FROM access WHERE service='kTCCServiceAccessibility';"]);
    await log(`TCC ${db} accessibility rows: ${check.stdout.trim()} err=${check.stderr.trim()}`);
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
  const file = path.join(OUT, trace.id + ".json");
  await writeFile(file, JSON.stringify(trace, null, 2) + "\n");
  summary.successes.push({ id: trace.id, events: trace.events.length, file: trace.id + ".json" });
  await log(`SUCCESS ${trace.id} (${trace.events.length} events)`);
  return trace;
}

// Type にほん -> convert -> Enter (confirm) -> Enter, adapting to live
// conversion: read #box between stages, press Space only if still kana.
async function typeTask(method, readBox, switchStrategy, shot) {
  if (switchStrategy === "tis") {
    await tis(["select-japanese"]);
  } else if (switchStrategy === "kana") {
    await method.type(["kana"]);
  } else if (switchStrategy === "ctrl-space") {
    await method.type(["ctrl-space"]);
  }
  await sleep(500);
  await tis(["current"]);
  await method.type(["n", "i", "h", "o", "n", "n"]);
  await sleep(800);
  let value = await readBox();
  await log(`after nihonn: box=${JSON.stringify(value)}`);
  if (shot) await shot("after-typing");
  if (!value.includes("日本")) {
    for (let i = 0; i < 6 && !value.includes("日本"); i++) {
      if (!/[぀-ヿ]/.test(value)) break; // ascii/empty: switching failed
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
  await method.type(["return"]); // confirm composition
  await sleep(700);
  await log(`after confirm Enter: box=${JSON.stringify(await readBox())}`);
  if (shot) await shot("after-confirm");
  await method.type(["return"]); // second Enter (submit / newline)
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
await sh("csrutil status || true; id; ls /Applications | head -30");
await sh("osascript -e 'tell application \"System Events\" to return UI elements enabled' || true");
await sh(`python3 ${path.join(HERE, "cgevent.py")} --check || true`);
await sh("defaults read com.apple.HIToolbox AppleEnabledInputSources || true");
await sh("defaults read com.apple.HIToolbox AppleSelectedInputSources || true");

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
    const targets = await (await fetch("http://127.0.0.1:9222/json/list")).json();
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

// --- enable Japanese input source ---
await enableJapanese();

// --- Chrome record attempts ---
const attemptMethods = working.length ? working : ["osascript", "cgevent"];
const strategies = ["tis", "kana", "ctrl-space"];
let chromeDone = false;
outer:
for (const methodName of attemptMethods) {
  for (const strategy of strategies) {
    const method = methods[methodName];
    const tag = `chrome-${methodName}-${strategy}`;
    const attempt = { method: methodName, strategy };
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
      const status = await cdp.evaluate("document.getElementById('status').textContent");
      await log(`after Start status=${JSON.stringify(status)}`);
      await cdp.send("Page.bringToFront").catch(() => {});
      await activateApp("Google Chrome");
      await cdp.evaluate("document.getElementById('box').focus(); document.activeElement.id");
      await cdp.screenshot(`${tag}-before.png`);
      await typeTask(method,
        () => cdp.evaluate("document.getElementById('box').value"),
        strategy,
        (stage) => cdp.screenshot(`${tag}-${stage}.png`));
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
      // Stop any in-progress recording before the next attempt.
      await cdp.evaluate("document.getElementById('stop').disabled || document.getElementById('stop').click(); true")
        .catch(() => {});
    }
  }
}
await log(`Chrome done=${chromeDone}`);

// --- Safari attempt via safaridriver WebDriver ---
try {
  const safariVersion = (await run("defaults",
    ["read", "/Applications/Safari.app/Contents/Info", "CFBundleShortVersionString"])).stdout.trim();
  summary.environment.safari = safariVersion;
  await log(`Safari version: ${safariVersion}`);
  await sh("sudo safaridriver --enable || true");
  const driver = spawn("safaridriver", ["-p", "4445"], { detached: true, stdio: "ignore" });
  driver.unref();
  let sessionId = null;
  for (let i = 0; i < 20 && !sessionId; i++) {
    await sleep(1000);
    try {
      const r = await fetch("http://127.0.0.1:4445/session", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ capabilities: { alwaysMatch: { browserName: "safari" } } }),
      });
      const body = await r.json();
      sessionId = body.value?.sessionId;
      await log(`safaridriver session attempt: ${JSON.stringify(body).slice(0, 500)}`);
    } catch (e) { await log(`safaridriver not up: ${e.message}`); }
  }
  if (!sessionId) throw new Error("safaridriver session could not be created");
  const wd = async (methodName, p, body) => {
    const r = await fetch(`http://127.0.0.1:4445/session/${sessionId}${p}`, {
      method: methodName, headers: { "content-type": "application/json" },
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
  for (const strategy of ["tis", "kana"]) {
    const tag = `safari-${methodName}-${strategy}`;
    const attempt = { method: methodName, strategy };
    summary.safariAttempts.push(attempt);
    try {
      await log(`=== attempt ${tag} ===`);
      await wd("POST", "/url", { url: CAPTURE_URL });
      await sleep(2000);
      await execJs(setFieldsScript({
        os: `macOS ${macVersion} (GitHub Actions VM)`,
        browser: `Safari ${safariVersion.split(".")[0]}`,
        keyboard: `virtual (${method.label})`,
      }).replace(/^\(\(\) => \{/, "return (() => {").replace(/\}\)\(\)$/, "})()"));
      await execJs("document.getElementById('start').click(); return document.getElementById('status').textContent;");
      await sleep(400);
      await activateApp("Safari");
      await execJs("document.getElementById('box').focus(); return document.activeElement.id;");
      await shotSafari(`${tag}-before.png`);
      await typeTask(method,
        () => execJs("return document.getElementById('box').value;"),
        strategy,
        (stage) => shotSafari(`${tag}-${stage}.png`));
      await execJs("document.getElementById('stop').click(); return true;");
      await sleep(500);
      const out = await execJs("return document.getElementById('out').textContent;");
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
