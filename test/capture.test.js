import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { runInNewContext } from "node:vm";
import { webcrypto } from "node:crypto";
import { validateTrace } from "../src/replay.js";

const html = await readFile(new URL("../capture/index.html", import.meta.url), "utf8");
function capture(nav = {}) {
  const ui = {};
  for (const [, id] of html.matchAll(/id="(\w+)"/g)) {
    ui[id] = Object.assign(new EventTarget(), {
      value: "", selectionStart: 0, selectionEnd: 0, selectionDirection: "none",
      emit(type, props = {}) {
        const event = new Event(type);
        const { isTrusted, ...rest } = props;
        Object.assign(event, rest);
        if (isTrusted !== undefined) {
          Object.defineProperty(event, "isTrusted", { value: isTrusted });
        }
        this.dispatchEvent(event);
      },
      focus() { this.emit("focus"); },
      blur() { this.emit("blur"); },
    });
  }
  const fields = ["language", "os", "browser", "ime", "task"].map(id => ui[id]);
  ui.task.selectedOptions = [{ textContent: "Full task on a narrow screen" }];
  ui.task.value = "ko-select-then-submit";
  if (!nav.userAgent) for (const id of ["os", "browser", "ime"]) ui[id].value = "synthetic";
  ui.opened = [];
  runInNewContext(html.split("<script>")[1].split("</script>")[0], {
    document: { getElementById: id => ui[id],
      querySelectorAll: (sel) => sel === "input, select" ? fields : [] },
    crypto: webcrypto, performance: { now: () => 1 }, navigator: { userAgent: "private", ...nav },
    open: (url) => { ui.opened.push(url); },
  });
  return ui;
}

test("capture requires matching metadata and disallows focus-only exports", () => {
  const ui = capture();
  assert.match(ui.instructions.textContent, /한/);
  ui.task.value = "ja-tap-candidate";
  ui.task.emit("change");
  assert.match(ui.instructions.textContent, /日本/);
  ui.task.value = "ko-select-then-submit";
  for (const lang of ["", "ja"]) {
    ui.language.value = lang;
    ui.start.emit("click");
    assert.match(ui.status.textContent, /Enter language/);
  }
  ui.language.value = "ko";
  ui.start.emit("click");
  assert.ok(ui.language.disabled);
  ui.stop.emit("click");
  assert.ok(ui.download.disabled && ui.copy.disabled && ui.submit.disabled);
});

test("same-tick mobile input snapshots survive stop, metadata edits and restart", () => {
  const ui = capture();
  ui.language.value = "ko";
  ui.start.emit("click");
  ui.box.emit("beforeinput", { data: "한", inputType: "insertCompositionText" });
  ui.box.value = "한";
  ui.box.selectionStart = ui.box.selectionEnd = 1;
  ui.box.emit("input", { data: "한", isComposing: true });
  ui.browser.value = "changed";
  ui.stop.emit("click");
  const trace = JSON.parse(ui.out.textContent);
  assert.deepEqual(validateTrace(trace), []);
  assert.equal(trace.synthetic, true);
  assert.equal(trace.environment.browser, "synthetic");
  assert.ok(!("userAgent" in trace.environment));
  assert.deepEqual(trace.events.map(e => [e.type, e.valueAtEvent, e.selectionStart]),
    [["focus", "", 0], ["beforeinput", "", 0], ["input", "한", 1], ["blur", "한", 1]]);
  assert.equal(ui.download.disabled, false);
  assert.equal(ui.submit.disabled, false);
  ui.submit.emit("click");
  assert.equal(ui.opened.length, 1);
  const submitUrl = new URL(ui.opened[0]);
  assert.equal(submitUrl.origin + submitUrl.pathname,
    "https://github.com/clipass983/ime-event-corpus/new/main/traces/device");
  assert.equal(submitUrl.searchParams.get("filename"), trace.id + ".json");
  assert.deepEqual(JSON.parse(submitUrl.searchParams.get("value")), trace);
  ui.copy.emit("click");
  assert.match(ui.status.textContent, /Clipboard unavailable/);
  ui.start.emit("click");
  ui.stop.emit("click");
  assert.equal(JSON.parse(ui.out.textContent).events.length, 2);
});

test("environment metadata is auto-filled from the browser", () => {
  const ui = capture({
    language: "ja-JP",
    userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 19_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/19.1 Mobile/15E148 Safari/604.1",
  });
  assert.equal(ui.language.value, "ja");
  assert.equal(ui.os.value, "iOS 19.1");
  assert.equal(ui.browser.value, "Safari 19.1");
  assert.equal(ui.ime.value, "iOS keyboard");
  assert.equal(ui.device.value, "iPhone");
  assert.equal(ui.task.value, "ja-tap-candidate");
});

test("device field suggests models and the Pages copy stays in sync", async () => {
  assert.match(html, /<input id="device"[^>]*list="device-list"/);
  const options = [...html.matchAll(/<option value="([^"]+)"><\/option>/g)].map(m => m[1]);
  assert.ok(options.length >= 250, `only ${options.length} device suggestions`);
  for (const model of ["iPhone 16 Pro", "Google Pixel 9", "Samsung Galaxy S25 Ultra",
    "Sony Xperia 1 VI", "MacBook Air M3", "Windows PC (desktop)"]) {
    assert.ok(options.includes(model), `missing ${model}`);
  }
  const pages = await readFile(new URL("../docs/index.html", import.meta.url), "utf8");
  assert.equal(pages, html);
});

test("capture page is fully translated into en, ja, ko and zh", () => {
  const dict = eval("(" + html.split("const I18N = ")[1].split("\n};")[0] + "\n})");
  assert.deepEqual(Object.keys(dict).sort(), ["en", "ja", "ko", "zh"]);
  const enKeys = Object.keys(dict.en).sort();
  const enTasks = Object.keys(dict.en.tasks).sort();
  assert.equal(enTasks.length, 9);
  for (const lang of ["ja", "ko", "zh"]) {
    assert.deepEqual(Object.keys(dict[lang]).sort(), enKeys, lang);
    assert.deepEqual(Object.keys(dict[lang].tasks).sort(), enTasks, lang);
    for (const key of enKeys) {
      if (key !== "tasks") assert.ok(dict[lang][key].length > 0, `${lang}.${key}`);
    }
  }
  for (const [, key] of html.matchAll(/data-i18n="(\w+)"/g)) {
    assert.ok(key in dict.en, `missing translation for ${key}`);
  }
  for (const lang of ["en", "ja", "ko", "zh"]) {
    assert.match(html, new RegExp(`data-lang="${lang}"`));
  }
});

test("untrusted compositionend alone does not mark a real trace synthetic", () => {
  const ui = capture();
  ui.language.value = "ko";
  ui.start.emit("click");
  ui.box.emit("compositionend", { data: "한", isTrusted: false });
  ui.stop.emit("click");
  const trace = JSON.parse(ui.out.textContent);
  assert.equal(trace.synthetic, false);
  assert.match(trace.id, /^device-/);
});
