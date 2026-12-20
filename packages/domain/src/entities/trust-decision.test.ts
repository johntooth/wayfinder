import { describe, expect, it } from "vitest";
import type { OrgBinding } from "./org-binding";
import { decideTrust, type TrustInput } from "./trust-decision";
import type { WorkloadAssertion } from "./workload-assertion";

const now = 1_000_000;
const host = "acme.example.com";

const activeOrg: OrgBinding = { orgId: "org-1", slug: "acme", status: "active" };

const freshAssertion: WorkloadAssertion = {
  workload: "web",
  audience: "api",
  host,
  issuedAt: now - 5,
  expiresAt: now + 55,
};

const allowedRequest: TrustInput = {
  routeKind: "session",
  nowSeconds: now,
  requestedHost: host,
  assertion: { kind: "verified", assertion: freshAssertion },
  org: { kind: "resolved", binding: activeOrg },
  hasSession: true,
  webhookSignature: "absent",
};

describe("decideTrust on a session route", () => {
  it("allows a fresh assertion, a resolved org and a session", () => {
    expect(decideTrust(allowedRequest)).toEqual({
      allowed: true,
      org: activeOrg,
      workload: "web",
    });
  });

  it("denies a request with no assertion, and still names the org for the audit log", () => {
    const decision = decideTrust({ ...allowedRequest, assertion: { kind: "absent" } });

    expect(decision).toEqual({
      allowed: false,
      reason: "ASSERTION_MISSING",
      org: activeOrg,
      workload: undefined,
    });
  });

  it("denies an assertion whose signature did not verify", () => {
    const decision = decideTrust({ ...allowedRequest, assertion: { kind: "rejected" } });

    expect(decision).toMatchObject({ allowed: false, reason: "ASSERTION_INVALID" });
  });

  it("denies an assertion that has expired", () => {
    const decision = decideTrust({
      ...allowedRequest,
      assertion: { kind: "verified", assertion: { ...freshAssertion, expiresAt: now } },
    });

    expect(decision).toMatchObject({ allowed: false, reason: "ASSERTION_EXPIRED", workload: "web" });
  });

  it("denies an assertion valid for longer than 60 seconds", () => {
    const decision = decideTrust({
      ...allowedRequest,
      assertion: {
        kind: "verified",
        assertion: { ...freshAssertion, issuedAt: now - 5, expiresAt: now + 56 },
      },
    });

    expect(decision).toMatchObject({ allowed: false, reason: "ASSERTION_LIFETIME_EXCESSIVE" });
  });

  // Lifetime alone does not bound a token whose issue time lies ahead: one dated
  // an hour out would stay valid for that hour.
  it("denies an assertion issued further ahead than the allowed clock skew", () => {
    const decision = decideTrust({
      ...allowedRequest,
      assertion: {
        kind: "verified",
        assertion: { ...freshAssertion, issuedAt: now + 3_600, expiresAt: now + 3_660 },
      },
    });

    expect(decision).toMatchObject({ allowed: false, reason: "ASSERTION_NOT_YET_VALID" });
  });

  it("allows an assertion issued slightly ahead, within the allowed clock skew", () => {
    const decision = decideTrust({
      ...allowedRequest,
      assertion: {
        kind: "verified",
        assertion: { ...freshAssertion, issuedAt: now + 60, expiresAt: now + 120 },
      },
    });

    expect(decision).toMatchObject({ allowed: true });
  });

  it("denies an assertion minted for another audience", () => {
    const decision = decideTrust({
      ...allowedRequest,
      assertion: { kind: "verified", assertion: { ...freshAssertion, audience: "worker" } },
    });

    expect(decision).toMatchObject({ allowed: false, reason: "ASSERTION_AUDIENCE_MISMATCH" });
  });

  it("denies an assertion bound to another host than the one requested", () => {
    const decision = decideTrust({ ...allowedRequest, requestedHost: "other.example.com" });

    expect(decision).toMatchObject({ allowed: false, reason: "ASSERTION_HOST_MISMATCH" });
  });

  it("denies when the org host is unknown", () => {
    const decision = decideTrust({ ...allowedRequest, org: { kind: "unresolved" } });

    expect(decision).toEqual({
      allowed: false,
      reason: "ORG_UNKNOWN",
      org: undefined,
      workload: "web",
    });
  });

  it("denies when the org is suspended", () => {
    const suspended: OrgBinding = { ...activeOrg, status: "suspended" };

    const decision = decideTrust({ ...allowedRequest, org: { kind: "resolved", binding: suspended } });

    expect(decision).toMatchObject({ allowed: false, reason: "ORG_SUSPENDED", org: suspended });
  });

  it("denies a request with a valid assertion but no session", () => {
    const decision = decideTrust({ ...allowedRequest, hasSession: false });

    expect(decision).toMatchObject({ allowed: false, reason: "SESSION_REQUIRED" });
  });

  it("checks the assertion before the org, so an unauthenticated probe learns nothing about hosts", () => {
    const decision = decideTrust({
      ...allowedRequest,
      assertion: { kind: "absent" },
      org: { kind: "unresolved" },
    });

    expect(decision).toMatchObject({ allowed: false, reason: "ASSERTION_MISSING" });
  });
});

describe("decideTrust on a public route", () => {
  it("allows a request with an assertion and an org but no session", () => {
    const decision = decideTrust({ ...allowedRequest, routeKind: "public", hasSession: false });

    expect(decision).toMatchObject({ allowed: true, org: activeOrg });
  });

  it("still denies a request with no assertion", () => {
    const decision = decideTrust({
      ...allowedRequest,
      routeKind: "public",
      assertion: { kind: "absent" },
    });

    expect(decision).toMatchObject({ allowed: false, reason: "ASSERTION_MISSING" });
  });
});

describe("decideTrust on a signed webhook route", () => {
  const webhookRequest: TrustInput = {
    ...allowedRequest,
    routeKind: "webhook",
    assertion: { kind: "absent" },
    requestedHost: undefined,
    hasSession: false,
    webhookSignature: "valid",
  };

  it("allows a valid signature with no assertion and no session", () => {
    expect(decideTrust(webhookRequest)).toEqual({
      allowed: true,
      org: activeOrg,
      workload: undefined,
    });
  });

  it("denies a bad signature", () => {
    const decision = decideTrust({ ...webhookRequest, webhookSignature: "invalid" });

    expect(decision).toMatchObject({
      allowed: false,
      reason: "WEBHOOK_SIGNATURE_INVALID",
      org: activeOrg,
    });
  });

  it("denies a missing signature", () => {
    const decision = decideTrust({ ...webhookRequest, webhookSignature: "absent" });

    expect(decision).toMatchObject({ allowed: false, reason: "WEBHOOK_SIGNATURE_INVALID" });
  });

  it("denies an unknown org host", () => {
    const decision = decideTrust({ ...webhookRequest, org: { kind: "unresolved" } });

    expect(decision).toMatchObject({ allowed: false, reason: "ORG_UNKNOWN" });
  });

  it("denies a suspended org even with a valid signature", () => {
    const suspended: OrgBinding = { ...activeOrg, status: "suspended" };

    const decision = decideTrust({ ...webhookRequest, org: { kind: "resolved", binding: suspended } });

    expect(decision).toMatchObject({ allowed: false, reason: "ORG_SUSPENDED" });
  });
});
