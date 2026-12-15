import { readdir, readFile } from "node:fs/promises";
import { validateFile } from "./validate-file.js";

const dir = new URL("../traces/", import.meta.url);
const files = (await readdir(dir)).filter((name) => name.endsWith(".json"));
let failed = false;
for (const file of files) {
  const trace = JSON.parse(await readFile(new URL(encodeURIComponent(file), dir), "utf8"));
  const errors = validateFile(file, trace);
  if (errors.length) {
    failed = true;
    console.error(`${file}: ${errors.join("; ")}`);
  } else {
    console.log(`${file}: ok (${trace.events.length} events${trace.synthetic ? ", synthetic" : ""})`);
  }
}
process.exit(failed ? 1 : 0);
