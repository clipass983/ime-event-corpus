# Contributing

The most valuable contribution is one real-device trace.

## Add a trace

1. Open `capture/index.html` in the browser you want to record, or run
   `npm run capture` and open the printed URL.
2. Fill in language, OS, browser, and IME/keyboard as exactly as you can,
   including versions.
3. Pick a task, press Start, type only the fixed task text, press Stop.
4. Download the JSON into `traces/` and open a pull request.

Rules:

- Fixed task text only. Never record personal information.
- Do not edit the recorded events by hand. If the capture looks wrong,
  record again and say so in the PR.
- One environment per PR. Duplicates of an existing environment are still
  useful when the browser or IME version differs.
- `synthetic: true` is only for hand-written examples, never for captures.

## Other contributions

- New capture tasks (cancel, backspace, candidate paging, reconversion).
- Replay adapters for Playwright, Vitest, Testing Library, or jsdom.
- Guard fixes — but every behavior change needs a trace that proves it.

## Development

```sh
npm test
npm run validate
npm run capture
```

Zero dependencies. Node 18+.
