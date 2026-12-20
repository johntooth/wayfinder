import { Readable } from "node:stream";
import type { IncomingHttpHeaders } from "node:http";
import type { Request as ExpressRequest, RequestHandler, Response as ExpressResponse } from "express";

// The route handlers took over from Next.js are written against the web-standard
// `Request` and `Response`. This bridge lets Express serve them unchanged, so the
// move out of apps/web does not rewrite 31 handlers and their tests.
export type RouteContext = { readonly params: Promise<Record<string, string>> };
// Method syntax keeps the context parameter bivariant, so a handler may declare
// the exact params shape its path carries rather than a string record.
export type RouteHandler = {
  bivarianceHack(request: Request, context: RouteContext): Promise<Response> | Response;
}["bivarianceHack"];

export const toWebHeaders = (incoming: IncomingHttpHeaders): Headers => {
  const headers = new Headers();
  for (const [name, value] of Object.entries(incoming)) {
    if (value === undefined) continue;
    headers.set(name, Array.isArray(value) ? value.join(", ") : value);
  }
  return headers;
};

const hasBody = (method: string): boolean => method !== "GET" && method !== "HEAD";

const firstHeader = (request: ExpressRequest, name: string): string | undefined => {
  const value = request.headers[name];
  return Array.isArray(value) ? value[0] : value;
};

// Behind the web proxy, Host is the API's internal address. The web tier forwards
// the browser's host (bound to the signed assertion by the trust gate) and its
// protocol, so a handler that builds an absolute URL from request.url, such as the
// certificate sign-in redirect, points the browser back at the public origin.
const browserFacingOrigin = (request: ExpressRequest): string => {
  const forwardedProtocol = firstHeader(request, "x-wayfinder-proto");
  const protocol = forwardedProtocol === "https" || forwardedProtocol === "http" ? forwardedProtocol : request.protocol;
  const host = firstHeader(request, "x-wayfinder-host") ?? request.headers.host ?? "localhost";
  return `${protocol}://${host}`;
};

const toWebRequest = (request: ExpressRequest, signal: AbortSignal): Request => {
  const url = `${browserFacingOrigin(request)}${request.originalUrl}`;
  return new Request(url, {
    method: request.method,
    headers: toWebHeaders(request.headers),
    signal,
    ...(hasBody(request.method)
      ? { body: Readable.toWeb(request) as ReadableStream<Uint8Array>, duplex: "half" }
      : {}),
  } as RequestInit);
};

const writeResponse = async (response: Response, target: ExpressResponse): Promise<void> => {
  target.status(response.status);
  for (const [name, value] of response.headers) {
    if (name.toLowerCase() !== "set-cookie") target.setHeader(name, value);
  }
  const cookies = response.headers.getSetCookie();
  if (cookies.length > 0) target.setHeader("set-cookie", cookies);

  if (!response.body) {
    target.end();
    return;
  }
  // Written chunk by chunk: SSE chat and the session event stream depend on each
  // chunk leaving as it is produced (ADR-079 §3).
  const reader = response.body.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done || target.destroyed) break;
      if (!target.write(value)) await drainedOrClosed(target);
    }
  } finally {
    // Cancelled rather than released: when the client has gone, this is what tells
    // the handler's stream to stop producing.
    await reader.cancel().catch(() => undefined);
    target.end();
  }
};

// A destroyed response never emits "drain", so waiting on it alone would hold the
// handler's stream for ever after the client goes away.
const drainedOrClosed = (target: ExpressResponse): Promise<void> => {
  if (target.destroyed) return Promise.resolve();
  return new Promise<void>((resolve) => {
    const settle = () => {
      target.off("drain", settle);
      target.off("close", settle);
      resolve();
    };
    target.once("drain", settle);
    target.once("close", settle);
  });
};

export const bridgeRouteHandler =
  (handler: RouteHandler): RequestHandler =>
  async (request, response) => {
    // Aborts when the client goes away, so a handler holding a model call or an
    // event stream can stop. Response close, not request close: a fully read
    // request body also "closes" its request.
    const controller = new AbortController();
    response.on("close", () => {
      if (!response.writableFinished) controller.abort();
    });

    try {
      const webResponse = await handler(toWebRequest(request, controller.signal), {
        params: Promise.resolve({ ...request.params } as Record<string, string>),
      });
      await writeResponse(webResponse, response);
    } catch {
      if (response.headersSent) {
        response.end();
        return;
      }
      response.status(500).json({ error: { code: "INTERNAL_ERROR" } });
    }
  };
