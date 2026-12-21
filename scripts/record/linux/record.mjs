// Automated VM trace recording on Linux (GitHub Actions).
//
// Real IME only: keystrokes are OS-level X11 input via xdotool, so they go
// through fcitx5 (mozc / hangul / pinyin) exactly like a physical keyboard.
// CDP (Chrome) / WebDriver (Firefox) are used ONLY to fill the metadata
// fields, click Start/Stop, read #out and take screenshots. No
// Input.imeSetComposition, no synthetic composition events.
import { execFile, spawn } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { promisify } from "node:util";

const run = promisify(execFile);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ROOT = new URL("../../../", import.meta.url).pathname;
const OUT = process.env.RECORD_OUT || `${ROOT}out`;
const CAPTURE_URL = `file://${ROOT}capture/index.html`;
const logLines = [];
function log(...args) {
  const line = args.join(" ");
  logLines.push(line);
  console.log(line);
}
async function sh(cmd, args, opts = {}) {
  try {
    const { stdout, stderr } = await run(cmd, args, { timeout: 30000, ...opts });
    return { ok: true, stdout: stdout.trim(), stderr: stderr.trim() };
  } catch (e) {
    return { ok: false, stdout: (e.stdout || "").trim(), stderr: (e.stderr || e.message || "").trim() };
  }
}

// ---------- environment metadata (measured, not assumed) ----------
async function measureEnv() {
  const osRelease = await readFile("/etc/os-release", "utf8").catch(() => "");
  const versionId = /VERSION_ID="?([^"\n]+)"?/.exec(osRelease)?.[1] || "unknown";
  const chromeVer = (await sh("google-chrome", ["--version"])).stdout; // "Google Chrome 1xx.y.z"
  const chromeMajor = /(\d+)\./.exec(chromeVer)?.[1] || "unknown";
  const firefoxVer = (await sh(process.env.FIREFOX_BIN || "firefox", ["--version"])).stdout;
  const firefoxMajor = /(\d+)\./.exec(firefoxVer)?.[1] || "unknown";
  const fcitxVer = (await sh("fcitx5", ["--version"])).stdout.split("\n")[0];
  return {
    os: `Ubuntu ${versionId} (GitHub Actions VM)`,
    chrome: `Chrome ${chromeMajor}`,
    firefox: `Firefox ${firefoxMajor}`,
    chromeVer, firefoxVer, fcitxVer,
  };
}

const COMBOS = [
  { browser: "chrome", language: "ja", ime: "fcitx5-mozc", im: "mozc",
    task: "ja-confirm-then-submit", expect: "日本",
    keys: [["type", "nihon"], ["key", "space"], ["key", "Return"], ["key", "Return"]] },
  { browser: "chrome", language: "ko", ime: "fcitx5-hangul", im: "hangul",
    task: "ko-select-then-submit", expect: "한",
    keys: [["type", "gks"], ["key", "space"], ["key", "Return"]] },
  { browser: "chrome", language: "zh-Hans", ime: "fcitx5-pinyin", im: "pinyin",
    task: "zh-candidate-select", expect: "你好",
    keys: [["type", "nihao"], ["key", "space"], ["key", "Return"]] },
  { browser: "firefox", language: "ja", ime: "fcitx5-mozc", im: "mozc",
    task: "ja-confirm-then-submit", expect: "日本",
    keys: [["type", "nihon"], ["key", "space"], ["key", "Return"], ["key", "Return"]] },
  { browser: "firefox", language: "ko", ime: "fcitx5-hangul", im: "hangul",
    task: "ko-select-then-submit", expect: "한",
    keys: [["type", "gks"], ["key", "space"], ["key", "Return"]] },
  { browser: "firefox", language: "zh-Hans", ime: "fcitx5-pinyin", im: "pinyin",
    task: "zh-candidate-select", expect: "你好",
    keys: [["type", "nihao"], ["key", "space"], ["key", "Return"]] },
];

function slugId(env, combo) {
  const browser = combo.browser === "chrome" ? env.chrome : env.firefox;
  return ["vm", browser, env.os, combo.ime, combo.task]
    .join("-").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
}

