import { describe, expect, it, vi } from "vitest";
import type { PermissionKey } from "@wayfinder/domain";
import type { Container } from "~api/lib/container";
import { createCallerFactory, router, type TrpcContext } from "../trpc";
import { caseRouter } from "./case";
import { handoffRouter } from "./handoff";

const createCaller = createCallerFactory(router({ case: caseRouter, handoff: handoffRouter }));

const VIEWER = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const OTHER = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const STRANGER = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const CASE = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const TRIAGE = "11111111-1111-4111-8111-111111111111";
const SIGN_OFF = "22222222-2222-4222-8222-222222222222";
const APPROVAL = "33333333-3333-4333-8333-333333333333";
const HANDOFF = "44444444-4444-4444-8444-444444444444";
const MANUAL = "55555555-5555-4555-8555-555555555555";

const lineage = {
  decidingSessionId: SIGN_OFF,
  decidedAt: "2026-12-17T01:00:00.000Z",
  sessions: [
    { id: SIGN_OFF, flowId: "f2", flowName: "Sign off", flowVersionId: "v2", assigneeUserId: VIEWER, outcome: "complete" },
    { id: TRIAGE, flowId: "f1", flowName: "Triage", flowVersionId: "v1", assigneeUserId: OTHER, outcome: "complete" },
  ],
  approvals: [],
  handoffs: [{ id: HANDOFF, fromSessionId: TRIAGE, fromNodeId: "n", toSessionId: SIGN_OFF, inputsSha256: "in", resultSha256: null, carriedDocuments: [] }],
  documents: [{ sessionId: TRIAGE, stepNodeId: "s", kind: "upload", filename: "claim.pdf", sha256: "claim-hash" }],
  analyseRuns: [],
  knowledge: { documents: [], chunks: [], injected: [] },
};

const handoffRow = {
  id: HANDOFF,
  caseId: CASE,
  fromSessionId: TRIAGE,
  fromNodeId: "n",
  toSessionId: SIGN_OFF,
  toFlowId: "f2",
  status: "completed",
  inputs: { amount: 10 },
  result: null,
};

// The viewer owns the sign-off session; the triage session belongs to someone else.
const LEGAL_SLOT = {
  key: "legal",
  label: "Legal review",
  sourceFlowIds: [],
  fields: [{ key: "clause", label: "Clause" }],
  required: true,
};

const legalContribution = {
  ...handoffRow,
  slot: "legal",
  createdAt: new Date("2026-12-17T01:00:00.000Z"),
  inputs: { clause: "4.2", other: "dropped" },
  result: { status: "approved", decidedByUserId: OTHER, decidedAt: "2026-12-17T01:00:00.000Z" },
};

const makeContainer = (options: { lineage?: unknown; case?: unknown[]; schedules?: unknown[]; upstreamOrganisation?: string } = {}) => {
  const sessions: Record<string, Record<string, unknown>> = {
    [SIGN_OFF]: {
      id: SIGN_OFF,
      flowId: "f2",
      userId: VIEWER,
      status: "active",
      origin: "handoff",
      caseId: CASE,
      flowVersionId: "v2",
    },
    [MANUAL]: { id: MANUAL, flowId: "f2", userId: VIEWER, status: "active", origin: "manual", caseId: null },
    [TRIAGE]: { id: TRIAGE, flowId: "f1", userId: OTHER, status: "complete" },
  };
  const resolveSessionAccess = {
    execute: vi.fn(async ({ session, userId }: { session: { userId: string }; userId: string; allowAutoEnrol: boolean }) =>
      session.userId === userId
        ? { data: { role: "owner", canSend: true, readOnly: false } }
        : { error: { code: "FORBIDDEN", message: "no" } },
    ),
  };
  const container = {
    services: { errorLogger: { log: async () => undefined } },
    repos: {
      sessions: { findById: async (id: string) => ({ data: sessions[id] ?? null }) },
      flows: { findById: async (id: string) => ({ data: { id, ownerUserId: OTHER } }) },
      approvals: {
        findById: async () => ({
          data: { id: APPROVAL, sessionId: SIGN_OFF, recordSnapshot: options.lineage === undefined ? { lineage } : options.lineage },
        }),
        listBySession: async () => ({ data: [] }),
      },
      users: {
        findById: async () => ({ data: { email: "viewer@corp.test" } }),
        findByIds: async (ids: string[]) => ({
          data: ids.map((id) => ({ id, organisationId: id === OTHER ? (options.upstreamOrganisation ?? "org-1") : "org-1" })),
        }),
      },
      schedules: { listForSession: async () => ({ data: options.schedules ?? [] }) },
      flowVersions: { getById: async () => ({ data: { snapshot: { flow: { contributionSlots: [LEGAL_SLOT] } } } }) },
      cases: { findById: async () => ({ data: { id: CASE, rootSessionId: TRIAGE, title: "Claim" } }) },
      sessionHandoffs: {
        findById: async () => ({ data: handoffRow }),
        listByCase: async () => ({ data: options.case ?? [handoffRow] }),
        listForSession: async () => ({ data: [handoffRow] }),
      },
    },
    useCases: { resolveSessionAccess },
  } as unknown as Container;
  return { container, resolveSessionAccess };
};

const caller = (container: Container, permissions: PermissionKey[] = [], isAdmin = false) =>
  createCaller({
    container,
    userId: VIEWER,
    authSessionId: null,
    impersonatorId: null,
    impersonationCookie: null,
    isAdmin,
    permissions: new Set(permissions),
    headers: new Headers(),
  } satisfies TrpcContext);

