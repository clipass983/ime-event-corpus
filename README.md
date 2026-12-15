# ime-event-corpus

Real-device IME event traces for CJK input, replay fixtures for CI, and a
tiny Enter guard whose behavior is pinned by those traces.

Japanese README: [README.ja.md](README.ja.md)

## Why

Pressing Enter to confirm an IME conversion must not submit a chat message.
Everyone knows the rule; nobody can test it. The order of `keydown`,
`compositionstart/update/end`, `beforeinput`, and `input` — plus
`isComposing` and the legacy `keyCode 229` — differs across OS, browser,
IME, and mobile keyboard, and changes between versions. Automated tests
that call `fill()` never enter the composition path at all.

An AI can explain the general rule. It cannot tell you what a specific
device actually sent. That evidence is this corpus.

## What is here

- `traces/` — event traces as JSON, one file per environment and task.
  Files named `synthetic-*` are hand-written examples, clearly marked.
  Real-device traces are the point; see Contributing.
- `capture/index.html` — a capture page. Pick a fixed task, type it with
  your real IME, download the trace JSON. Nothing is uploaded.
- `src/index.js` — a zero-dependency Enter guard
  (`createImeGuard`, `attachEnterHandler`, `isComposingEvent`).
- `src/replay.js` — `validateTrace` and `replayTrace` for CI fixtures.

## Use the guard

```js
import { attachEnterHandler } from "ime-event-corpus";

const detach = attachEnterHandler(textarea, () => sendMessage());
```

Confirming a conversion with Enter never submits. A real Enter after
candidate selection submits immediately. Shift+Enter inserts a newline.

## Replay a trace in tests

```js
import { replayTrace } from "ime-event-corpus/replay";
import trace from "ime-event-corpus/traces/synthetic-safari-ja-confirm-enter.json"
  with { type: "json" };

replayTrace(trace, textarea);
```

Replay dispatches synthetic events in the recorded order and restores the
recorded value and selection. It cannot reproduce trusted events, the
candidate window, or browser-internal DOM Range behavior. It pins the
event order and values your handler observes.

## Contributing a trace (the main contribution)

1. Open `capture/index.html` (or run `npm run capture`).
2. Fill in your OS, browser, and IME. Pick a task.
3. Press Start, type only the fixed task text, press Stop.
4. Download the JSON, put it in `traces/`, and open a pull request.

One environment is one pull request. Japanese, Korean, Chinese, Vietnamese,
dead-key layouts, Gboard, Samsung Keyboard, iOS flick — every environment
you own is a missing data point. Never type personal information; tasks use
fixed text only.

## Honest limits

- The corpus starts small. Its value grows with contributed environments.
- Synthetic traces are examples, not evidence. They are marked as such.
- The guard is a reference implementation, not the product. If your
  framework already handles IME Enter correctly, use the traces to prove it.

## License

MIT