// ---------- xdotool (the only keystroke path) ----------
async function activateWindow(titlePart) {
  const s = await sh("xdotool", ["search", "--name", titlePart]);
  const wid = s.stdout.split("\n").filter(Boolean)[0];
  log("xdotool search", titlePart, "->", s.stdout.replaceAll("\n", ","), s.stderr);
  if (wid) {
    await sh("xdotool", ["windowactivate", "--sync", wid]);
    await sh("xdotool", ["windowfocus", "--sync", wid]);
  }
  const focus = await sh("xdotool", ["getwindowfocus", "getwindowname"]);
  log("x focus window:", focus.stdout, focus.stderr);
  return wid;
}
async function sendKeys(combo, shot) {
  for (const [kind, value] of combo.keys) {
    if (kind === "type") {
      for (const ch of value) {
        const r = await sh("xdotool", ["key", "--clearmodifiers", ch]);
        if (!r.ok) log("xdotool key", ch, "failed:", r.stderr);
        await sleep(280);
      }
    } else {
      const r = await sh("xdotool", ["key", "--clearmodifiers", value]);
      if (!r.ok) log("xdotool key", value, "failed:", r.stderr);
      await sleep(900);
      if (shot) await shot(`after-${value}`).catch((e) => log("shot failed", e.message));
    }
  }
  await sleep(600);
}

// ---------- fcitx5 ----------
async function selectIm(im) {
  for (let i = 0; i < 5; i++) {
    await sh("fcitx5-remote", ["-s", im]);
    await sh("fcitx5-remote", ["-o"]); // activate
    await sleep(400);
    const cur = await sh("fcitx5-remote", ["-n"]);
    const state = await sh("fcitx5-remote", []);
    log(`fcitx5 select ${im}: current=${cur.stdout} state=${state.stdout} err=${cur.stderr}`);
    if (cur.stdout === im) return true;
  }
  return false;
}

// ---------- Chrome via CDP (fields / Start / Stop / #out / screenshot only) ----------
class Cdp {
  constructor(ws) { this.ws = ws; this.id = 0; this.pending = new Map();
    ws.addEventListener("message", (m) => {
      const msg = JSON.parse(m.data);
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        msg.error ? reject(new Error(JSON.stringify(msg.error))) : resolve(msg.result);
      }
    });
  }
  call(method, params = {}) {
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  async evalJs(expression) {
    const r = await this.call("Runtime.evaluate",
      { expression, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails).slice(0, 500));
    return r.result.value;
  }
}
async function connectChrome() {
  for (let i = 0; i < 60; i++) {
    try {
      const list = await (await fetch("http://127.0.0.1:9222/json/list")).json();
      const page = list.find((t) => t.type === "page");
      if (page) {
        const ws = new WebSocket(page.webSocketDebuggerUrl);
        await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
        const cdp = new Cdp(ws);
        await cdp.call("Page.enable");
        await cdp.call("Runtime.enable");
        return cdp;
      }
    } catch { /* not up yet */ }
    await sleep(500);
  }
  throw new Error("Chrome CDP endpoint never came up");
}

// ---------- Firefox via geckodriver WebDriver (same restricted use) ----------
class WebDriver {
  constructor(base, sessionId) { this.base = base; this.sid = sessionId; }
  async req(method, path, body) {
    const r = await fetch(`${this.base}/session/${this.sid}${path}`, {
      method, headers: { "content-type": "application/json" },
      body: body ? JSON.stringify(body) : undefined,
    });
    const j = await r.json();
    if (!r.ok) throw new Error(`${method} ${path}: ${JSON.stringify(j).slice(0, 400)}`);
    return j.value;
  }
  evalJs(script) { return this.req("POST", "/execute/sync", { script, args: [] }); }
  async screenshot() { return this.req("GET", "/screenshot"); }
}
async function connectFirefox() {
  const base = "http://127.0.0.1:4444";
  for (let i = 0; i < 60; i++) {
    try { if ((await fetch(`${base}/status`)).ok) break; } catch { /* wait */ }
    await sleep(500);
  }
  const r = await fetch(`${base}/session`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ capabilities: { alwaysMatch: {
      browserName: "firefox",
      "moz:firefoxOptions": { binary: process.env.FIREFOX_BIN, args: [] },
    } } }),
  });
  const j = await r.json();
  if (!r.ok) throw new Error(`geckodriver session: ${JSON.stringify(j).slice(0, 500)}`);
  return new WebDriver(base, j.value.sessionId);
}

