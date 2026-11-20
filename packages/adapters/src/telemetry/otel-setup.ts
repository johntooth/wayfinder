import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-http";
import { ExpressInstrumentation } from "@opentelemetry/instrumentation-express";
import { HttpInstrumentation } from "@opentelemetry/instrumentation-http";
import { PgInstrumentation } from "@opentelemetry/instrumentation-pg";
import { NodeSDK } from "@opentelemetry/sdk-node";
import { BatchSpanProcessor, ConsoleSpanExporter, SimpleSpanProcessor, type SpanProcessor } from "@opentelemetry/sdk-trace-node";
import type { Span } from "@opentelemetry/api";
import type { ClientRequest, IncomingMessage } from "node:http";
import { REDACTED, RedactingSpanExporter, originOf, withoutQuery } from "./redacting-span-exporter";

// Redacts at span start as well, so a span never holds the full URL in memory.
// The exporter wrapper is what guarantees it: it also reaches the span names
// and attributes Next.js writes, which this hook never sees.
const FULL_URL_ATTRIBUTES = ["http.url", "url.full"];
const PATH_ATTRIBUTES = ["http.target", "url.path"];

const isIncoming = (request: ClientRequest | IncomingMessage): request is IncomingMessage =>
  typeof (request as ClientRequest).getHeader !== "function";

const redactUrls = (span: Span, request: ClientRequest | IncomingMessage): void => {
  const attributes = (span as unknown as { attributes?: Record<string, unknown> }).attributes ?? {};
  const incoming = isIncoming(request);
  for (const [name, value] of Object.entries(attributes)) {
    if (typeof value !== "string") continue;
    if (name === "url.query") span.setAttribute(name, REDACTED);
    if (FULL_URL_ATTRIBUTES.includes(name)) span.setAttribute(name, incoming ? withoutQuery(value) : originOf(value));
    if (PATH_ATTRIBUTES.includes(name)) span.setAttribute(name, incoming ? withoutQuery(value) : REDACTED);
  }
};

export interface TelemetryOptions {
  // Used only when OTEL_SERVICE_NAME is unset, so one shared .env still gives
  // web and api their own names.
  readonly serviceName: string;
  // The api runs on Express; the web app does not.
  readonly instrumentExpress: boolean;
  // Next.js opens its own SERVER span for each request and reads `traceparent`
  // from it, so web leaves incoming requests to Next and traces outgoing only.
  // Disabled rather than ignored: an ignored request runs with tracing
  // suppressed, which silences Next's spans as well.
  readonly traceIncomingHttp: boolean;
}

// Configured only from the standard OTEL_* environment: OTEL_SERVICE_NAME and
// OTEL_RESOURCE_ATTRIBUTES through NodeSDK's env detector, the collector through
// OTEL_EXPORTER_OTLP_ENDPOINT (and its _HEADERS, _TRACES_ENDPOINT and so on).
// OTEL_TRACES_EXPORTER=console prints spans instead, for a local check.
const printsToConsole = (): boolean => process.env.OTEL_TRACES_EXPORTER === "console";

export const isTelemetryConfigured = (): boolean =>
  printsToConsole() || Boolean(process.env.OTEL_EXPORTER_OTLP_ENDPOINT || process.env.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT);

const spanProcessorFromEnvironment = (): SpanProcessor =>
  printsToConsole()
    ? new SimpleSpanProcessor(new RedactingSpanExporter(new ConsoleSpanExporter()))
    : new BatchSpanProcessor(new RedactingSpanExporter(new OTLPTraceExporter()));

export const applyDefaultServiceName = (serviceName: string, environment: NodeJS.ProcessEnv = process.env): void => {
  if (!environment.OTEL_SERVICE_NAME) environment.OTEL_SERVICE_NAME = serviceName;
};

let started = false;

// Returns whether tracing started; it does nothing when no exporter is configured.
export const startTelemetry = (options: TelemetryOptions): boolean => {
  if (started) return true;
  if (!isTelemetryConfigured()) return false;

  applyDefaultServiceName(options.serviceName);
  const http = new HttpInstrumentation({
    requestHook: redactUrls,
    disableIncomingRequestInstrumentation: !options.traceIncomingHttp,
  });

  new NodeSDK({
    spanProcessors: [spanProcessorFromEnvironment()],
    // Traces only. Left unset, NodeSDK also starts OTLP metric and log exporters
    // from the same environment.
    metricReaders: [],
    logRecordProcessors: [],
    instrumentations: options.instrumentExpress
      ? [http, new ExpressInstrumentation(), new PgInstrumentation()]
      : [http, new PgInstrumentation()],
  }).start();
  started = true;
  return true;
};
