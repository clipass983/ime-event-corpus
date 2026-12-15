/**
 * Validate and replay IME event traces.
 *
 * Replay dispatches synthetic events in the recorded order and restores the
 * recorded value/selection after each event. It cannot reproduce trusted
 * events, the candidate window, or browser-internal DOM Range behavior;
 * it pins the event order and values an application handler observes.
 */

export const TRACE_SCHEMA_VERSION = 1;

const EVENT_TYPES = new Set([
  "keydown",
  "keyup",
  "beforeinput",
  "input",
  "compositionstart",
  "compositionupdate",
  "compositionend",
]);

export function validateTrace(trace) {
  const errors = [];
  if (!trace || typeof trace !== "object") return ["trace must be an object"];
  if (trace.schemaVersion !== TRACE_SCHEMA_VERSION) {
    errors.push(`schemaVersion must be ${TRACE_SCHEMA_VERSION}`);
  }
  if (!trace.id || typeof trace.id !== "string") errors.push("id is required");
  if (!trace.task || typeof trace.task !== "string") {
    errors.push("task is required");
  }
  const env = trace.environment;
  if (!env || typeof env !== "object") {
    errors.push("environment is required");
  } else {
    for (const field of ["language", "os", "browser", "ime"]) {
      if (!env[field] || typeof env[field] !== "string") {
        errors.push(`environment.${field} is required`);
      }
    }
  }
  if (!Array.isArray(trace.events) || trace.events.length === 0) {
    errors.push("events must be a non-empty array");
    return errors;
  }
  let previousT = -Infinity;
  trace.events.forEach((event, index) => {
    if (!EVENT_TYPES.has(event.type)) {
      errors.push(`events[${index}].type is not supported: ${event.type}`);
    }
    if (typeof event.t !== "number" || event.t < previousT) {
      errors.push(`events[${index}].t must be non-decreasing`);
    }
    previousT = event.t;
  });
  return errors;
}

function toDomEvent(record) {
  const init = { bubbles: true, cancelable: true };
  if (record.type === "keydown" || record.type === "keyup") {
    return new KeyboardEvent(record.type, {
      ...init,
      key: record.key ?? "",
      code: record.code ?? "",
      isComposing: Boolean(record.isComposing),
      shiftKey: Boolean(record.shiftKey),
      ctrlKey: Boolean(record.ctrlKey),
      altKey: Boolean(record.altKey),
      metaKey: Boolean(record.metaKey),
      repeat: Boolean(record.repeat),
    });
  }
  if (record.type === "beforeinput" || record.type === "input") {
    return new InputEvent(record.type, {
      ...init,
      data: record.data ?? null,
      inputType: record.inputType ?? "",
      isComposing: Boolean(record.isComposing),
    });
  }
  return new CompositionEvent(record.type, {
    ...init,
    data: record.data ?? "",
  });
}

/**
 * Replay a trace against an element (input, textarea, or contenteditable).
 * Returns the list of dispatched event records.
 */
export function replayTrace(trace, element) {
  const errors = validateTrace(trace);
  if (errors.length) {
    throw new Error(`invalid trace: ${errors.join("; ")}`);
  }
  for (const record of trace.events) {
    element.dispatchEvent(toDomEvent(record));
    if (typeof record.valueAfter === "string" && "value" in element) {
      element.value = record.valueAfter;
    }
    if (
      typeof record.selectionStart === "number" &&
      typeof element.setSelectionRange === "function"
    ) {
      try {
        element.setSelectionRange(
          record.selectionStart,
          record.selectionEnd ?? record.selectionStart
        );
      } catch {
        // Some input types reject selection ranges; value is already set.
      }
    }
  }
  return trace.events;
}