// ---------- one combo ----------
async function recordCombo(env, combo, page) {
  const name = `${combo.browser}-${combo.language}-${combo.task}`;
  const fields = {
    language: combo.language, os: env.os,
    browser: combo.browser === "chrome" ? env.chrome : env.firefox,
    ime: combo.ime, device: "GitHub Actions ubuntu-latest VM",
    keyboard: "virtual (xdotool)", task: combo.task,
  };
  await page.navigate(CAPTURE_URL);
  await sleep(1200);
  await page.evalJs(`(() => {
    const f = ${JSON.stringify(fields)};
    for (const [id, v] of Object.entries(f)) {
      const el = document.getElementById(id);
      el.value = v;
      el.dispatchEvent(new Event("input", { bubbles: true }));
      el.dispatchEvent(new Event("change", { bubbles: true }));
    }
    return document.getElementById("task").value;
  })()`);
  const imOk = await selectIm(combo.im);
  if (!imOk) throw new Error(`fcitx5 could not select IM ${combo.im}`);
  await page.evalJs(`document.getElementById("start").click()`);
  await sleep(500);
  const status = await page.evalJs(`document.getElementById("status").textContent`);
  log(name, "after Start status:", status);
  await activateWindow("IME Event Corpus");
  // Click into the textarea at OS level too, so X focus and page focus agree.
  await page.evalJs(`document.getElementById("box").scrollIntoView({ block: "center" })`);
  await sleep(300);
  const rect = await page.evalJs(`(() => { const r = document.getElementById("box").getBoundingClientRect();
    return { x: r.x + 40, y: r.y + 30, sx: window.screenX, sy: window.screenY,
             oh: window.outerHeight - window.innerHeight, ow: window.outerWidth - window.innerWidth }; })()`);
  log(name, "box rect", JSON.stringify(rect));
  const cx = Math.round(rect.sx + rect.ow / 2 + rect.x);
  const cy = Math.round(rect.sy + rect.oh + rect.y);
  await sh("xdotool", ["mousemove", String(cx), String(cy), "click", "1"]);
  await sleep(400);
  const shot = async (label) => {
    const b64 = await page.screenshot();
    await writeFile(`${OUT}/${name}-${label}.png`, Buffer.from(b64, "base64"));
    // Desktop shot too: the fcitx5 candidate window is a separate X window
    // and never appears in a CDP/WebDriver page screenshot.
    await sh("import", ["-window", "root", `${OUT}/${name}-${label}-desktop.png`]);
  };
  await shot("before-keys");
  await sendKeys(combo, shot);
  const value = await page.evalJs(`document.getElementById("box").value`);
  log(name, "box value after keys:", JSON.stringify(value));
  await shot("after-keys");
  await page.evalJs(`document.getElementById("stop").click()`);
  await sleep(400);
  const outText = await page.evalJs(`document.getElementById("out").textContent`);
  if (!outText) throw new Error("empty #out after Stop");
  const trace = JSON.parse(outText);
  // Rewrite provenance/id: this is a VM capture, not a physical device.
  trace.provenance = "vm";
  trace.synthetic = false;
  trace.id = slugId(env, combo);
  const types = trace.events.map((e) => e.type);
  const comp = trace.events.filter((e) => e.type.startsWith("composition"));
  const allText = trace.events.map((e) => `${e.data ?? ""} ${e.valueAtEvent ?? ""}`).join(" ");
  log(name, `events=${trace.events.length} composition=${comp.length}`,
    "types=", [...new Set(types)].join(","));
  log(name, "composition data:", JSON.stringify(comp.map((e) => e.data)));
  if (!comp.length) throw new Error("no composition events (IME did not engage)");
  if (!allText.includes(combo.expect)) {
    throw new Error(`expected converted text ${combo.expect} not in trace; box=${JSON.stringify(value)}`);
  }
  await writeFile(`${OUT}/${trace.id}.json`, JSON.stringify(trace, null, 2) + "\n");
  log(name, "OK", trace.id, trace.events.length, "events, converted:", combo.expect);
  return { name, ok: true, id: trace.id, events: trace.events.length, expect: combo.expect };
}