describe("case.lineage", () => {
  it("shows the deciding session in full and an upstream session as outcome and hashes", async () => {
    const { container } = makeContainer();

    const view = await caller(container).case.lineage({ approvalId: APPROVAL });

    expect(view.sessions.map((entry) => [entry.session.id, entry.access])).toEqual([
      [SIGN_OFF, "full"],
      [TRIAGE, "summary"],
    ]);
    expect(view.sessions[1]!.documents[0]).toMatchObject({ filename: null, sha256: "claim-hash" });
    expect(view.handoffs[0]).toMatchObject({ inputs: { amount: 10 } });
  });

  it("marks an upstream session whose assignee is in another organisation, and still shows it as a summary", async () => {
    const { container } = makeContainer({ upstreamOrganisation: "org-2" });

    const view = await caller(container).case.lineage({ approvalId: APPROVAL });

    expect(view.sessions.map((entry) => [entry.session.id, entry.otherOrganisation, entry.access])).toEqual([
      [SIGN_OFF, false, "full"],
      [TRIAGE, true, "summary"],
    ]);
  });

  it("marks nothing when everyone is in one organisation", async () => {
    const { container } = makeContainer();

    const view = await caller(container).case.lineage({ approvalId: APPROVAL });

    expect(view.sessions.every((entry) => !entry.otherOrganisation)).toBe(true);
  });

  it("never enrols the viewer into a session it checks", async () => {
    const { container, resolveSessionAccess } = makeContainer();

    await caller(container).case.lineage({ approvalId: APPROVAL });

    expect(resolveSessionAccess.execute.mock.calls.every(([call]) => call.allowAutoEnrol === false)).toBe(true);
  });

  it("shows everything to someone with oversight", async () => {
    const { container } = makeContainer();

    const view = await caller(container, ["admin:oversight"]).case.lineage({ approvalId: APPROVAL });

    expect(view.sessions.every((entry) => entry.access === "full")).toBe(true);
  });

  it("refuses a viewer who cannot open the deciding session", async () => {
    const { container } = makeContainer();
    const stranger = createCaller({
      container,
      userId: STRANGER,
      authSessionId: null,
      impersonatorId: null,
      impersonationCookie: null,
      isAdmin: false,
      permissions: new Set<PermissionKey>(),
      headers: new Headers(),
    } satisfies TrpcContext);

    await expect(stranger.case.lineage({ approvalId: APPROVAL })).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("reports a decision that followed no handoff as having no lineage", async () => {
    const { container } = makeContainer({ lineage: { other: true } });

    await expect(caller(container).case.lineage({ approvalId: APPROVAL })).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});

describe("case.get", () => {
  it("lists a case's sessions and handoffs, marking which sessions the viewer can open", async () => {
    const { container } = makeContainer();

    const result = await caller(container).case.get({ caseId: CASE });

    expect(result.case.id).toBe(CASE);
    expect(result.sessions.map((entry) => [entry.id, entry.openable])).toEqual([
      [TRIAGE, false],
      [SIGN_OFF, true],
    ]);
    expect(result.handoffs[0]).not.toHaveProperty("inputs");
  });

  it("refuses a viewer who can open none of the case's sessions", async () => {
    const { container } = makeContainer();
    const stranger = createCaller({
      container,
      userId: STRANGER,
      authSessionId: null,
      impersonatorId: null,
      impersonationCookie: null,
      isAdmin: false,
      permissions: new Set<PermissionKey>(),
      headers: new Headers(),
    } satisfies TrpcContext);

    await expect(stranger.case.get({ caseId: CASE })).rejects.toMatchObject({ code: "FORBIDDEN" });
  });
});

describe("handoff.listForSession", () => {
  it("lists what a session sent and received, with payloads, to someone who can open it", async () => {
    const { container } = makeContainer();

    const result = await caller(container).handoff.listForSession({ sessionId: SIGN_OFF });

    expect(result).toEqual([expect.objectContaining({ id: HANDOFF, inputs: { amount: 10 } })]);
  });

  it("refuses someone who cannot open the session", async () => {
    const { container } = makeContainer();

    await expect(caller(container).handoff.listForSession({ sessionId: TRIAGE })).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
  });
});

describe("handoff.joinStatus", () => {
  it("shows the slots a held session is still waiting on", async () => {
    const { container } = makeContainer();

    const status = await caller(container).handoff.joinStatus({ sessionId: SIGN_OFF });

    expect(status).toMatchObject({
      released: false,
      slots: [{ key: "legal", label: "Legal review", required: true, state: "waiting" }],
    });
  });

  it("shows a reported slot with only the fields it declares", async () => {
    const { container } = makeContainer({ case: [legalContribution] });

    const status = await caller(container).handoff.joinStatus({ sessionId: SIGN_OFF });

    expect(status).toMatchObject({
      released: true,
      slots: [{ key: "legal", state: "approved", decidedByUserId: OTHER, fields: { clause: "4.2" } }],
    });
  });

  it("reads a slot whose time has run out as missing and the join as released", async () => {
    const { container } = makeContainer({
      schedules: [
        { id: "s1", status: "completed", payload: { joinDeadlineSlot: "legal" }, nextFireAt: new Date("2020-01-01T00:00:00.000Z") },
      ],
    });

    const status = await caller(container).handoff.joinStatus({ sessionId: SIGN_OFF });

    expect(status).toMatchObject({ released: true, slots: [{ key: "legal", state: "missing" }] });
  });

  it("is empty for a session no handoff started", async () => {
    const { container } = makeContainer();

    expect(await caller(container).handoff.joinStatus({ sessionId: MANUAL })).toBeNull();
  });

  it("refuses someone who cannot open the session", async () => {
    const { container } = makeContainer();

    await expect(caller(container).handoff.joinStatus({ sessionId: TRIAGE })).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
  });
});
