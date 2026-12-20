// One container per execution environment, reused across warm invocations
// (ADR-056 §5). The api container memoises itself, so this only re-exports it:
// every handler goes through here, and a cold start pays for the wiring once.

export { getContainer } from "../../../apps/api/src/lib/container.js";
