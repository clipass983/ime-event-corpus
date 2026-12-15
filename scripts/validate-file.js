import { validateTrace } from "../src/replay.js";

export function validateFile(file, trace) {
  const errors = validateTrace(trace);
  if (file !== trace?.id + ".json") errors.push("filename must match id");
  if (file.startsWith("synthetic-") !== (trace?.synthetic === true)) {
    errors.push("synthetic prefix and flag must agree");
  }
  return errors;
}
