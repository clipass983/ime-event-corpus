// Record one IME trace on a Windows VM through the real Microsoft IME.
//
// Keystrokes are OS-level (AutoHotkey SendInput, see send-keys.ahk).
// CDP is used only to set capture-page fields, click Start/Stop, read #out
// and take page screenshots. No Input.imeSetComposition, no JS-synthesized
// composition/key events.
//
// Usage: node record.mjs --browser chrome|edge --lang ja|ko|zh
// Env:   AHK_EXE, OUT_DIR (default out), RECORD_OS_LABEL, RECORD_OS_SLUG
// Exit:  0 = valid trace written to OUT_DIR/<id>.json, 1 = failure
//        (diagnostics still written to OUT_DIR).

import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync, appendFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, "..", "..", "..");

const args = Object.fromEntries(
  process.argv.slice(2).join(" ").split("--").filter(Boolean)
    .map((s) => s.trim().split(/\s+/)).map(([k, v]) => [k, v ?? "true"]));
const browserName = args.browser || "chrome";
const lang = args.lang || "ja";
const outDir = resolve(process.env.OUT_DIR || "out");
mkdirSync(outDir, { recursive: true });
const logPath = join(outDir, `record-${browserName}-${lang}.log`);
function log(...parts) {
  const line = `${new Date().toISOString()} ${parts.join(" ")}`;
  console.log(line);
  appendFileSync(logPath, line + "\n");
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Task definitions. `type` is romaji/pinyin/jamo keystrokes fed to the IME;
// `phases` are AutoHotkey token groups, split so screenshots can be taken
// between conversion and confirmation.
const TASKS = {
  ja: {
    task: "ja-confirm-then-submit",
    language: "ja",
    ime: "Microsoft IME",
    probeTokens: ["TYPE:nihonn"],
    probeExpect: /[぀-ヿ]/, // any kana means the IME is composing
    phases: [
      ["TYPE:nihonn", "SLEEP:600"],
      ["KEY:Space", "SLEEP:900"],
      ["KEY:Enter", "SLEEP:700"],
      ["KEY:Enter", "SLEEP:700"],
    ],
    expectText: "日本",
    toggleTokens: ["VK_F3"],
  },
  ko: {
    task: "ko-select-then-submit",
    language: "ko",
    ime: "Microsoft Korean IME",
    probeTokens: ["TYPE:gks"], // 한
    probeExpect: /[가-힣]/,
    phases: [
      ["TYPE:gks", "SLEEP:600"],
      ["KEY:Space", "SLEEP:900"],
      ["KEY:Enter", "SLEEP:700"],
    ],
    expectText: "한",
    toggleTokens: ["VK_HANGUL"],
  },
  zh: {
    task: "zh-candidate-select",
    language: "zh",
    ime: "Microsoft Pinyin",
    // Pinyin preedit itself reads "nihao", so the probe must also press
    // Space to select the candidate before checking for 你好.
    probeTokens: ["TYPE:nihao", "SLEEP:600", "KEY:Space"],
    probeExpect: /你好/,
    phases: [
      ["TYPE:nihao", "SLEEP:900"],
      ["KEY:Space", "SLEEP:900"],
      ["KEY:Enter", "SLEEP:700"],
    ],
    expectText: "你好",
    toggleTokens: ["KEY:LShift"],
  },
};
const cfg = TASKS[lang];
if (!cfg) { log("unknown lang", lang); process.exit(1); }

const BROWSERS = {
  chrome: {
    label: "Chrome",
    exeName: "chrome.exe",
    port: 9222,
    candidates: [
      "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
      "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
    ],
  },
  edge: {
    label: "Edge",
    exeName: "msedge.exe",
    port: 9223,
    candidates: [
      "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
      "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
    ],
  },
};
const browser = BROWSERS[browserName];
if (!browser) { log("unknown browser", browserName); process.exit(1); }
const browserExe = browser.candidates.find((p) => existsSync(p));
const ahkExe = process.env.AHK_EXE;
// Measured OS facts: env vars if present, else out/env.json written by
// setup-ime.ps1 (GITHUB_ENV only reaches later steps, recording is same-step).
let envFacts = {};
try { envFacts = JSON.parse(readFileSync(join(outDir, "env.json"), "utf8")); }
catch { /* setup may not have run */ }
const osLabel = process.env.RECORD_OS_LABEL || envFacts.osLabel ||
  "Windows (GitHub Actions VM)";
const osSlug = process.env.RECORD_OS_SLUG || envFacts.osSlug || "windows";
const result = {
  browser: browserName, lang, task: cfg.task, success: false,
  osLabel, osSlug, attempts: [],
};
function writeResult() {
  writeFileSync(join(outDir, `result-${browserName}-${lang}.json`),
    JSON.stringify(result, null, 2) + "\n");
}

if (!browserExe) { log("browser exe not found", browser.candidates.join(" | ")); writeResult(); process.exit(1); }
if (!ahkExe || !existsSync(ahkExe)) { log("AHK_EXE missing:", ahkExe); writeResult(); process.exit(1); }
log("browser exe", browserExe, "ahk", ahkExe, "os", osLabel);

// ---- launch browser (headed: IME needs a real window) ----
const profileDir = join(process.env.RUNNER_TEMP || outDir, `profile-${browserName}-${lang}`);
const chromeLang = { ja: "ja-JP", ko: "ko-KR", zh: "zh-CN" }[lang];
const proc = spawn(browserExe, [
  `--remote-debugging-port=${browser.port}`,
  `--user-data-dir=${profileDir}`,
  "--no-first-run",
  "--no-default-browser-check",
  "--disable-extensions",
  "--window-size=1280,900",
  "--window-position=0,0",
  `--lang=${chromeLang}`,
  "about:blank",
], { stdio: ["ignore", "pipe", "pipe"] });
proc.stdout.on("data", (d) => appendFileSync(logPath, `[browser] ${d}`));
proc.stderr.on("data", (d) => appendFileSync(logPath, `[browser] ${d}`));

async function fetchJson(path) {
  const res = await fetch(`http://127.0.0.1:${browser.port}${path}`);
  if (!res.ok) throw new Error(`${path} HTTP ${res.status}`);
  return res.json();
}
let versionInfo = null;
for (let i = 0; i < 60 && !versionInfo; i++) {
  try { versionInfo = await fetchJson("/json/version"); }
  catch { await sleep(1000); }
}
if (!versionInfo) {
  log("CDP endpoint never came up");
  writeResult(); proc.kill(); process.exit(1);
}
log("CDP version", JSON.stringify(versionInfo));
// Measured browser version: "Chrome/143.0.7499.40" or UA "... Edg/143...".
const versionMatch =
  (versionInfo.Browser || "").match(/(?:Chrome|Edg|Edge)\/(\d+)/) ||
  (versionInfo["User-Agent"] || "").match(/(?:Chrome|Edg)\/(\d+)/);
const browserMajor = versionMatch ? versionMatch[1] : "unknown";
const browserLabel = `${browser.label} ${browserMajor}`;
result.browserLabel = browserLabel;
result.userAgent = versionInfo["User-Agent"] || null;

// ---- minimal CDP client over global WebSocket ----
let targets = await fetchJson("/json/list");
let page = targets.find((t) => t.type === "page" && t.webSocketDebuggerUrl);
if (!page) { log("no page target", JSON.stringify(targets)); writeResult(); proc.kill(); process.exit(1); }
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
let nextId = 1;
const pending = new Map();
ws.onmessage = (msg) => {
  const data = JSON.parse(msg.data);
  if (data.id && pending.has(data.id)) {
    const { resolve: res, reject: rej } = pending.get(data.id);
    pending.delete(data.id);
    if (data.error) rej(new Error(JSON.stringify(data.error)));
    else res(data.result);
  }
};
function cdp(method, params = {}) {
  const id = nextId++;
  return new Promise((res, rej) => {
    pending.set(id, { resolve: res, reject: rej });
    ws.send(JSON.stringify({ id, method, params }));
  });
}
async function evaluate(expression) {
  const r = await cdp("Runtime.evaluate", {
    expression, returnByValue: true, awaitPromise: true,
  });
  if (r.exceptionDetails) {
    throw new Error("evaluate failed: " +
      (r.exceptionDetails.exception?.description || JSON.stringify(r.exceptionDetails)));
  }
  return r.result.value;
}
async function navigate(url) {
  await cdp("Page.navigate", { url });
  for (let i = 0; i < 40; i++) {
    await sleep(250);
    try {
      if (await evaluate("document.readyState") === "complete") return;
    } catch { /* page still loading */ }
  }
}
async function pageScreenshot(name) {
  try {
    const shot = await cdp("Page.captureScreenshot", { format: "png" });
    writeFileSync(join(outDir, name), Buffer.from(shot.data, "base64"));
    log("page screenshot", name);
  } catch (e) { log("page screenshot failed", name, e.message); }
}
function desktopScreenshot(name) {
  const r = spawnSync("powershell.exe", [
    "-NoProfile", "-ExecutionPolicy", "Bypass",
    "-File", join(here, "screenshot.ps1"), "-Path", join(outDir, name),
  ], { encoding: "utf8", timeout: 20000 });
  log("desktop screenshot", name, (r.stdout || "").trim(), (r.stderr || "").trim());
}
// Screen coordinates of an element's center, for a real mouse click.
// CDP focus alone is not enough: when AutoHotkey activates the browser
// window, Chrome puts keyboard focus in the omnibox, and typed keys go
// there instead of the textarea (seen in run 50793591118 screenshots).
async function clickToken(elementId) {
  const g = await evaluate(`(() => {
    const el = document.getElementById(${JSON.stringify(elementId)});
    el.scrollIntoView({ block: 'center' });
    const r = el.getBoundingClientRect();
    return {
      x: Math.round(window.screenX + (window.outerWidth - window.innerWidth) / 2
        + r.left + r.width / 2),
      y: Math.round(window.screenY + (window.outerHeight - window.innerHeight)
        + r.top + Math.min(r.height / 2, 40)),
      rect: [r.left, r.top, r.width, r.height],
      inner: [window.innerWidth, window.innerHeight],
      outer: [window.outerWidth, window.outerHeight],
      screen: [window.screenX, window.screenY],
    };
  })()`);
  log("click point", elementId, JSON.stringify(g));
  return `CLICK:${g.x},${g.y}`;
}
function ahk(tokens) {
  log("ahk", tokens.join(" "));
  const r = spawnSync(ahkExe, [
    join(here, "send-keys.ahk"), browser.exeName,
    join(outDir, `ahk-${browserName}-${lang}.log`), ...tokens,
  ], { encoding: "utf8", timeout: 30000 });
  log("ahk exit", r.status, (r.stdout || "").trim(), (r.stderr || "").trim());
  return r.status;
}

await cdp("Page.enable");
await cdp("Runtime.enable");

// ---- probe: find how to turn the IME on before recording anything ----
// A throwaway textarea: try toggle strategies until typed romaji comes
// back as kana. This keeps failed toggles out of the actual trace.
const probePath = join(outDir, `probe-${browserName}-${lang}.html`);
writeFileSync(probePath,
  `<!doctype html><meta charset="utf-8"><title>probe</title>` +
  `<textarea id="probe" style="width:600px;height:120px;font-size:24px"></textarea>`);
await navigate(pathToFileURL(probePath).href);
await sleep(800);

// Order matters: toggles flip state, and Win+Space switches the input
// language away entirely, so it goes last. In run 50793591118 the IME was
// off initially and vkF3 (Hankaku/Zenkaku) turned it on.
const strategies = [
  { name: "already-on", tokens: [] },
  { name: "vkf3-hankaku-zenkaku", tokens: ["VK_F3"] },
  { name: "hangul-key", tokens: ["VK_HANGUL"] },
  { name: "alt-backquote", tokens: ["ALT_BACKQUOTE"] },
  { name: "vkf4", tokens: ["VK_F4"] },
  { name: "shift-tap", tokens: ["KEY:LShift"] },
  { name: "ime-on-wm", tokens: ["IME_ON"] },
  { name: "vkf3-again", tokens: ["VK_F3"] },
  { name: "ctrl-space", tokens: ["CTRL_SPACE"] },
  { name: "win-space+vkf3", tokens: ["WIN_SPACE", "SLEEP:600", "VK_F3"] },
  { name: "win-space+vkf3-again", tokens: ["WIN_SPACE", "SLEEP:600", "VK_F3"] },
];
let winningStrategy = null;
for (const strategy of strategies) {
  await evaluate(`(() => { const el = document.getElementById('probe');
    el.value = ''; el.focus(); return true; })()`);
  const click = await clickToken("probe");
  ahk([click, ...strategy.tokens, "SLEEP:500", ...cfg.probeTokens, "SLEEP:700"]);
  const value = await evaluate("document.getElementById('probe').value");
  log("probe", strategy.name, "value=", JSON.stringify(value));
  result.attempts.push({ strategy: strategy.name, probeValue: value });
  writeResult();
  if (cfg.probeExpect.test(value)) {
    winningStrategy = strategy.name;
    break;
  }
}
desktopScreenshot(`desktop-probe-${browserName}-${lang}.png`);
await pageScreenshot(`page-probe-${browserName}-${lang}.png`);
result.winningStrategy = winningStrategy;
if (!winningStrategy) {
  log("FAIL: IME never composed in probe; not recording");
  result.failure = "IME probe never produced composed text";
  writeResult();
  try { ws.close(); } catch {}
  proc.kill();
  process.exit(1);
}
// Cancel the probe composition, then check whether IME open status
// survives navigation + a fresh click into a textarea. If it does not,
// the recording itself must toggle the IME on after clicking the box
// (the real-device trace also starts with a Hankaku key, so that is
// authentic, not contamination).
ahk(["KEY:Escape", "SLEEP:400"]);
await navigate(pathToFileURL(probePath).href);
await sleep(800);
await evaluate("document.getElementById('probe').focus(); 'focused'");
ahk([await clickToken("probe"), "SLEEP:400", ...cfg.probeTokens, "SLEEP:700"]);
const persistValue = await evaluate("document.getElementById('probe').value");
const imePersists = cfg.probeExpect.test(persistValue);
result.imePersistsAcrossNavigation = imePersists;
result.persistProbeValue = persistValue;
log("persistence probe value=", JSON.stringify(persistValue),
  "persists=", imePersists);
ahk(["KEY:Escape", "SLEEP:400"]);

// ---- capture page ----
const captureUrl = pathToFileURL(join(repoRoot, "capture", "index.html")).href;
await navigate(captureUrl);
await sleep(1000); // let prefill / client-hints settle before overwriting
const fields = {
  language: cfg.language,
  os: osLabel,
  browser: browserLabel,
  ime: cfg.ime,
  device: "GitHub Actions windows-latest VM",
  keyboard: "virtual (AutoHotkey SendInput)",
  task: cfg.task,
};
await evaluate(`(() => {
  const fields = ${JSON.stringify(fields)};
  for (const [id, value] of Object.entries(fields)) {
    const el = document.getElementById(id);
    el.value = value;
    el.dispatchEvent(new Event('change', { bubbles: true }));
  }
  return Object.keys(fields).map(id => id + '=' + document.getElementById(id).value).join(' | ');
})()`).then((s) => log("fields set:", s));

await evaluate("document.getElementById('start').click(); 'started'");
await sleep(600);
const recordingState = await evaluate(`(() => ({
  boxDisabled: document.getElementById('box').disabled,
  status: document.getElementById('status').textContent,
}))()`);
log("recording state", JSON.stringify(recordingState));
if (recordingState.boxDisabled) {
  log("FAIL: Start did not enable the box (field validation?)");
  result.failure = "capture Start rejected fields: " + recordingState.status;
  writeResult();
  try { ws.close(); } catch {}
  proc.kill();
  process.exit(1);
}
await evaluate("document.getElementById('box').focus(); 'focused'");
// Real click so OS keystrokes land in the textarea, not the omnibox.
// If IME open status did not survive navigation, toggle it on now;
// that Hankaku key is part of the recorded trace, as on a real device.
const boxClick = await clickToken("box");
ahk(imePersists ? [boxClick, "SLEEP:400"]
  : [boxClick, "SLEEP:400", ...cfg.toggleTokens, "SLEEP:600"]);
desktopScreenshot(`desktop-before-${browserName}-${lang}.png`);

for (let i = 0; i < cfg.phases.length; i++) {
  ahk(cfg.phases[i]);
  await sleep(300);
  const value = await evaluate("document.getElementById('box').value");
  log(`after phase ${i}`, JSON.stringify(cfg.phases[i]), "box=", JSON.stringify(value));
  desktopScreenshot(`desktop-phase${i}-${browserName}-${lang}.png`);
  await pageScreenshot(`page-phase${i}-${browserName}-${lang}.png`);
}
const boxValue = await evaluate("document.getElementById('box').value");
result.boxValue = boxValue;
log("final box value", JSON.stringify(boxValue));

await evaluate("document.getElementById('stop').click(); 'stopped'");
await sleep(500);
const outText = await evaluate("document.getElementById('out').textContent");
writeFileSync(join(outDir, `raw-${browserName}-${lang}.json`), outText || "");
let trace;
try { trace = JSON.parse(outText); }
catch (e) {
  log("FAIL: #out is not JSON:", e.message, JSON.stringify((outText || "").slice(0, 200)));
  result.failure = "#out not JSON";
  writeResult();
  try { ws.close(); } catch {}
  proc.kill();
  process.exit(1);
}

// Rewrite device provenance to vm with a deterministic id.
const id = `vm-${browserName}-${browserMajor}-${osSlug}-microsoft-ime-${cfg.task}`;
trace.provenance = "vm";
trace.synthetic = false;
trace.id = id;
result.id = id;
result.events = trace.events.length;
result.eventTypes = trace.events.map((e) => e.type);

const hasComposition = trace.events.some((e) =>
  ["compositionstart", "compositionupdate", "compositionend"].includes(e.type));
const hasExpected = JSON.stringify(trace).includes(cfg.expectText) &&
  boxValue.includes(cfg.expectText);
const wasSynthetic = trace.events.some((e) =>
  e.isTrusted === false && !["compositionend", "focus", "blur"].includes(e.type));
log("checks composition=", hasComposition, "expectedText=", hasExpected,
  "untrustedEvents=", wasSynthetic, "events=", trace.events.length);

if (!hasComposition || !hasExpected || wasSynthetic) {
  log("FAIL: trace does not meet success criteria; not saving as trace");
  result.failure = `composition=${hasComposition} expected=${hasExpected} untrusted=${wasSynthetic}`;
  writeResult();
  try { ws.close(); } catch {}
  proc.kill();
  process.exit(1);
}

writeFileSync(join(outDir, `${id}.json`), JSON.stringify(trace, null, 2) + "\n");
result.success = true;
result.traceFile = `${id}.json`;
writeResult();
log("SUCCESS", id, trace.events.length, "events");
try { ws.close(); } catch {}
proc.kill();
process.exit(0);
