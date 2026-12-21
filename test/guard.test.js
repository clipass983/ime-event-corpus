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
      await readFile(new URL(`../traces/synthetic/${name}.json`, import.meta.url), "utf8")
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

test("repeat, cancellation and shortcut policy", () => {
  const guard = createImeGuard();
  for (const key of ["repeat", "defaultPrevented", "ctrlKey", "metaKey", "altKey"])
    assert.equal(guard.shouldSubmitOnEnter(enter({ [key]: true })), false);
  for (const key of ["ctrlKey", "metaKey"])
    assert.equal(guard.shouldSubmitOnEnter(enter({ [key]: true }), { requireCtrlOrMeta: true }), true);
  assert.equal(guard.shouldSubmitOnEnter(enter(), { requireCtrlOrMeta: true }), false);
  assert.equal(guard.shouldSubmitOnEnter(enter({ shiftKey: true }), { allowShift: true }), true);
  assert.equal(guard.shouldSubmitOnEnter(enter({ which: 229 })), false);
});

const start = { type: "compositionstart" };
const end = { type: "compositionend" };
const space = { type: "keydown", key: " " };
function after(...events) {
  const guard = createImeGuard({ now: () => 0 });
  for (const event of events) guard.handleEvent(event);
  return guard;
}

test("a fast second Enter passes in either confirmation order", () => {
  for (const events of [[start, enter(), end], [start, end, { type: "keyup", key: "Enter" }]])
    assert.equal(after(...events).shouldSubmitOnEnter(enter()), true);
  for (const keyCode of [13, 229]) {
    const guard = after(start, end);
    const first = enter({ keyCode });
    guard.handleEvent(first);
    assert.equal(guard.shouldSubmitOnEnter(first), false);
    assert.equal(guard.shouldSubmitOnEnter(enter()), true);
  }
});

test("selection evidence belongs to the active composition and expires on release", () => {
  for (const events of [[space, start, end], [start, space, end, start, end],
    [start, space, { type: "keyup", key: " " }, end], [start, { ...space, ctrlKey: true }, end]])
    assert.equal(after(...events).shouldSubmitOnEnter(enter()), false);
  for (const code of ["Digit0", "Numpad3", "Space"])
    assert.equal(after(start, { type: "keydown", key: "Process", code }, end)
      .shouldSubmitOnEnter(enter()), true);
});

test("blur clears composition and cooldown even with trailing compositionend", () => {
  for (const events of [[start], [start, end], [start, space]]) {
    const guard = after(...events, { type: "blur" }, end, { type: "focus" });
    assert.equal(guard.composing, false);
    assert.equal(guard.shouldSubmitOnEnter(enter()), true);
  }
  assert.equal(after(start, { type: "blur" }, end).shouldSubmitOnEnter(enter()), true);
});
