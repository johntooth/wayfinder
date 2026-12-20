// Response streaming for the API function. `@codegenie/serverless-express`
// buffers the whole response, which cannot carry a chat turn or the session
// event stream. So the Express app listens on a loopback port inside the
// execution environment, and each Function URL event is replayed against it with
// `fetch`. Its body is piped into the Lambda response stream chunk by chunk:
// the same shape the Lambda Web Adapter uses, without the extra layer.

import { Readable, type Writable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream as NodeReadableStream } from "node:stream/web";
import type { APIGatewayProxyEventV2 } from "aws-lambda";

export interface UpstreamRequest {
  readonly url: string;
  readonly init: RequestInit;
}

// The shape `awslambda.HttpResponseStream.from` takes as its prelude.
export interface ResponseMetadata {
  readonly statusCode: number;
  readonly headers: Record<string, string>;
  readonly cookies: string[];
}

export interface StreamingHandlerOptions {
  // Resolves once the loopback server is listening; started once per execution
  // environment and reused by every warm invocation.
  readonly origin: () => Promise<string>;
  readonly fetchUpstream?: (url: string, init: RequestInit) => Promise<Response>;
  readonly openResponseStream: (responseStream: Writable, metadata: ResponseMetadata) => Writable;
}

// The loopback request sets these for itself; copying the Function URL's values
// would name the wrong host or a length the decoded body may not have. The web
// tier forwards the browser's host as x-wayfinder-host, which is what the API reads.
const REQUEST_HEADERS_NOT_FORWARDED = new Set(["host", "content-length", "connection", "transfer-encoding"]);

// The loopback connection's own framing, which the Function URL replaces with its
// own; Set-Cookie travels in the prelude's `cookies` instead.
const RESPONSE_HEADERS_NOT_FORWARDED = new Set(["connection", "keep-alive", "transfer-encoding", "set-cookie"]);

const hasBody = (method: string): boolean => method !== "GET" && method !== "HEAD";

export const toUpstreamRequest = (event: APIGatewayProxyEventV2, origin: string): UpstreamRequest => {
  const method = event.requestContext.http.method;
  const headers = new Headers();
  for (const [name, value] of Object.entries(event.headers)) {
    if (value === undefined || REQUEST_HEADERS_NOT_FORWARDED.has(name.toLowerCase())) continue;
    headers.set(name, value);
  }
  // A Function URL moves the Cookie header into `event.cookies`; the session and
  // impersonation cookies have to reach the API's trust gate (ADR-081).
  if (event.cookies && event.cookies.length > 0) headers.set("cookie", event.cookies.join("; "));

  const query = event.rawQueryString ? `?${event.rawQueryString}` : "";
  const body =
    hasBody(method) && event.body !== undefined
      ? new Uint8Array(Buffer.from(event.body, event.isBase64Encoded ? "base64" : "utf8"))
      : undefined;

  return {
    url: `${origin}${event.rawPath}${query}`,
    // A redirect is the browser's to follow, not this bridge's.
    init: { method, headers, body, redirect: "manual" },
  };
};

const responseMetadata = (response: Response): ResponseMetadata => {
  const headers: Record<string, string> = {};
  for (const [name, value] of response.headers) {
    if (!RESPONSE_HEADERS_NOT_FORWARDED.has(name)) headers[name] = value;
  }
  return { statusCode: response.status, headers, cookies: response.headers.getSetCookie() };
};

const UNAVAILABLE: ResponseMetadata = {
  statusCode: 502,
  headers: { "content-type": "application/json" },
  cookies: [],
};

export const createStreamingHandler = ({
  origin,
  fetchUpstream = fetch,
  openResponseStream,
}: StreamingHandlerOptions) =>
  async (event: APIGatewayProxyEventV2, responseStream: Writable): Promise<void> => {
    const { url, init } = toUpstreamRequest(event, await origin());

    let upstream: Response;
    try {
      upstream = await fetchUpstream(url, init);
    } catch {
      const output = openResponseStream(responseStream, UNAVAILABLE);
      output.end(JSON.stringify({ error: { code: "UPSTREAM_UNAVAILABLE" } }));
      return;
    }

    const output = openResponseStream(responseStream, responseMetadata(upstream));
    if (!upstream.body) {
      output.end();
      return;
    }
    // A client that goes away errors the response stream; pipeline then cancels
    // the upstream body, which closes the loopback response and aborts the route
    // handler (fetch-bridge.ts). Nothing is left to report to that client.
    await pipeline(Readable.fromWeb(upstream.body as NodeReadableStream), output).catch(() => undefined);
  };
