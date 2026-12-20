import type { NextFunction, Request, RequestHandler, Response } from "express";
import { verifyHmacSignature } from "@wayfinder/adapters";
import {
  decideTrust,
  type AssertionEvidence,
  type IAuditLogger,
  type IClock,
  type ILogger,
  type IOrgResolver,
  type IWorkloadAssertionVerifier,
  type OrgBinding,
  type OrgEvidence,
  type RouteTrustKind,
  type TrustDecision,
  type TrustDenialReason,
  type WebhookSignatureEvidence,
} from "@wayfinder/domain";
import { getImpersonationCookieFromRequest, getSessionTokenFromRequest } from "~api/lib/session-token";
import { toWebHeaders } from "~api/http/fetch-bridge";
import { classifyRoute } from "./route-policy";

export const WORKLOAD_ASSERTION_HEADER = "x-workload-assertion";
export const REQUESTED_HOST_HEADER = "x-wayfinder-host";
const WEBHOOK_SIGNATURE_HEADER = "x-n8n-signature";

export interface TrustGateDependencies {
  readonly verifier: IWorkloadAssertionVerifier;
  readonly orgResolver: IOrgResolver;
  readonly clock: IClock;
  // Resolves a session token inside the resolved org's own database. Null when it
  // does not validate there.
  readonly resolveSession: (sessionToken: string, impersonationCookie: string | null) => Promise<unknown>;
  // The inbound webhook secret of the given org, or undefined when it has none.
  readonly webhookSecretFor: (org: OrgBinding) => string | undefined;
  // The resolved org's own audit log (ADR-081 §4).
  readonly auditLogger: IAuditLogger;
  readonly logger: ILogger;
}

const DENIAL_STATUS: Record<TrustDenialReason, number> = {
  ASSERTION_MISSING: 401,
  ASSERTION_INVALID: 401,
  ASSERTION_EXPIRED: 401,
  ASSERTION_NOT_YET_VALID: 401,
  ASSERTION_LIFETIME_EXCESSIVE: 401,
  ASSERTION_AUDIENCE_MISMATCH: 401,
  ASSERTION_HOST_MISMATCH: 401,
  SESSION_REQUIRED: 401,
  WEBHOOK_SIGNATURE_INVALID: 401,
  ORG_UNKNOWN: 403,
  ORG_SUSPENDED: 403,
};

const headerValue = (request: Request, name: string): string | undefined => {
  const value = request.headers[name];
  return Array.isArray(value) ? value[0] : value;
};

const assertionEvidence = async (
  request: Request,
  verifier: IWorkloadAssertionVerifier,
): Promise<AssertionEvidence> => {
  const header = headerValue(request, WORKLOAD_ASSERTION_HEADER);
  if (!header) return { kind: "absent" };
  const result = await verifier.verify(header);
  if (result.error) return { kind: "rejected" };
  return { kind: "verified", assertion: result.data };
};

const webhookSignatureEvidence = (request: Request, secret: string | undefined): WebhookSignatureEvidence => {
  const signature = headerValue(request, WEBHOOK_SIGNATURE_HEADER);
  if (!signature) return "absent";
  if (!secret) return "invalid";
  const rawBody = (request as Request & { rawBody?: Buffer }).rawBody ?? Buffer.from(JSON.stringify(request.body ?? {}));
  return verifyHmacSignature(secret, rawBody, signature) ? "valid" : "invalid";
};

// The host the org is resolved from. For an asserted request it is the assertion's
// signed claim; `Host` and `X-Forwarded-Host` are never consulted for it, because
// behind the web proxy they are internal values a client could influence. A
// request with no usable assertion is denied whatever org it resolves to, so the
// transport `Host` is used only to decide whose audit log records the denial.
const hostToResolve = (kind: RouteTrustKind, assertion: AssertionEvidence, request: Request): string => {
  if (assertion.kind === "verified") return assertion.assertion.host;
  if (kind === "webhook") return request.headers.host ?? "";
  return headerValue(request, REQUESTED_HOST_HEADER) ?? request.headers.host ?? "";
};

const recordDenial = async (
  dependencies: TrustGateDependencies,
  request: Request,
  host: string,
  decision: Extract<TrustDecision, { allowed: false }>,
): Promise<void> => {
  const metadata = {
    reason: decision.reason,
    host,
    workload: decision.workload ?? null,
    orgId: decision.org?.orgId ?? null,
    method: request.method,
    path: request.originalUrl.split("?")[0],
  };
  // An unresolved org has no audit log of its own; the platform log arrives with
  // the org registry. Until then the denial is still recorded, in the process log.
  if (!decision.org) {
    dependencies.logger.warn("Gate denied a request for an unknown org", metadata);
    return;
  }
  try {
    const result = await dependencies.auditLogger.log({
      actorId: null,
      action: "gate.denied",
      resourceType: "request",
      resourceId: null,
      metadata,
    });
    if (result.error) dependencies.logger.error("Gate denial could not be audited", metadata);
  } catch {
    dependencies.logger.error("Gate denial could not be audited", metadata);
  }
};

// ADR-081 §1: the one gate every API route sits behind. It gathers the evidence
// (assertion, org, session or webhook signature) and hands it to `decideTrust`,
// which owns every allow/deny rule. A denial is audited and never silently dropped;
// if the audit write itself fails the request is still denied.
export const requestTrustGate = (dependencies: TrustGateDependencies): RequestHandler => {
  const evaluate = async (request: Request, response: Response, next: NextFunction): Promise<void> => {
    const routeKind = classifyRoute(request.method, request.originalUrl);
    const assertion =
      routeKind === "webhook" ? ({ kind: "absent" } as const) : await assertionEvidence(request, dependencies.verifier);

    const host = hostToResolve(routeKind, assertion, request);
    const resolved = await dependencies.orgResolver.resolve(host);
    const org: OrgEvidence = resolved.error ? { kind: "unresolved" } : { kind: "resolved", binding: resolved.data };

    const webhookSignature: WebhookSignatureEvidence =
      routeKind === "webhook" && org.kind === "resolved"
        ? webhookSignatureEvidence(request, dependencies.webhookSecretFor(org.binding))
        : "absent";

    const baseInput = {
      routeKind,
      nowSeconds: Math.floor(dependencies.clock.now().getTime() / 1000),
      requestedHost: headerValue(request, REQUESTED_HOST_HEADER),
      assertion,
      org,
      webhookSignature,
    };

    // The session is looked up only once the cheaper checks have passed, so an
    // unauthenticated caller cannot make the API query a database.
    let decision = decideTrust({ ...baseInput, hasSession: true });
    if (decision.allowed && routeKind === "session") {
      const webRequest = { headers: toWebHeaders(request.headers) };
      const token = getSessionTokenFromRequest(webRequest);
      const session = token
        ? await dependencies.resolveSession(token, getImpersonationCookieFromRequest(webRequest))
        : null;
      if (!session) decision = decideTrust({ ...baseInput, hasSession: false });
    }

    if (decision.allowed) {
      next();
      return;
    }

    await recordDenial(dependencies, request, host, decision);
    response.status(DENIAL_STATUS[decision.reason]).json({ error: { code: "DENIED" } });
  };
  // Named, so the mounting test can find the gate in the router's stack. A
  // dependency that throws fails closed: the error handler answers 500 and the
  // route is never reached.
  const requestTrustGateHandler: RequestHandler = (request, response, next) => {
    evaluate(request, response, next).catch(next);
  };
  return requestTrustGateHandler;
};
