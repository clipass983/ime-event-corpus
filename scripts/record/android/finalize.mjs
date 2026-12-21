// Turn the raw capture-page JSON into an emulator trace.
// Usage: node finalize.mjs <raw.json> <meta.json> <outDir>
// meta: {os, browser, browserMajor, androidVer, ime, imeSlug, device, task}
// Fails (exit 1, writes nothing) unless composition events and 日本 are present.
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { validateFile } from "../../validate-file.js";

const [rawPath, metaPath, outDir] = process.argv.slice(2);
const raw = JSON.parse(await readFile(rawPath, "utf8"));
const meta = JSON.parse(await readFile(metaPath, "utf8"));

const trace = typeof raw === "string" ? JSON.parse(raw) : raw;
const events = trace.events ?? [];
const types = events.map(e => e.type);
const blob = JSON.stringify(events);
const problems = [];
if (!types.some(t => t.startsWith("composition"))) problems.push("no composition events");
if (!blob.includes("日本")) problems.push("日本 not in events");
if (trace.synthetic) problems.push("trace marked synthetic");
const finalValue = [...events].reverse().find(e => e.valueAtEvent)?.valueAtEvent ?? "";
if (!finalValue.includes("日本")) problems.push(`final value lacks 日本: ${JSON.stringify(finalValue)}`);
if (problems.length) {
  console.error("REJECT:", problems.join("; "));
  console.error("types:", types.join(","));
  console.error("finalValue:", JSON.stringify(finalValue));
  process.exit(1);
}

trace.provenance = "emulator";
trace.synthetic = false;
trace.task = meta.task;
trace.id = `emulator-chrome-${meta.browserMajor}-android-${meta.androidVer}-${meta.imeSlug}-${meta.task}`;
trace.environment = {
  language: "ja",
  os: meta.os,
  browser: meta.browser,
  ime: meta.ime,
  target: "textarea",
  device: meta.device,
  keyboard: "on-screen",
};
const errors = validateFile(`emulator/${trace.id}.json`, trace);
if (errors.length) { console.error("validateFile:", errors.join("; ")); process.exit(1); }

await mkdir(outDir, { recursive: true });
await mkdir("traces/emulator", { recursive: true });
const json = JSON.stringify(trace, null, 2) + "\n";
await writeFile(`${outDir}/${trace.id}.json`, json);
await writeFile(`traces/emulator/${trace.id}.json`, json);
console.log(JSON.stringify({
  id: trace.id, events: events.length, types,
  finalValue, capturedAt: trace.capturedAt, environment: trace.environment,
}, null, 2));
