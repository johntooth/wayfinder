import "dotenv/config";
import { DEFAULT_TELEMETRY_SHUTDOWN_MS, SingleOrgResolver, SystemClock, shutdownWithin, startTelemetry } from "@wayfinder/adapters";
import { buildApp } from "./app";
import { serverEnv } from "~api/lib/env";
import { getContainer } from "~api/lib/container";
import { emitSetupLink } from "~api/lib/setup-link";
import { installFatalErrorHandlers } from "~api/lib/fatal-error-handlers";
import { closeServerWithin } from "~api/lib/close-server";
import { startWorkers, stopWorkers } from "./workers";

const env = serverEnv();

// Configured from the standard OTEL_* environment; does nothing unless an OTLP
// endpoint (or OTEL_TRACES_EXPORTER=console) is set.
const telemetry = startTelemetry({ serviceName: "wayfinder-api", instrumentExpress: true, traceIncomingHttp: true });

const container = getContainer();

if (env.NODE_ENV === "production") {
  installFatalErrorHandlers({ process, errorLogger: container.services.errorLogger });
}

// Single-org mode: no org registry is configured, so every host is the one org
// served from DATABASE_URL, exactly as before the split (ADR-080).
const app = buildApp(container, {
  orgResolver: new SingleOrgResolver({ orgId: "default", slug: "default", status: "active" }),
  clock: new SystemClock(),
});

const server = app.listen(env.API_PORT, () => {
  // eslint-disable-next-line no-console
  console.log(`[api] listening on http://localhost:${env.API_PORT}`);
});

// First-run setup link (ADR-041 §5), emitted at startup so it appears under every
// launch method. It goes through a container-free module: the quick-start link is
// visible before the startup log scrolls past.
emitSetupLink().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  // eslint-disable-next-line no-console
  console.warn(`Wayfinder first-run setup link was not emitted: ${message}`);
});

startWorkers(container, env);

const shutdown = (signal: string) => {
  // eslint-disable-next-line no-console
  console.log(`[api] received ${signal}, shutting down`);
  stopWorkers(container);
  // Spans are batched, so flush them before exiting or the last few seconds are lost.
  void closeServerWithin(server).then(async () => {
    if (telemetry) await shutdownWithin(telemetry, DEFAULT_TELEMETRY_SHUTDOWN_MS);
    process.exit(0);
  });
};

process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));
