import { readdir, readFile } from "node:fs/promises";
import { validateFile } from "./validate-file.js";

const dir = new URL("../traces/", import.meta.url);
const entries = await readdir(dir, { recursive: true });
// readdir returns OS separators; normalize so this also works on Windows.
const files = entries
  .filter((name) => name.endsWith(".json"))
  .map((name) => name.split("\\").join("/"))
  .sort();
let failed = false;
const counts = {};
for (const file of files) {
  const trace = JSON.parse(
    await readFile(new URL(file.split("/").map(encodeURIComponent).join("/"), dir), "utf8"));
  const errors = validateFile(file, trace);
  if (errors.length) {
    failed = true;
    console.error(`${file}: ${errors.join("; ")}`);
  } else {
    counts[trace.provenance] = (counts[trace.provenance] ?? 0) + 1;
    console.log(`${file}: ok (${trace.events.length} events)`);
  }
}
console.log("counts:", JSON.stringify(counts));
process.exit(failed ? 1 : 0);
