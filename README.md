# ime-event-corpus

> **Archived (2026-12-21).** This project has ended and is no longer
> maintained or accepting contributions. The 18 traces recorded up to
> 2026-12-21 remain as-is for reference.

[日本語](README.ja.md) · [Record one trace](https://clipass983.github.io/ime-event-corpus/) · [JSON Schema](schema/trace.schema.json)

**Current coverage is 2 device recordings, 11 VM recordings, 1 Android
emulator recording, 1 iOS simulator recording, and 3 synthetic
examples.** The device traces are Japanese on Chrome 159 / Windows 11 /
Microsoft IME and Safari / iOS 18.7 (iPhone). The automated recordings
cover Linux (Chrome/Firefox × fcitx5 mozc/hangul/pinyin), Windows
(Chrome/Edge × Microsoft IME ja/ko), macOS (Chrome/Kotoeri), Android
(Gboard), and iOS Simulator (Safari) — see
[docs/automation.md](docs/automation.md). Traces are separated by
provenance under `traces/` — `device/` (real hardware, contributions),
`vm/` and `emulator/` and `simulator/` (automated recordings through a
real IME on virtual hardware), and `synthetic/` (hand-written examples,
which establish no browser behavior). See
[traces/README.md](traces/README.md). Every other device environment is
still wanted.

## Contribute in one browser

Open the [capture page](https://clipass983.github.io/ime-event-corpus/), or run
`npm run capture` locally and visit the printed loopback URL.
Choose a task and enter language, OS, browser and IME with versions. Press
Start, do the task once, then Stop. The textarea allows normal editing.
Review the JSON for private data, then press **Submit via GitHub**. It
copies the JSON and opens GitHub's new-file page with the
`traces/device/<id>.json` filename filled in; paste once and open the pull
request — no download needed.
See [the checklist](CONTRIBUTING.md) for mobile instructions and what to report.

- 日本語（ja）にほん →「日本」をタップ → 改行
- 한국어 (ko) 한 입력 후 엔터 한 번
- 中文 (zh) 输入 nihao，点选「你好」，再按回车

A recording without any keydown events is useful too. We especially need
Safari confirmation, Korean syllable completion and mobile candidate taps.

## Exercise a handler in CI

From the checkout, in a Vitest test with a jsdom environment or a Node ESM
test with a jsdom document, use a fresh textarea and a trace-specific
assertion. This example checks the synthetic Safari-like sequence.

```js
import { readFile } from "node:fs/promises";
import assert from "node:assert/strict";
import { attachEnterHandler } from "ime-event-corpus";
import { replayTrace } from "ime-event-corpus/replay";

const trace = JSON.parse(await readFile("traces/synthetic/synthetic-safari-ja-confirm-enter.json", "utf8"));
const box = document.createElement("textarea");
let t = 0;
const submissions = [];
const detach = attachEnterHandler(box, () => submissions.push(t), { now: () => t });
replayTrace(trace, box, { beforeEvent: record => { t = record.t; } });
detach();
assert.deepEqual(submissions, [900]);
```

With Playwright, serve the module from the test app and run replay in
the page. Pass the parsed JSON across the boundary. For example, with an
already loaded app that exposes `/src/replay.js` and a textarea:

```js
await page.locator("textarea").evaluate(async (box, trace) => {
  const { replayTrace } = await import("/src/replay.js");
  replayTrace(trace, box);
}, trace);
// Assert your app's message count or captured handler log here.
```

Replay is synchronous. Array order breaks ties in elapsed milliseconds
(`t`). Inject time into any time-sensitive handler as above. The hook
doesn't advance browser timers or change event timestamps.

- **v2** restores `valueAtEvent` and selection before dispatch, as observed
  at listener entry. A keydown or beforeinput may precede the edit.
- **v1** applies optional `valueAfter` and selection after dispatch. Older
  frame-based captures can contain later edits. Keep their version intact.
- Use a textarea or selection-capable text input. Replay uses its DOM realm,
  with Event fallback for missing constructors. It dispatches untrusted
  events and follows the recording even if a listener cancels an event.
  There is no native editing, focus transfer, candidate UI, contenteditable
  range support or guarantee of framework state synchronization.

## Optional Enter guard

`attachEnterHandler(textarea, onSubmit)` returns a detach function. It
prevents the default on accepted submits unless `preventDefault: false`.
Plain Enter is the default. Use `requireCtrlOrMeta: true` for shortcuts
or `allowShift: true` to permit Shift. Repeats, canceled events and Alt
are ignored. For manual tracking call `guard.handleEvent` for composition
start/end, focus, blur, keydown and keyup on one control.

The 50 ms cooldown (`cooldownMs`) guesses whether the next Enter confirmed
composition. A Space or digit held at composition end suggests selection,
but Space can also cycle candidates. A tap or Korean commit can lack a
distinguishing key. False sends and missed submits remain possible. The
guard only handles keydown callbacks. Test native form submission and
keyboard actions that emit only input events separately.

Zero runtime dependencies. Node 18+ for scripts. MIT.
