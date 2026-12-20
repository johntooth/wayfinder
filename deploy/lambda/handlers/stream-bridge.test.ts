import { PassThrough, type Writable } from "node:stream";
import type { APIGatewayProxyEventV2 } from "aws-lambda";
import { describe, expect, it, vi } from "vitest";
import { createStreamingHandler, toUpstreamRequest, type ResponseMetadata } from "./stream-bridge";

const ORIGIN = "http://127.0.0.1:4555";

const functionUrlEvent = (overrides: Partial<APIGatewayProxyEventV2> = {}): APIGatewayProxyEventV2 =>
  ({
    version: "2.0",
    routeKey: "$default",
    rawPath: "/api/chat/s-1/stream",
    rawQueryString: "resume=1",
    headers: {
      host: "abc.lambda-url.eu-west-2.on.aws",
      "content-type": "application/json",
      "content-length": "17",
      "x-workload-assertion": "claims.signature",
    },
    cookies: ["better-auth.session_token=t1", "wf_impersonation=i1"],
    requestContext: { http: { method: "POST" } },
    body: JSON.stringify({ text: "hello" }),
    isBase64Encoded: false,
    ...overrides,
  }) as APIGatewayProxyEventV2;

// What awslambda.HttpResponseStream.from does in the runtime: record the
// metadata and hand back a stream the body is written to.
const capturingResponseStream = () => {
  const output = new PassThrough();
  const chunks: string[] = [];
  output.on("data", (chunk: Buffer) => chunks.push(chunk.toString("utf8")));
  let metadata: ResponseMetadata | undefined;
  const openResponseStream = (stream: Writable, given: ResponseMetadata): Writable => {
    metadata = given;
    return stream;
  };
  return { output, chunks, openResponseStream, metadata: () => metadata };
};

describe("toUpstreamRequest", () => {
  it("rebuilds the path, query, method and body against the loopback origin", async () => {
    const { url, init } = toUpstreamRequest(functionUrlEvent(), ORIGIN);

    expect(url).toBe(`${ORIGIN}/api/chat/s-1/stream?resume=1`);
    expect(init.method).toBe("POST");
    expect(Buffer.from(init.body as Uint8Array).toString("utf8")).toBe('{"text":"hello"}');
    expect(init.redirect).toBe("manual");
  });

  it("restores the cookie header the Function URL split into an array", () => {
    const { init } = toUpstreamRequest(functionUrlEvent(), ORIGIN);
    const headers = new Headers(init.headers);

    expect(headers.get("cookie")).toBe("better-auth.session_token=t1; wf_impersonation=i1");
    expect(headers.get("x-workload-assertion")).toBe("claims.signature");
  });

  it("drops the hop-by-hop headers the loopback request sets for itself", () => {
    const headers = new Headers(toUpstreamRequest(functionUrlEvent(), ORIGIN).init.headers);

    expect(headers.has("host")).toBe(false);
    expect(headers.has("content-length")).toBe(false);
  });

  it("decodes a base64 body byte for byte", () => {
    const bytes = Buffer.from([0x25, 0x50, 0x44, 0x46, 0x00, 0xff]);
    const { init } = toUpstreamRequest(
      functionUrlEvent({ body: bytes.toString("base64"), isBase64Encoded: true }),
      ORIGIN,
    );

    expect(Buffer.from(init.body as Uint8Array).equals(bytes)).toBe(true);
  });

  it("sends no body on a GET", () => {
    const { init } = toUpstreamRequest(
      functionUrlEvent({ requestContext: { http: { method: "GET" } } } as Partial<APIGatewayProxyEventV2>),
      ORIGIN,
    );

    expect(init.body).toBeUndefined();
  });
});

describe("createStreamingHandler", () => {
  it("writes each upstream chunk as it arrives rather than once the body ends", async () => {
    let pushChunk: (text: string) => void = () => undefined;
    let finish: () => void = () => undefined;
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        pushChunk = (text) => controller.enqueue(new TextEncoder().encode(text));
        finish = () => controller.close();
      },
    });
    const capture = capturingResponseStream();
    const handler = createStreamingHandler({
      origin: async () => ORIGIN,
      fetchUpstream: async () => new Response(body, { headers: { "content-type": "text/event-stream" } }),
      openResponseStream: capture.openResponseStream,
    });

    const done = handler(functionUrlEvent(), capture.output);
    await vi.waitFor(() => expect(capture.metadata()).toBeDefined());
    pushChunk("data: first\n\n");
    await vi.waitFor(() => expect(capture.chunks).toEqual(["data: first\n\n"]));
    pushChunk("data: second\n\n");
    finish();
    await done;

    expect(capture.chunks.join("")).toBe("data: first\n\ndata: second\n\n");
  });

  it("passes the status, headers and every Set-Cookie through as response metadata", async () => {
    const upstreamHeaders = new Headers({ "content-type": "application/json", location: "/login" });
    upstreamHeaders.append("set-cookie", "a=1; Path=/; HttpOnly");
    upstreamHeaders.append("set-cookie", "b=2; Path=/");
    const capture = capturingResponseStream();
    const handler = createStreamingHandler({
      origin: async () => ORIGIN,
      fetchUpstream: async () => new Response(null, { status: 302, headers: upstreamHeaders }),
      openResponseStream: capture.openResponseStream,
    });

    await handler(functionUrlEvent(), capture.output);

    expect(capture.metadata()).toEqual({
      statusCode: 302,
      headers: { "content-type": "application/json", location: "/login" },
      cookies: ["a=1; Path=/; HttpOnly", "b=2; Path=/"],
    });
  });

  // The loopback connection's own framing means nothing to the Function URL client.
  it("leaves the loopback connection's hop-by-hop headers out of the response", async () => {
    const capture = capturingResponseStream();
    const handler = createStreamingHandler({
      origin: async () => ORIGIN,
      fetchUpstream: async () =>
        new Response("{}", {
          headers: { "content-type": "application/json", connection: "keep-alive", "keep-alive": "timeout=5" },
        }),
      openResponseStream: capture.openResponseStream,
    });

    await handler(functionUrlEvent(), capture.output);

    expect(capture.metadata()?.headers).toEqual({ "content-type": "application/json" });
  });

  it("answers 502 when the loopback API cannot be reached", async () => {
    const capture = capturingResponseStream();
    const handler = createStreamingHandler({
      origin: async () => ORIGIN,
      fetchUpstream: async () => {
        throw new TypeError("fetch failed");
      },
      openResponseStream: capture.openResponseStream,
    });

    await handler(functionUrlEvent(), capture.output);

    expect(capture.metadata()?.statusCode).toBe(502);
    expect(JSON.parse(capture.chunks.join(""))).toEqual({ error: { code: "UPSTREAM_UNAVAILABLE" } });
  });
});
