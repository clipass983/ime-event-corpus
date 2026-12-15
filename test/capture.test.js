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
      emit(type, props) { this.dispatchEvent(Object.assign(new Event(type), props)); },
      focus() { this.emit("focus"); },
      blur() { this.emit("blur"); },
    });
  }
  const fields = ["language", "os", "browser", "ime", "task"].map(id => ui[id]);
  ui.task.selectedOptions = [{ textContent: "Full task on a narrow screen" }];
  ui.task.value = "ko-select-then-submit";
  if (!nav.userAgent) for (const id of ["os", "browser", "ime"]) ui[id].value = "synthetic";
  runInNewContext(html.split("<script>")[1].split("</script>")[0], {
    document: { getElementById: id => ui[id], querySelectorAll: () => fields },
    crypto: webcrypto, performance: { now: () => 1 }, navigator: { userAgent: "private", ...nav },
  });
  return ui;
}

test("capture requires matching metadata and disallows focus-only exports", () => {
  const ui = capture();
  assert.equal(ui.instructions.textContent, "Full task on a narrow screen");
  ui.task.selectedOptions[0].textContent = "New task";
  ui.task.emit("change");
  assert.equal(ui.instructions.textContent, "New task");
  for (const lang of ["", "ja"]) {
    ui.language.value = lang;
    ui.start.emit("click");
    assert.match(ui.status.textContent, /Enter language/);
  }
  ui.language.value = "ko";
  ui.start.emit("click");
  assert.ok(ui.language.disabled);
  ui.stop.emit("click");
  assert.ok(ui.download.disabled && ui.copy.disabled);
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
