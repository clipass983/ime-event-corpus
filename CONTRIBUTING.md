# Contribute one real recording

1. Open the [capture page](https://clipass983.github.io/ime-event-corpus/) in your browser.
   No build or account is needed for capture. Alternatively run
   `npm run capture` with Node 18+ on that computer. The URL works only
   on that computer. On phones, transfer the standalone HTML and open it
   in a browser that runs local scripts, or use your own static HTTPS host.
2. Pick one task. Enter ja, ko or zh (variants like zh-Hant work), OS and
   browser versions, IME name and version if known. Include layout and
   physical or on-screen keyboard. Leave out identifiers and account names.
3. Press Start. Type the fixed text once with your IME. Follow the indicated
   Space, digit, tap or Return sequence. Do not paste. For Japanese conversion
   choose 日本 for にほん or 漢字 for かんじ. Wait for the last key release
   or edit before Stop. Stop can blur the textarea and commit pending text.
   A newline is expected in some tasks. There is no send button.
4. Inspect the preview **before sharing**. It includes keys, intermediate
   text, suggestions committed to the box, selection, timing and metadata.
   The page sends no trace. Your keyboard, synced clipboard and download
   folder may have their own data policies. Discard and repeat if private
   data appears. Never edit the event sequence to match expectations.
5. Press **Submit via GitHub**: it opens GitHub's new-file editor with
   `traces/<id>.json` already filled in, so you only propose the file and
   create the pull request. Downloading the JSON or copying the preview
   into `traces/<id>.json` yourself also works. Keep the generated version
   and flags. CI runs `npm test` and `npm run validate`. One environment
   per PR is enough.

## PR notes (日本語・한국어・中文 welcome)

- Which task, keyboard layout and input mode did you use?
- Which actions chose or committed text? For each Return, did you intend
  confirmation, a newline or submission? Mention any different key label.
- What did you see, including unexpected behavior or a commit on Stop?

A missing keydown is valuable evidence. Describe the action in the PR.
Reviewers should compare the task and notes to the event order, check
privacy and provenance, and keep surprising results. Validation checks
structure and timing only. It cannot prove device origin or intent.

## Development

Keep hand-written or automated examples marked `synthetic: true` with
a `synthetic-` id and filename. Use v2 for new recordings. Include a
regression test for guard or replay changes. Label hypotheses clearly.
The JSON Schema covers structure. Runtime validation additionally checks
time order and UTF-16 selection bounds. The CLI checks filenames and
synthetic prefixes. Keep the project dependency-free and MIT licensed.
