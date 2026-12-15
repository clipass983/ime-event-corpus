// Reference heuristic tested with synthetic sequences.
export function isComposingEvent(event) {
  if (!event) return false;
  return Boolean(
    event.isComposing ||
    event.keyCode === 229 ||
    event.which === 229 ||
    event.key === "Process"
  );
}

const SELECTION_KEYS = new Set([
  " ",
  "Spacebar",
  "0", "1", "2", "3", "4", "5", "6", "7", "8", "9",
]);

function isSelectionKey(event) {
  if (!event) return false;
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return false;
  if (SELECTION_KEYS.has(event.key)) return true;
  return /^Digit[0-9]$/.test(event.code || "") ||
    /^Numpad[0-9]$/.test(event.code || "") ||
    event.code === "Space";
}

/**
 * Create a stateful guard for one input element.
 *
 * Why stateful: some browsers (notably Safari) fire compositionend before
 * the confirming Enter keydown, so event.isComposing is already false.
 * A short cooldown after a composition that did not end by candidate
 * selection heuristically absorbs one Enter. Selection is only inferred.
 */
export function createImeGuard(options = {}) {
  const cooldownMs = options.cooldownMs ?? 50;
  const now = options.now || (() => Date.now());

  let composing = false;
  let suppressEnterUntil = -Infinity;
  const suppressed = new WeakSet();
  let blurred = false;
  let lastKeydown = null;

  return {
    get composing() {
      return composing;
    },
    handleEvent(event) {
      if (!event) return;
      if (event.type === "compositionstart") {
        blurred = false;
        composing = true;
        suppressEnterUntil = -Infinity;
        lastKeydown = null;
      } else if (event.type === "compositionend") {
        if (blurred) return;
        composing = false;
        // An Enter already seen during composition needs no second block.
        suppressEnterUntil = isSelectionKey(lastKeydown) || lastKeydown?.key === "Enter"
          ? -Infinity : now() + cooldownMs;
        lastKeydown = null;
      } else if (event.type === "keydown") {
        if (composing) lastKeydown = event;
        if (event.key === "Enter") {
          if (now() < suppressEnterUntil) suppressed.add(event);
          suppressEnterUntil = -Infinity;
        }
      } else if (event.type === "keyup") {
        if (event.key === "Enter") suppressEnterUntil = -Infinity;
        if (isSelectionKey(lastKeydown)) lastKeydown = null;
      } else if (event.type === "focus" || event.type === "blur") {
        blurred = event.type === "blur";
        composing = false;
        suppressEnterUntil = -Infinity;
        lastKeydown = null;
      }
    },
    /** True for a likely IME key. */
    isImeKey(event) {
      if (suppressed.has(event) || isComposingEvent(event)) return true;
      if (composing) return true;
      if (
        event &&
        event.type === "keydown" &&
        event.key === "Enter" &&
        now() < suppressEnterUntil
      ) {
        return true;
      }
      return false;
    },
    /** True when this keydown should submit: plain Enter, not IME, not Shift. */
    shouldSubmitOnEnter(event, submitOptions = {}) {
      if (!event || event.type !== "keydown" || event.key !== "Enter") {
        return false;
      }
      if (event.repeat || event.defaultPrevented || event.altKey) return false;
      if (!submitOptions.requireCtrlOrMeta && (event.ctrlKey || event.metaKey)) return false;
      if (event.shiftKey && !submitOptions.allowShift) return false;
      if (submitOptions.requireCtrlOrMeta && !(event.ctrlKey || event.metaKey)) {
        return false;
      }
      return !this.isImeKey(event);
    },
  };
}

/**
 * Attach composition tracking + Enter handling to an element.
 * Returns a detach function.
 */
export function attachEnterHandler(element, onSubmit, options = {}) {
  const guard = createImeGuard(options);
  const tracked = ["compositionstart", "compositionend", "blur", "focus", "keyup"];
  const onTracked = (event) => guard.handleEvent(event);
  const onKeydown = (event) => {
    const submit = guard.shouldSubmitOnEnter(event, options);
    guard.handleEvent(event);
    if (submit) {
      if (options.preventDefault !== false) event.preventDefault();
      onSubmit(event);
    }
  };
  for (const type of tracked) element.addEventListener(type, onTracked);
  element.addEventListener("keydown", onKeydown);
  return () => {
    for (const type of tracked) element.removeEventListener(type, onTracked);
    element.removeEventListener("keydown", onKeydown);
  };
}
