import { context, propagation } from "@opentelemetry/api";

// Node's fetch is undici, which the HTTP instrumentation does not see, so the
// trace context is injected here. Without a started SDK the propagator is a
// no-op and nothing is added.
export const traceContextFetch = (url: string | URL, init?: RequestInit): Promise<Response> => {
  const headers = new Headers(init?.headers);
  propagation.inject(context.active(), headers, { set: (carrier, key, value) => carrier.set(key, value) });
  return fetch(url, { ...init, headers });
};
