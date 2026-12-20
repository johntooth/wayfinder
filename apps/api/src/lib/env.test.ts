import { describe, it, expect, beforeEach, vi } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const REQUIRED = {
  DATABASE_URL: "postgresql://postgres:postgres@localhost:5433/wayfinder",
  BETTER_AUTH_SECRET: "b".repeat(32),
  SETTINGS_ENCRYPTION_KEY: "0".repeat(64),
  WORKLOAD_ASSERTION_SECRET: "w".repeat(32),
};

// Every key the schema knows about, so a leftover value from the real process
// environment cannot mask a failure (or cause one).
const MANAGED_KEYS = [
  ...Object.keys(REQUIRED),
  "ADMIN_SEED_EMAIL",
  "SETUP_TOKEN",
  "BETTER_AUTH_URL",
  "LANGFUSE_HOST",
  "LANGFUSE_PUBLIC_KEY",
  "LANGFUSE_SECRET_KEY",
  "SMTP_TRANSPORT_MODE",
  "SMTP_PORT",
  "MINIO_REGION",
  "MINIO_PATH_STYLE",
  "N8N_WEBHOOK_SECRET",
  "PKI_TRUSTED_PROXY_IPS",
  "WORKLOAD_ASSERTION_SECRET_PREVIOUS",
  "SCHEDULER_ENABLED",
  "RETENTION_ENABLED",
  "EXTRACTION_WORKER_ENABLED",
  "MCP_CALL_WORKER_ENABLED",
  "OTEL_EXPORTER_OTLP_ENDPOINT",
];

// serverEnv() memoises, so each case needs a fresh module instance.
const loadServerEnv = async () => {
  vi.resetModules();
  const { serverEnv } = await import("./env");
  return serverEnv();
};

const setEnv = (values: Record<string, string | undefined>): void => {
  for (const key of MANAGED_KEYS) delete process.env[key];
  for (const [key, value] of Object.entries(values)) {
    if (value !== undefined) process.env[key] = value;
  }
};

describe("serverEnv", () => {
  beforeEach(() => {
    setEnv(REQUIRED);
  });

  it("parses the required fields and applies defaults", async () => {
    const env = await loadServerEnv();
    expect(env.DATABASE_URL).toBe(REQUIRED.DATABASE_URL);
    expect(env.BETTER_AUTH_URL).toBe("http://localhost:3000");
    expect(env.ADMIN_SEED_EMAIL).toBeUndefined();
  });

  // `set -a; source .env` exports a blank line (ADMIN_SEED_EMAIL=) as an empty
  // string, and Zod counts "" as a provided value that fails .email(). Every
  // optional-but-blank var in .env.example went through this path.
  it("treats a blank optional value as unset rather than an invalid one", async () => {
    setEnv({
      ...REQUIRED,
      ADMIN_SEED_EMAIL: "",
      SETUP_TOKEN: "",
      LANGFUSE_HOST: "",
      SMTP_TRANSPORT_MODE: "",
      SMTP_PORT: "",
      N8N_WEBHOOK_SECRET: "",
      PKI_TRUSTED_PROXY_IPS: "",
    });
    const env = await loadServerEnv();
    expect(env.ADMIN_SEED_EMAIL).toBeUndefined();
    expect(env.SETUP_TOKEN).toBeUndefined();
    expect(env.LANGFUSE_HOST).toBeUndefined();
    expect(env.SMTP_TRANSPORT_MODE).toBeUndefined();
    expect(env.SMTP_PORT).toBeUndefined();
  });

  it("keeps the boolean and string defaults a blank value used to produce", async () => {
    setEnv({ ...REQUIRED, MINIO_REGION: "", MINIO_PATH_STYLE: "" });
    const env = await loadServerEnv();
    expect(env.MINIO_REGION).toBe("");
    expect(env.MINIO_PATH_STYLE).toBe(true);
  });

  it("still rejects a non-empty value that is genuinely invalid", async () => {
    setEnv({ ...REQUIRED, ADMIN_SEED_EMAIL: "not-an-email" });
    await expect(loadServerEnv()).rejects.toThrow(/ADMIN_SEED_EMAIL|Invalid email/);
  });

  it("requires the workload assertion secret", async () => {
    setEnv({ ...REQUIRED, WORKLOAD_ASSERTION_SECRET: undefined });
    await expect(loadServerEnv()).rejects.toThrow(/WORKLOAD_ASSERTION_SECRET/);
  });

  it("rejects a workload assertion secret too short to resist guessing", async () => {
    setEnv({ ...REQUIRED, WORKLOAD_ASSERTION_SECRET: "short" });
    await expect(loadServerEnv()).rejects.toThrow(/WORKLOAD_ASSERTION_SECRET/);
  });

  it("accepts a previous workload assertion secret for rotation", async () => {
    setEnv({ ...REQUIRED, WORKLOAD_ASSERTION_SECRET_PREVIOUS: "p".repeat(32) });
    const env = await loadServerEnv();
    expect(env.WORKLOAD_ASSERTION_SECRET_PREVIOUS).toBe("p".repeat(32));
  });

  it("runs the scheduler and the job workers by default, but not retention", async () => {
    const env = await loadServerEnv();
    expect(env.SCHEDULER_ENABLED).toBe(true);
    expect(env.EXTRACTION_WORKER_ENABLED).toBe(true);
    expect(env.MCP_CALL_WORKER_ENABLED).toBe(true);
    expect(env.RETENTION_ENABLED).toBe(false);
    expect(env.API_PORT).toBe(3001);
  });

  it("turns a worker off only on an explicit false", async () => {
    setEnv({ ...REQUIRED, SCHEDULER_ENABLED: "false", EXTRACTION_WORKER_ENABLED: "false" });
    const env = await loadServerEnv();
    expect(env.SCHEDULER_ENABLED).toBe(false);
    expect(env.EXTRACTION_WORKER_ENABLED).toBe(false);
  });

  // Tracing reads the standard OTEL_* variables itself (startTelemetry), so the
  // schema neither parses nor rejects them.
  it("leaves the OTEL_* variables to the OpenTelemetry SDK", async () => {
    setEnv({ ...REQUIRED, OTEL_EXPORTER_OTLP_ENDPOINT: "not-a-url" });
    const env = (await loadServerEnv()) as Record<string, unknown>;
    expect(env.OTEL_EXPORTER_OTLP_ENDPOINT).toBeUndefined();
  });

  // The documented quick start is `cp .env.example .env` (restart.sh does it for
  // you) followed by `source .env`. That must produce a bootable app.
  it("accepts .env.example exactly as restart.sh exports it", async () => {
    const examplePath = fileURLToPath(new URL("../../../../.env.example", import.meta.url));
    const shellExported: Record<string, string> = {};
    for (const line of readFileSync(examplePath, "utf8").split("\n")) {
      const assignment = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim());
      const [, name, value] = assignment ?? [];
      if (name === undefined || value === undefined) continue;
      shellExported[name] = value;
    }
    setEnv({ ...shellExported, ...REQUIRED });
    await expect(loadServerEnv()).resolves.toBeDefined();
  });
});