async function main() {
  await mkdir(OUT, { recursive: true });
  const env = await measureEnv();
  log("env:", JSON.stringify(env));
  const only = process.env.RECORD_ONLY; // e.g. "chrome:ja,firefox:ja"
  const combos = COMBOS.filter((c) => !only ||
    only.split(",").includes(`${c.browser}:${c.language}`));
  const results = [];

  // Chrome (one browser process, combos sequential)
  const chromeCombos = combos.filter((c) => c.browser === "chrome");
  if (chromeCombos.length) {
    const chrome = spawn("google-chrome", [
      "--no-sandbox", "--disable-dev-shm-usage", "--disable-gpu",
      "--no-first-run", "--disable-extensions",
      "--remote-debugging-port=9222", "--remote-debugging-address=127.0.0.1",
      `--user-data-dir=${OUT}/chrome-profile`,
      "--window-size=1280,1100", "--window-position=0,0", "about:blank",
    ], { env: process.env, stdio: ["ignore", "pipe", "pipe"] });
    let chromeLog = "";
    chrome.stdout.on("data", (d) => { chromeLog += d; });
    chrome.stderr.on("data", (d) => { chromeLog += d; });
    try {
      const cdp = await connectChrome();
      const page = {
        navigate: async (url) => { await cdp.call("Page.navigate", { url }); },
        evalJs: (e) => cdp.evalJs(e),
        screenshot: async () =>
          (await cdp.call("Page.captureScreenshot", { format: "png" })).data,
      };
      for (const combo of chromeCombos) {
        try { results.push(await recordCombo(env, combo, page)); }
        catch (e) {
          log(combo.browser, combo.language, "FAILED:", e.message);
          results.push({ name: `${combo.browser}-${combo.language}-${combo.task}`, ok: false, error: e.message });
        }
      }
    } catch (e) {
      log("chrome setup FAILED:", e.message);
      for (const c of chromeCombos)
        results.push({ name: `${c.browser}-${c.language}-${c.task}`, ok: false, error: e.message });
    } finally {
      await writeFile(`${OUT}/chrome.log`, chromeLog.slice(-20000));
      chrome.kill("SIGTERM");
      await sleep(1000);
    }
  }

  // Firefox via geckodriver
  const ffCombos = combos.filter((c) => c.browser === "firefox");
  if (ffCombos.length) {
    const gd = spawn(process.env.GECKODRIVER_BIN || "geckodriver",
      ["--port", "4444"], { env: process.env, stdio: ["ignore", "pipe", "pipe"] });
    let gdLog = "";
    gd.stdout.on("data", (d) => { gdLog += d; });
    gd.stderr.on("data", (d) => { gdLog += d; });
    try {
      const wd = await connectFirefox();
      const page = {
        navigate: (url) => wd.req("POST", "/url", { url }),
        evalJs: (script) => wd.evalJs(`return (${script})`),
        screenshot: () => wd.screenshot(),
      };
      // evalJs wrapper: scripts above are expressions; adapt.
      page.evalJs = (expr) => wd.evalJs(`return (${expr});`);
      for (const combo of ffCombos) {
        try { results.push(await recordCombo(env, combo, page)); }
        catch (e) {
          log(combo.browser, combo.language, "FAILED:", e.message);
          results.push({ name: `${combo.browser}-${combo.language}-${combo.task}`, ok: false, error: e.message });
        }
      }
      await wd.req("DELETE", "").catch(() => {});
    } catch (e) {
      log("firefox setup FAILED:", e.message);
      for (const c of ffCombos)
        results.push({ name: `${c.browser}-${c.language}-${c.task}`, ok: false, error: e.message });
    } finally {
      await writeFile(`${OUT}/geckodriver.log`, gdLog.slice(-20000));
      gd.kill("SIGTERM");
    }
  }

  const status = [
    `date: ${new Date().toISOString()}`,
    `env: ${JSON.stringify(env)}`,
    ...results.map((r) => r.ok
      ? `OK   ${r.name} ${r.id}.json events=${r.events} converted=${r.expect}`
      : `FAIL ${r.name} ${r.error}`),
  ].join("\n") + "\n";
  await writeFile(`${OUT}/status.txt`, status);
  await writeFile(`${OUT}/record.log`, logLines.join("\n") + "\n");
  console.log(status);
  const okCount = results.filter((r) => r.ok).length;
  process.exit(okCount > 0 ? 0 : 1);
}
main().catch(async (e) => {
  console.error("fatal:", e);
  await mkdir(OUT, { recursive: true }).catch(() => {});
  await writeFile(`${OUT}/status.txt`, `FAIL fatal ${e.message}\n`).catch(() => {});
  await writeFile(`${OUT}/record.log`, logLines.join("\n") + `\nfatal ${e.stack}\n`).catch(() => {});
  process.exit(1);
});
