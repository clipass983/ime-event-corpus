/**
 * ime-event-corpus — tiny IME Enter guard.
 *
 * The corpus is the product. This guard is a reference implementation whose
 * behavior is pinned by real-device traces in ../traces.
 */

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
  "1", "2", "3", "4", "5", "6", "7", "8", "9",
]);

function isSelectionKey(event) {
  if (!event) return false;
  if (SELECTION_KEYS.has(event.key)) return true;
  return /^Digit[1-9]$/.test(event.code || "") ||
    /^Numpad[1-9]$/.test(event.code || "") ||
    event.code === "Space";
}

/**
 * Create a stateful guard for one input element.
 *
 * Why stateful: some browsers (notably Safari) fire compositionend before
 * the confirming Enter keydown, so event.isComposing is already false.
 * A short cooldown after a composition that did not end by candidate
 * selection absorbs that Enter. A real Enter after selection passes at once.
 */
export function createImeGuard(options = {}) {
  const cooldownMs = options.cooldownMs ?? 50;
  const now = options.now || (() => Date.now());

  let composing = false;
  let suppressEnterUntil = 0;
  let lastKeydown = null;

  return {
    get composing() {
      return composing;
    },
    handleEvent(event) {
      if (!event) return;
      if (event.type === "compositionstart") {
        composing = true;
      } else if (event.type === "compositionend") {
        composing = false;
        if (!isSelectionKey(lastKeydown)) {
          suppressEnterUntil = now() + cooldownMs;
        }
      } else if (event.type === "keydown") {
        lastKeydown = event;
      } else if (event.type === "blur") {
        composing = false;
        suppressEnterUntil = 0;
        lastKeydown = null;
      }
    },
    /** True when this keydown is an IME-confirming key, not a real action. */
    isImeKey(event) {
      if (isComposingEvent(event)) return true;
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
  const tracked = ["compositionstart", "compositionend", "blur"];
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
