import { beforeAll, describe, expect, it } from "vitest";
import { PassThrough, type Writable } from "node:stream";
import type { APIGatewayProxyEventV2 } from "aws-lambda";
import postgres from "postgres";

// These tests run the handlers against a real Postgres. That is the point: the
// unit tests fake the container, and what actually breaks a Lambda deployment is
// the container failing to build, connect, or write — none of which a fake sees.
//
// Environment must be set before anything imports the api container, because
// `loadEnv()` reads it at construction and `getContainer()` memoises the result.
const databaseUrl =
  process.env.DATABASE_URL ??
  "postgresql://postgres:postgres@localhost:5432/wayfinder_lambda_test";

process.env.DATABASE_URL = databaseUrl;
process.env.SETTINGS_ENCRYPTION_KEY ??= "0".repeat(64);
// The api container now owns auth and the trust gate (ADR-079, ADR-081), so its
// env requires both; on a deployed function they come from the app secret and
// the shared function environment.
process.env.BETTER_AUTH_SECRET ??= "integration-test-auth-secret-32-chars";
process.env.WORKLOAD_ASSERTION_SECRET ??= "integration-test-workload-assertion";
// Retention is opt-in; the tick handler has nothing to drive without it.
process.env.RETENTION_ENABLED = "true";
process.env.EXTRACTION_WORKER_ENABLED = "true";
// The scheduler is driven by its own EventBridge-invoked function, not by an
// in-process interval.
process.env.SCHEDULER_ENABLED = "false";

const sql = postgres(databaseUrl, { max: 2 });

const jobRow = async (name: string) =>
  sql`SELECT name, last_run_at FROM job_registry WHERE name = ${name}`;

beforeAll(async () => {
  // The migrate handler is the schema setup. Running it here rather than
  // shelling out to drizzle-kit means the deployment's own migration path is
  // what prepares the database — the same ordering a real deploy uses.
  const { handler } = await import("./migrate.js");
  await expect(handler()).resolves.toEqual({ migrated: true });
});

describe("migrate handler", () => {
  it("creates the schema, including the pgvector-backed chunk table", async () => {
    const tables = await sql<{ table_name: string }[]>`
      SELECT table_name FROM information_schema.tables WHERE table_schema = 'public'
    `;
    const names = tables.map((row) => row.table_name);

    expect(names).toContain("job_registry");
    expect(names).toContain("kb_document_chunks");
  });

  it("is idempotent, so a redeploy that re-invokes it is safe", async () => {
    const { handler } = await import("./migrate.js");

    await expect(handler()).resolves.toEqual({ migrated: true });
  });

  it("refuses to run without a database rather than failing obscurely later", async () => {
    const saved = process.env.DATABASE_URL;
    delete process.env.DATABASE_URL;
    const { handler } = await import("./migrate.js");

    await expect(handler()).rejects.toThrow(/DATABASE_URL is not set/);

    process.env.DATABASE_URL = saved;
  });
});

describe("tick handlers", () => {
  it("registers the extraction job, which only start() did before", async () => {
    const { handler } = await import("./tick-extraction.js");

    const outcome = await handler();

    expect(outcome).toEqual({ job: "extraction_worker", ticked: true });
    // The gap this closes: a tick-only handler used to ping a row that was
    // never created, leaving the admin job-health page empty (phase §3.1).
    expect(await jobRow("extraction_worker")).toHaveLength(1);
  });

  it("registers the retention job and records the sweep", async () => {
    const { handler } = await import("./tick-retention.js");

    const outcome = await handler();

    expect(outcome).toEqual({ job: "retention_worker", ticked: true });
    expect(await jobRow("retention_worker")).toHaveLength(1);
  });

  it("registers the MCP call job and drains an empty queue", async () => {
    const { handler } = await import("./tick-mcp-calls.js");

    const outcome = await handler();

    expect(outcome).toEqual({ job: "mcp_call_worker", ticked: true });
    expect(await jobRow("mcp_call_worker")).toHaveLength(1);
  });

  it("records a run time, so job health reflects a tick that actually happened", async () => {
    const { handler } = await import("./tick-extraction.js");
    await handler();

    const [row] = await jobRow("extraction_worker");

    expect(row?.last_run_at).toBeInstanceOf(Date);
  });
});

describe("api handler", () => {
  // `awslambda` exists only inside the Lambda runtime. The stand-in records the
  // response prelude and passes the stream through, which is all the runtime's
  // own `HttpResponseStream.from` does before it frames the bytes.
  const installLambdaStreamingRuntime = () => {
    const prelude: { metadata?: Record<string, unknown> } = {};
    (globalThis as { awslambda?: unknown }).awslambda = {
      streamifyResponse: (handler: unknown) => handler,
      HttpResponseStream: {
        from: (stream: Writable, metadata: Record<string, unknown>) => {
          prelude.metadata = metadata;
          return stream;
        },
      },
    };
    return prelude;
  };

  it("serves a Function URL request through the Express app on its loopback port", async () => {
    const prelude = installLambdaStreamingRuntime();
    const { handler } = await import("./api.js");
    const responseStream = new PassThrough();
    const chunks: Buffer[] = [];
    responseStream.on("data", (chunk: Buffer) => chunks.push(chunk));

    await handler(
      {
        version: "2.0",
        routeKey: "$default",
        rawPath: "/health",
        rawQueryString: "",
        headers: { host: "wayfinder.example.com" },
        requestContext: { http: { method: "GET" } },
        isBase64Encoded: false,
      } as unknown as APIGatewayProxyEventV2,
      responseStream as never,
      {} as never,
    );

    // The one route outside the trust gate answers without a database read, so
    // this proves the container built, the app is listening and the bytes came
    // back through the stream bridge.
    expect(prelude.metadata?.statusCode).toBe(200);
    expect(JSON.parse(Buffer.concat(chunks).toString("utf8"))).toEqual({ ok: true });
  });
});
