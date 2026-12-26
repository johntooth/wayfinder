# Implementation summary — handoff delivery and rework

**Version:** PATCH — 0.64.1 (0.65.1 is taken by an open pull request).
**Base:** `main`. **Source issue:** none.

## Root causes and fixes

- **Rework never redelivered.** `RunHandoffNode` counted a `superseded` handoff as
  delivered. It is now owed again, and deliveries are matched by flow and slot, so a
  step filling two slots of one flow can redo or retry either.
- **Second endpoint session.** `findEndpoint` skipped superseded rows; it now skips
  only failed ones.
- **Document clash.** `CarryHandoffDocuments` refers to the copy the target session
  already holds instead of storing the upload again on the same unique path. The old
  clean-up also deleted the first copy's stored file.
- **One failure stranded the rest.** Every target is attempted. `RunHandoffNode` returns
  the delivered sessions together with a `failure`, so the API starts them and
  `runUnattendedStep` then fails the step. An error while recording or settling
  afterwards is reported the same way.
- **Half-made handoffs.** One that breaks after its row exists is marked `failed`, and a
  session it had just started is closed as `abandoned`.
- **Stale starting inputs.** `replaceStartingInputs` replaces the endpoint's
  `trigger_payload` and posts the new insights when the redone slot is the one that
  started it. `SessionUpdate` gains `triggerPayload`.

## Files

- **Created:** application `replace-starting-inputs.ts`.
- **Modified:** domain `run-started-message.ts`, `session-repository.ts`; application
  `run-handoff-node.ts`, `carry-handoff-documents.ts`, `unattended-step.ts`; adapters
  `drizzle-session-repository.ts`; API `turn-helpers.ts` (a comment); `docs/features.md`.

## Migrations

None.

## Tests

- **Regression:** `run-handoff-node.test.ts` ("a contribution sent back for changes",
  "some targets fail"), `carry-handoff-documents.test.ts`, `advance-unattended-run.test.ts`,
  `run-started-message.test.ts`, `drizzle-session-repository.test.ts`.
- **Checked once against Postgres 16**, with the real repositories and an in-memory file
  store: contribute, request changes, redo with a new value and a new document. The
  redone contribution reached the same endpoint with both documents, the join held and
  then released, and the starting inputs and slot field both read the new value. The old
  carrier, run on the same data, failed and deleted the endpoint's file.
- **No e2e:** none of the six groups in `e2e-test-policy.md` applies.

## Known limitations

- Documents replaced during rework stay in the endpoint session beside the new ones, so
  its AI can still read them.
- When every target fails, the chat still says nothing; the run is marked failed and its
  owner is emailed, as before.
- A step listing one flow twice with no slot cannot tell the two apart on a retry.
