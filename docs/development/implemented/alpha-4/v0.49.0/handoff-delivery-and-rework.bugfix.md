# Bug fix — handoff delivery and rework

No GitHub issue. Severity: 2a–2c high, 3 medium. Base: `main` (handoffs exist only in alpha-4).

## Approved change summary

A contribution an approver sends back is delivered again, to the same slot of the
same endpoint session, with its documents. When a handoff step has several targets
and one fails, the others still start and are recorded, and a retry sends only what
failed.

- **2a — as intended (ADR-076 §6):** a target whose earlier handoff was `superseded`
  is handed off again. **Today:** it counts as delivered. Deliveries are matched by
  flow **and slot**, so one step filling two slots of a flow can redo either.
- **2b — as intended:** a superseded handoff still names the case's endpoint session.
  **Today:** it is ignored, so a sole contributor's rework would start a second one.
- **2c — as intended:** an upload the endpoint already holds a copy of is referenced,
  not copied again. **Today:** the second copy collides on `storage_path`.
- **3 — as intended:** every target is attempted, delivered ones always start and are
  recorded, then the step is marked failed. **Today:** the first failure loses them.
  Targets refused in the checks before anything is written still stop the whole step
  (ADR-075 §3).
- A handoff that breaks after its row exists is marked `failed`, and a session it had
  just started is closed as `abandoned`.
- When the redone contribution is the one that started the endpoint, its values
  replace the endpoint's starting inputs and the insights its AI reads. Other slots'
  rework leaves them alone.
- The source chat says what was handed off, what was not, and why.
- No migration. No e2e: none of the six groups in `e2e-test-policy.md` applies.
- **Out of scope:** documents replaced during rework stay in the endpoint session; a
  step listing one flow twice with no slot cannot tell the two apart on a retry.

## 1. Rework is never redelivered (2a)

**Root cause.** `RunHandoffNode.execute` builds the set of targets already handed off
from every row that is not `failed`, keyed by flow. `SendChangesToContribution` marks
the replaced row `superseded`, so the re-run finds nothing to do, and the endpoint
waits on the slot for good.

**Reproduction.** Fill a slot; have the endpoint's approval request changes from that
slot; finish the reopened session. No new handoff row appears.

## 2. A second endpoint session (2b)

**Root cause.** `findEndpoint` skips `superseded` rows. When the only contribution to
an endpoint is superseded there is no row left to name the session.

## 3. The document clash (2c)

**Root cause.** The copy's path is built from the target session and the source upload,
and `app_session_uploads.storage_path` is unique. Carrying the same upload again
overwrites the stored object, fails on the insert, and then deletes the object — the
one the first copy's row still points at. The endpoint loses a file it already had.

## 4. One failure strands the rest (3)

**Root cause.** The delivery loop returns on the first error, before `recordOnSource`
and before the caller sees which sessions to start. A retry skips the delivered
targets and returns none of them, so they are never started. An error from
`recordOnSource` or from settling a waiting step loses them the same way.

## 5. Stale starting inputs

**Root cause.** An endpoint's `trigger_payload` is written once, from the contribution
that started it. Slot fields follow a redone contribution; `trigger_input` sources do
not, so a template bound to one shows the approver the value they sent back.
