import { test } from "node:test";
import assert from "node:assert/strict";
import { createImeGuard, isComposingEvent } from "../src/index.js";
import { readFile } from "node:fs/promises";

const enter = (extra = {}) => ({
  type: "keydown", key: "Enter", code: "Enter", keyCode: 13,
  isComposing: false, ...extra,
});

test("plain Enter submits, Shift+Enter does not", () => {
  const guard = createImeGuard();
  assert.equal(guard.shouldSubmitOnEnter(enter()), true);
  assert.equal(guard.shouldSubmitOnEnter(enter({ shiftKey: true })), false);
});

test("composing Enter never submits", () => {
  const guard = createImeGuard();
  guard.handleEvent({ type: "compositionstart" });
  assert.equal(guard.shouldSubmitOnEnter(enter({ isComposing: true, keyCode: 229 })), false);
  assert.equal(guard.shouldSubmitOnEnter(enter()), false);
});

test("keyCode 229 is treated as IME even when isComposing is false", () => {
  assert.equal(isComposingEvent(enter({ keyCode: 229 })), true);
  const guard = createImeGuard();
  assert.equal(guard.shouldSubmitOnEnter(enter({ keyCode: 229 })), false);
});

test("Safari order: compositionend before confirming Enter is absorbed", () => {
  let time = 1000;
  const guard = createImeGuard({ cooldownMs: 50, now: () => time });
  guard.handleEvent({ type: "compositionstart" });
  guard.handleEvent({ type: "compositionend" });
  time += 5;
  assert.equal(guard.shouldSubmitOnEnter(enter()), false);
  time += 100;
  assert.equal(guard.shouldSubmitOnEnter(enter()), true);
});

test("Enter right after candidate selection submits immediately", () => {
  let time = 1000;
  const guard = createImeGuard({ cooldownMs: 50, now: () => time });
  guard.handleEvent({ type: "compositionstart" });
  guard.handleEvent({ type: "keydown", key: " ", code: "Space", keyCode: 229, isComposing: true });
  guard.handleEvent({ type: "compositionend" });
  time += 5;
  assert.equal(guard.shouldSubmitOnEnter(enter()), true);
});

test("every synthetic trace: confirming Enter blocked, final Enter submits", async () => {
  for (const name of [
    "synthetic-chrome-ja-confirm-enter",
    "synthetic-safari-ja-confirm-enter",
    "synthetic-korean-select-then-submit",
  ]) {
    const trace = JSON.parse(
      await readFile(new URL(`../traces/${name}.json`, import.meta.url), "utf8")
    );
    let time = 0;
    const guard = createImeGuard({ cooldownMs: 50, now: () => time });
    const submits = [];
    for (const event of trace.events) {
      time = event.t;
      if (event.type === "keydown" && event.key === "Enter") {
        submits.push(guard.shouldSubmitOnEnter(event));
      }
      guard.handleEvent(event);
    }
    assert.deepEqual(submits, name.includes("korean") ? [true] : [false, true], name);
  }
});
