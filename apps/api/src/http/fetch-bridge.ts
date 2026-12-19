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

const toWebRequest = (request: ExpressRequest, signal: AbortSignal): Request => {
  const url = `${request.protocol}://${request.headers.host ?? "localhost"}${request.originalUrl}`;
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
      if (done) break;
      if (!target.write(value)) await new Promise<void>((resolve) => target.once("drain", resolve));
    }
  } finally {
    reader.releaseLock();
    target.end();
  }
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
