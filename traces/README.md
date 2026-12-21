# Traces, by provenance

Recordings are separated by where they were captured. The directory, the
`provenance` field in the JSON, and the id prefix always agree; CI checks
all three.

- `device/` — real hardware, recorded by a person. Contributions go here.
- `vm/` — a real OS + IME + browser running in a virtual machine
  (GitHub Actions runners), driven by automated keystrokes through the
  real IME. Not synthetic: the event sequence comes from the actual
  software stack.
- `emulator/` — Android emulator with a real keyboard app (Gboard).
- `simulator/` — iOS Simulator. Close to a device, not identical.
- `synthetic/` — hand-written examples. They establish no browser
  behavior.

A `vm/` trace never substitutes for a `device/` trace of the same
environment; it is a baseline that can be re-recorded automatically when
browsers update. Device traces for every environment remain wanted.
