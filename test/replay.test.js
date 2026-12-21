import { test } from "node:test";
import assert from "node:assert/strict";
import { replayTrace, validateTrace } from "../src/replay.js";
import { readdir, readFile } from "node:fs/promises";
import { attachEnterHandler } from "../src/index.js";
import { validateFile } from "../scripts/validate-file.js";

test("all bundled traces validate", async () => {
  const dir = new URL("../traces/", import.meta.url);
  const files = (await readdir(dir, { recursive: true }))
    .filter((name) => name.endsWith(".json"));
  assert.ok(files.length >= 3);
  for (const file of files) {
    const trace = JSON.parse(await readFile(new URL(file, dir), "utf8"));
    assert.deepEqual(validateTrace(trace), [], file);
  }
});

test("invalid traces are rejected with reasons", () => {
  assert.ok(validateTrace(null).length > 0);
  assert.ok(validateTrace({ schemaVersion: 2 }).length > 0);
  const errors = validateTrace({
    schemaVersion: 1,
    id: "x",
    task: "t",
    environment: { language: "ja", os: "o", browser: "b", ime: "i" },
    events: [
      { t: 10, type: "keydown" },
      { t: 5, type: "keydown" },
      { t: 20, type: "click" },
    ],
  });
  assert.equal(errors.length, 2);
});


const fixture = {
  schemaVersion: 2, id: "synthetic-unit", synthetic: true, provenance: "synthetic", task: "unit",
  environment: { language: "ko", os: "test", ime: "test", browser: "test" },
  events: [{ t: 0, type: "input", valueAtEvent: "한" }],
};

test("schema parses and runtime rejects malformed snapshots and metadata", async () => {
  const schema = JSON.parse(await readFile(new URL("../schema/trace.schema.json", import.meta.url)));
  assert.deepEqual(schema.properties.schemaVersion.enum, [1, 2]);
  for (const patch of [{ id: "a b" }, { task: " " }, { synthetic: undefined },
    { capturedAt: "2025-02-29" }, { environment: { ...fixture.environment, keyboard: 1 } },
    { schemaVersion: 1 }, { events: [null] }])
    assert.ok(validateTrace({ ...fixture, ...patch }).length);
  for (const patch of [{ t: -1 }, { t: NaN }, { t: Infinity }, { valueAfter: "" },
    { valueAtEvent: null }, { repeat: 1 }, { keyCode: "229" }, { data: 0 },
    { selectionStart: 2 }, { selectionDirection: "up" }, { selectionEnd: 1 },
    { selectionStart: 1, selectionEnd: 0 }, { type: {} }])
    assert.ok(validateTrace({ ...fixture, events: [{ ...fixture.events[0], ...patch }] }).length);
});

function textarea() {
  // Deliberately ignores KeyboardEventInit and lacks InputEvent.
  class KeyboardEvent extends Event {}
  return Object.assign(new EventTarget(), {
    ownerDocument: { defaultView: { KeyboardEvent, Event } },
    value: "", selectionStart: 0,
    setSelectionRange(start, end, direction) {
      Object.assign(this, { selectionStart: start, selectionEnd: end, selectionDirection: direction });
    },
  });
}

test("listener sees v2 snapshots, realm events, legacy codes and recorded clock", () => {
  const box = textarea();
  const seen = [];
  let time, submits = 0;
  const detach = attachEnterHandler(box, () => submits++, { now: () => time });
  for (const type of ["beforeinput", "input", "keydown"]) box.addEventListener(type, e => {
    seen.push([time, e.type, box.value, box.selectionStart, e.cancelable, e.defaultPrevented,
      e.keyCode, e.which, e.inputType, e.isTrusted]);
  });
  const down = { type: "keydown", key: "Enter", valueAtEvent: "한" };
  replayTrace({ ...fixture, events: [
    { t: 0, type: "beforeinput", valueAtEvent: "", cancelable: false },
    { t: 0, type: "input", valueAtEvent: "한", selectionStart: 1, inputType: "insertText" },
    { ...down, t: 1, keyCode: 229, which: 229 },
    { t: 2, type: "compositionend", valueAtEvent: "한" },
    { ...down, t: 100 },
  ] }, box, { beforeEvent: e => { time = e.t; } });
  assert.equal(submits, 1);
  assert.deepEqual(seen, [
    [0, "beforeinput", "", 0, false, false, undefined, undefined, undefined, false],
    [0, "input", "한", 1, false, false, undefined, undefined, "insertText", false],
    [1, "keydown", "한", 1, true, false, 229, 229, undefined, false],
    [100, "keydown", "한", 1, true, true, undefined, undefined, undefined, false],
  ]);
  detach();
  replayTrace({ ...fixture, events: [{ ...down, t: 101 }] }, box);
  assert.equal(submits, 1);
});

test("legacy values stay post-dispatch and unsupported targets fail clearly", () => {
  const box = textarea();
  let during;
  box.addEventListener("input", () => { during = box.value; });
  replayTrace({ ...fixture, schemaVersion: 1, events: [{ t: 0, type: "input", valueAfter: "a" }] }, box);
  assert.equal(during, "");
  assert.equal(box.value, "a");
  assert.throws(() => replayTrace(fixture, {}), /textarea/);
});


test("file name and synthetic labels agree in both directions", () => {
  assert.deepEqual(validateFile("synthetic-unit.json", fixture), []);
  assert.match(validateFile("synthetic-other.json", fixture).join(), /filename/);
  assert.match(validateFile("synthetic-unit.json", { ...fixture, synthetic: false }).join(), /prefix/);
  assert.match(validateFile("unit.json", { ...fixture, id: "unit" }).join(), /prefix/);
  assert.deepEqual(validateFile("synthetic/synthetic-unit.json", fixture), []);
  assert.match(validateFile("device/synthetic-unit.json", fixture).join(), /directory/);
});
