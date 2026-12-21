export const TRACE_SCHEMA_VERSION = 2;

const types = new Set(["focus", "blur", "keydown", "keyup", "beforeinput", "input",
  "compositionstart", "compositionupdate", "compositionend"]);
const object = x => x !== null && typeof x === "object" && !Array.isArray(x);
const nonempty = x => typeof x === "string" && x.trim() !== "";

export function validateTrace(trace) {
  if (!object(trace)) return ["trace must be an object"];
  const errors = [];
  const v2 = trace.schemaVersion === 2;
  if (!v2 && trace.schemaVersion !== 1) errors.push("schemaVersion must be 1 or 2");
  if (typeof trace.id !== "string" || !/^[a-z0-9][a-z0-9-]*$/.test(trace.id)) errors.push("invalid id");
  if (!nonempty(trace.task)) errors.push("task is required");
  if ((v2 || "synthetic" in trace) && typeof trace.synthetic !== "boolean")
    errors.push("synthetic must be boolean");
  const provenances = ["device", "vm", "emulator", "simulator", "synthetic"];
  if ((v2 || "provenance" in trace) && !provenances.includes(trace.provenance))
    errors.push("provenance must be device, vm, emulator, simulator or synthetic");
  if (trace.synthetic === true && trace.provenance !== "synthetic")
    errors.push("synthetic traces must have provenance synthetic");
  if (trace.provenance === "synthetic" && trace.synthetic !== true)
    errors.push("provenance synthetic requires synthetic true");
  if ("capturedAt" in trace) {
    const date = trace.capturedAt;
    if (typeof date !== "string" || !/^\d{4}-\d\d-\d\d$/.test(date) ||
        !Number.isFinite(Date.parse(date)) || new Date(date).toISOString().slice(0, 10) !== date)
      errors.push("invalid capturedAt");
  }
  const env = trace.environment;
  if (!object(env)) errors.push("environment is required");
  else {
    for (const key of ["language", "os", "browser", "ime"])
      if (!nonempty(env[key])) errors.push(`environment.${key} is required`);
    for (const key of ["keyboard", "device", "target", "userAgent"])
      if (key in env && typeof env[key] !== "string") errors.push(`invalid environment.${key}`);
  }
  if (!Array.isArray(trace.events) || !trace.events.length)
    return [...errors, "events must be a non-empty array"];
  let previous = 0;
  for (const [index, e] of trace.events.entries()) {
    const invalid = key => errors.push(`events[${index}].${key} is invalid`);
    if (!object(e)) {
      errors.push(`events[${index}] must be an object`);
      continue;
    }
    if (!types.has(e.type)) invalid("type");
    if (!Number.isFinite(e.t) || e.t < previous) invalid("t");
    else previous = e.t;
    for (const key of ["key", "code", "inputType"])
      if (key in e && typeof e[key] !== "string") invalid(key);
    if ("data" in e && e.data !== null && typeof e.data !== "string") invalid("data");
    for (const key of ["bubbles", "cancelable", "composed", "isTrusted", "isComposing",
                       "repeat", "shiftKey", "altKey", "ctrlKey", "metaKey"])
      if (key in e && typeof e[key] !== "boolean") invalid(key);
    for (const key of ["keyCode", "which", "location", "selectionStart", "selectionEnd"])
      if (key in e && (!Number.isInteger(e[key]) || e[key] < 0)) invalid(key);
    if ("selectionDirection" in e && !["none", "forward", "backward"].includes(e.selectionDirection))
      invalid("selectionDirection");
    if (v2 ? typeof e.valueAtEvent !== "string" || "valueAfter" in e :
        "valueAtEvent" in e || ("valueAfter" in e && typeof e.valueAfter !== "string"))
      invalid("value snapshot");
    const value = v2 ? e.valueAtEvent : e.valueAfter;
    if (e.selectionStart > e.selectionEnd || e.selectionStart > value?.length ||
        e.selectionEnd > value?.length || ("selectionEnd" in e && !("selectionStart" in e)))
      invalid("selection");
  }
  return errors;
}

function toDomEvent(record, realm) {
  const { type } = record;
  const focus = type === "focus" || type === "blur";
  const keyboard = type === "keydown" || type === "keyup";
  const input = type === "beforeinput" || type === "input";
  const Constructor = focus ? realm.FocusEvent : keyboard ? realm.KeyboardEvent :
    input ? realm.InputEvent : realm.CompositionEvent;
  const init = {
    bubbles: record.bubbles ?? !focus,
    cancelable: record.cancelable ?? (keyboard || type === "beforeinput" || type === "compositionstart"),
    composed: record.composed ?? true,
  };
  const fields = keyboard ? ["key", "code", "location", "keyCode", "which", "repeat",
    "isComposing", "shiftKey", "altKey", "ctrlKey", "metaKey"] :
    input ? ["data", "inputType", "isComposing"] : focus ? [] : ["data"];
  for (const key of fields) if (key in record) init[key] = record[key];
  const event = new (Constructor ?? realm.Event)(type, init);
  // Some DOM implementations ignore legacy codes or InputEvent fields.
  for (const key of fields) {
    if (key in record && event[key] !== record[key])
      Object.defineProperty(event, key, { value: record[key] });
  }
  return event;
}

function restore(element, value, record) {
  if (value !== undefined && element.value !== value) element.value = value;
  if (record.selectionStart !== undefined) {
    element.setSelectionRange(record.selectionStart, record.selectionEnd ?? record.selectionStart,
      record.selectionDirection ?? "none");
  }
}

// Synchronous. beforeEvent lets tests advance a guard's injected clock.
export function replayTrace(trace, element, { beforeEvent } = {}) {
  const errors = validateTrace(trace);
  if (errors.length) throw new Error(`invalid trace: ${errors.join("; ")}`);
  if (!("value" in element) || typeof element.setSelectionRange !== "function" ||
      element.selectionStart === null) throw new TypeError("Expected text input or textarea");
  const realm = element.ownerDocument?.defaultView ?? globalThis;
  for (const record of trace.events) {
    beforeEvent?.(record);
    if (trace.schemaVersion === 2) restore(element, record.valueAtEvent, record);
    element.dispatchEvent(toDomEvent(record, realm));
    if (trace.schemaVersion === 1) restore(element, record.valueAfter, record);
  }
  return trace.events;
}
