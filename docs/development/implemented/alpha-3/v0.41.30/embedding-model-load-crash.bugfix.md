# Bug fix — a failed embedding model load hangs the chat

- **Severity**: major
- **Base branch**: `release/alpha-3`
- **Version**: 0.41.28 → 0.41.30 (PATCH; 0.41.29 is the A2A agent steps pull request)
- **Source issue**: none

## Symptom

With the default `local` embeddings provider, a chat message that searches
documents never gets a reply when the model's weights cannot be downloaded. Two
unhandled rejections are raised each time.

## Root cause (verified against `@huggingface/transformers` 4.2.0)

Two defects in the library, both on the path that fetches the ONNX weights:

1. `getModelDataFiles` wraps each external-data download in
   `new Promise(async (resolve, reject) => …)`. A rejection inside the async
   executor escapes as an unhandled rejection, and the promise never settles, so
   `pipeline()` hangs forever.
2. `getSession` starts the main weights download, then awaits the external data
   before awaiting it. When the main download fails in that gap, nothing is
   listening, so it is a second unhandled rejection.

`LocalEmbeddingsAdapter` wraps the call in `try/catch`, but neither rejection
passes through the promise it awaits. The handler in
`apps/web/src/instrumentation.ts` logs them, and the turn waits on a promise that
never settles.

Version 4.3.2 fixes the first defect and not the second, so an upgrade alone
still raises an unhandled rejection.

## Reproduction

1. Empty model cache, `config.json` reachable, `onnx/*` downloads failing. This
   is what blocking only the weights' download host looks like. With
   `huggingface.co` blocked outright, `config.json` fails first and the load
   rejects cleanly.
2. Call `pipeline("feature-extraction", "onnx-community/all-MiniLM-L6-v2-ONNX")`.
3. Two unhandled rejections are raised and the call is still pending after 20 s.

## Fix plan

1. Patch both defects with a pnpm patch, so every failure reaches the caller.
2. Bound the model load in `LocalEmbeddingsAdapter`: 10 s for searches, 60 s for
   indexing. The load carries on after a timeout, so a slow first download still
   ends in a usable model.
3. When retrieval fails, chat answers without excerpts, logs the failure to the
   admin Errors page, and saves a notice in the transcript.

## Implementation summary

| Change | Where | Guarded by |
|---|---|---|
| Both library defects corrected, so every failed download reaches the caller | `patches/@huggingface__transformers@4.2.0.patch`, copied into the image by `Dockerfile` | `transformers-model-load.test.ts` runs the real library with the weights unreachable, cut off and refused |
| Model load bounded: 10 s for searches, 60 s for indexing. A load that outlives the limit continues, and a failed one is retried on the next call | `local-embeddings-adapter.ts`, `embeddings-adapter.ts` | `local-embeddings-adapter.test.ts`, `embeddings-adapter.test.ts` |
| A failed document search is logged to the admin Errors page, and a notice follows the reply | `document-search-notice.ts`, used by the chat turn and the step opener | `document-search-notice.test.ts`, `execute-turn.test.ts`, `turn-helpers.test.ts` |

The notice is saved after the reply. The page counts stored rows to decide which
streamed messages it already shows (`streaming-tail.ts`), so a row saved ahead of
the reply would hide the reply while it streams.

**E2E**: none. The behaviour is outside the six groups in the e2e test policy.

### Dropping the patch

The patch is tied to 4.2.0, so a version bump needs it redone or removed. 4.3.2
fixes the external-data promise but still leaves the main weights promise
unhandled. Remove the patch once `transformers-model-load.test.ts` passes
without it.

### Known limitations

- An upload that misses the 60 s limit is stored but not searchable until it is
  re-indexed, as with any other indexing failure.
- If only the tokenizer check fails during a load, the library does not
  request the tokenizer again until the web process restarts, so embeddings are expected
  to keep returning an error until then. Chat still answers.
