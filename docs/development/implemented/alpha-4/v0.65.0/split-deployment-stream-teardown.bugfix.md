# Bug fix — stream teardown in the split API (0.65.0)

Second QA round on the split-deployment change (PR #42) before it merges. No
version bump: 0.65.0 is unreleased and these land on the same change.

## Approved change summary

Since the split, every chat turn and session event stream passes through the
API's fetch bridge. When the browser goes away, the bridge stops writing but
never cancels the handler's response stream or settles its write loop, so each
disconnect leaves a pending promise, a locked stream and its buffered chunk in
the API process. Shutdown also waits on those open streams for ever. The bridge
now cancels the handler's stream the moment the client goes away, and shutdown
closes open connections after a short grace period.

- **Client disconnect mid-stream.** Meant to: cancel the handler's stream and
  release the response. Was: the write loop waited for a `drain` that never
  comes. Now: a write waits for `drain` or `close`, whichever comes first, and a
  closed response cancels the stream.
- **SIGTERM with a stream open.** Meant to: finish, flushing telemetry. Was:
  `server.close()` waited for every connection, so an open event stream held the
  process until SIGKILL. Now: idle connections close at once and the rest after
  a 5 s grace period.

## Root cause diagnosis (verified)

| # | Symptom | Root cause |
|---|---|---|
| 1 | A disconnected stream is never cancelled; its write loop never settles | `writeResponse` (`apps/api/src/http/fetch-bridge.ts`) awaits only `drain` after a `false` write. A destroyed response returns `false` and never emits `drain`; the reader is never cancelled. Reproduced with a scripted client: after the abort, `cancel()` was never called and the loop stopped mid-wait |
| 2 | `SIGTERM` does not finish while a session event stream is open | `apps/api/src/index.ts` calls `server.close(callback)`, which waits for every open connection. An SSE response never ends by itself. Under Next.js, Next owned shutdown |

## Reproduction

1. Serve a bridged handler that returns an endless stream; read one chunk, then
   abort the client. The stream's `cancel()` is never called.
2. Hold `/api/sessions/:id/events` open and send `SIGTERM` to the API: the
   process does not exit until killed.

## Fix plan

1. In `writeResponse`, race `drain` against `close`, stop on a closed response,
   and cancel the reader rather than only releasing its lock.
2. Extract `closeServerWithin(server, graceMs)`: stop accepting, close idle
   connections, then force-close the rest after the grace period. `index.ts`
   awaits it before flushing telemetry.

## Implementation summary

| # | Fix applied | Regression test |
|---|---|---|
| 1 | `writeResponse` waits for `drain` or `close`, stops on a destroyed response and cancels the reader in `finally` (`apps/api/src/http/fetch-bridge.ts`) | `fetch-bridge.test.ts`: "cancels the handler's stream when the client disconnects mid-stream" |
| 2 | `closeServerWithin` (`apps/api/src/lib/close-server.ts`): `server.close`, idle connections closed at once, the rest after 5 s; `index.ts` awaits it before the telemetry flush | `apps/api/src/lib/close-server.test.ts` |

Both tests failed before the fix and pass after it.

### E2E

None added. Neither fix falls in the six groups of `e2e-test-policy.md`: the
browser has already gone in case 1, and case 2 is process shutdown. The unit
tests above are the guard.

### Known limitations

- Shutdown force-closes a stream still open after 5 s. The browser's
  `EventSource` reconnects on its own, to the replacement process.
- The Lambda stream bridge was not changed: it uses `pipeline`, which already
  cancels the upstream body when the response stream errors.
