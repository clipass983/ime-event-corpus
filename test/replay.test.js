import { test } from "node:test";
import assert from "node:assert/strict";
import { validateTrace } from "../src/replay.js";
import { readdir, readFile } from "node:fs/promises";

test("all bundled traces validate", async () => {
  const dir = new URL("../traces/", import.meta.url);
  const files = (await readdir(dir)).filter((name) => name.endsWith(".json"));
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
