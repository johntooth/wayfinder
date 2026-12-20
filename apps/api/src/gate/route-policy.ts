import type { RouteTrustKind } from "@wayfinder/domain";

interface RouteRule {
  readonly methods: readonly string[] | "any";
  readonly pattern: RegExp;
}

// Routes that skip the user check only. They still need a workload assertion and
// a resolved org (ADR-081 §2.3). Every entry has a reason; anything not listed is
// a session route, so a new route is gated by default.
const PUBLIC_ROUTES: readonly RouteRule[] = [
  // tRPC decides per procedure: the login, setup and registration pages call
  // public procedures before anyone has a session, while every other procedure is
  // built on authenticatedProcedure and refuses a missing session itself
  // (server/trpc.ts). The workload and org checks still apply to all of it.
  { methods: "any", pattern: /^\/api\/trpc(?:\/.*)?$/ },
  // Sign-in, sign-out and the provider callbacks: a person has no session yet.
  { methods: "any", pattern: /^\/api\/auth\/[^/]+(?:\/.*)?$/ },
  // The login page shows the brand before anyone has signed in. Only reading it
  // is public; replacing or removing it is not.
  { methods: ["GET"], pattern: /^\/api\/branding\/logo$/ },
  // A flow's inbound trigger carries its own bearer token (ADR-064 §3).
  { methods: ["POST"], pattern: /^\/api\/triggers\/[^/]+$/ },
  // Development and end-to-end seams. Each answers 404 outside its own mode, so
  // listing them here widens nothing in production.
  { methods: ["POST"], pattern: /^\/api\/dev-login$/ },
  { methods: "any", pattern: /^\/api\/test\/[^/]+$/ },
];

// The signed inbound webhooks a third party calls directly (ADR-081 §2.4). A fixed
// list: adding one is a deliberate edit to this file and its test.
const WEBHOOK_ROUTES: readonly RouteRule[] = [
  { methods: ["POST"], pattern: /^\/v1\/webhooks\/n8n\/[^/]+$/ },
];

const matches = (rules: readonly RouteRule[], method: string, path: string): boolean =>
  rules.some(
    (rule) => (rule.methods === "any" || rule.methods.includes(method)) && rule.pattern.test(path),
  );

export const classifyRoute = (method: string, requestUrl: string): RouteTrustKind => {
  const path = requestUrl.split("?")[0] ?? "";
  const verb = method.toUpperCase();
  if (matches(WEBHOOK_ROUTES, verb, path)) return "webhook";
  if (matches(PUBLIC_ROUTES, verb, path)) return "public";
  return "session";
};
