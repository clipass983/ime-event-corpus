import { validateTrace } from "../src/replay.js";

// file is the path relative to traces/, e.g. "device/device-....json".
// A bare filename is accepted for unit fixtures; then only the id prefix
// and synthetic flag are checked.
export function validateFile(file, trace) {
  const errors = validateTrace(trace);
  const parts = file.split("/");
  const name = parts.at(-1);
  if (name !== trace?.id + ".json") errors.push("filename must match id");
  const prefix = trace?.id?.split("-")[0];
  if (prefix !== trace?.provenance) {
    errors.push("id prefix must match provenance");
  }
  if (parts.length > 1 && parts.at(-2) !== trace?.provenance) {
    errors.push("directory must match provenance");
  }
  if (name.startsWith("synthetic-") !== (trace?.synthetic === true)) {
    errors.push("synthetic prefix and flag must agree");
  }
  return errors;
}
