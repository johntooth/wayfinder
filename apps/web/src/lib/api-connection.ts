export interface ApiConnection {
  // Where the API is reached from this process, not from the browser: the browser
  // only ever talks to this app's own origin (ADR-079 §3).
  readonly origin: string;
  readonly secret: string;
}

// All the web tier knows about the backend: where it is and the one secret it
// signs workload assertions with (ADR-081 §3). No database, storage, AI or auth
// secret is read here, and a test keeps it that way.
export const readApiConnection = (): ApiConnection => {
  const secret = process.env.WORKLOAD_ASSERTION_SECRET;
  if (!secret) {
    throw new Error("WORKLOAD_ASSERTION_SECRET is not set, so requests to the API cannot be signed.");
  }
  const origin = (process.env.API_INTERNAL_URL ?? "http://localhost:3001").replace(/\/+$/, "");
  return { origin, secret };
};
