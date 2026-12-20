import { describe, expect, it, vi } from "vitest";
import type { PermissionKey } from "@wayfinder/domain";
import type { Container } from "~api/lib/container";
import { createCallerFactory, router, type TrpcContext } from "../trpc";
import { handoffRouter } from "./handoff";

const createCaller = createCallerFactory(router({ handoff: handoffRouter }));

const SOURCE = "11111111-1111-4111-8111-111111111111";
const TARGET = "33333333-3333-4333-8333-333333333333";
const HIDDEN = "44444444-4444-4444-8444-444444444444";
const OWNER = "22222222-2222-4222-8222-222222222222";
const ABROAD = "55555555-5555-4555-8555-555555555555";
const ABROAD_OWNER = "66666666-6666-4666-8666-666666666666";

const flowRow = (id: string, name: string, accepts: unknown[] = [], ownerUserId = OWNER) => ({
  id,
  name,
  ownerUserId,
  status: "published",
  flowType: "guided",
  visibility: { kind: "global" },
  permissions: [],
  acceptsHandoffsFrom: accepts,
  triggerInputs: [],
  contributionSlots: [] as unknown[],
});

const REVIEW_SLOT = {
  key: "legal",
  label: "Legal review",
  sourceFlowIds: [SOURCE],
  fields: [{ key: "clause", label: "Clause" }],
  required: true,
};

const makeContainer = () => {
  const setHandoffAcceptance = { execute: vi.fn(async () => ({ data: { acceptsHandoffsFrom: [SOURCE] } })) };
  const setContributionSlots = { execute: vi.fn(async () => ({ data: { contributionSlots: [REVIEW_SLOT] } })) };
  const flows = [
    flowRow(SOURCE, "Triage"),
    flowRow(TARGET, "Executive sign-off", [SOURCE]),
    flowRow(ABROAD, "Partner review", [{ flowId: SOURCE, allowCaseAnalysis: true }], ABROAD_OWNER),
  ];
  const container = {
    services: { errorLogger: { log: async () => undefined } },
    repos: {
      flows: { findById: async (id: string) => ({ data: flows.find((flow) => flow.id === id) ?? null }) },
      flowVersions: {
        latestPublished: async (flowId: string) => ({
          data:
            flowId === TARGET
              ? {
                  snapshot: {
                    flow: {
                      triggerInputs: [{ key: "amount", label: "Amount", type: "number", required: true }],
                      contributionSlots: [REVIEW_SLOT],
                    },
                  },
                }
              : null,
        }),
      },
      users: {
        findByIds: async (ids: string[]) => ({
          data: ids.map((id) => ({ id, organisationId: id === ABROAD_OWNER ? "org-2" : "org-1" })),
        }),
      },
    },
    useCases: {
      getFlowCanvas: {
        execute: async () => ({ data: { flow: { id: SOURCE, ownerUserId: OWNER, permissions: [] } } }),
      },
      listFlows: { execute: async () => ({ data: flows }) },
      resolveGroupAuthorization: { execute: async () => ({ data: { memberships: [] } }) },
      setHandoffAcceptance,
      setContributionSlots,
    },
  } as unknown as Container;
  return { container, setHandoffAcceptance, setContributionSlots };
};

const ownerWith = (container: Container, permissions: PermissionKey[], isAdmin = false) =>
  createCaller({
    container,
    userId: OWNER,
    authSessionId: null,
    impersonatorId: null,
    impersonationCookie: null,
    isAdmin,
    permissions: new Set(permissions),
    headers: new Headers(),
  } satisfies TrpcContext);

describe("handoff router — Hand off between flows", () => {
  it("refuses a flow owner without the permission", async () => {
    const { container, setHandoffAcceptance } = makeContainer();
    const caller = ownerWith(container, []);

    await expect(caller.handoff.candidateTargets({ flowId: SOURCE })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(caller.handoff.acceptance({ flowId: SOURCE })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(caller.handoff.setAcceptance({ flowId: SOURCE, sourceFlowIds: [] })).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    expect(setHandoffAcceptance.execute).not.toHaveBeenCalled();
  });

  it("lists the flows the caller can see, marking those that accept this flow", async () => {
    const { container } = makeContainer();
    const caller = ownerWith(container, ["flow:handoff"]);

    const targets = await caller.handoff.candidateTargets({ flowId: SOURCE });

    expect(targets).toEqual([{ id: TARGET, name: "Executive sign-off", acceptsThisFlow: true, otherOrganisation: false }]);
  });

  it("returns a visible target's declared inputs from its published version", async () => {
    const { container } = makeContainer();
    const caller = ownerWith(container, ["flow:handoff"]);

    const inputs = await caller.handoff.targetInputs({ flowId: TARGET });

    expect(inputs).toEqual([{ key: "amount", label: "Amount", type: "number", required: true }]);
  });

  it("refuses the inputs of a flow with no published version", async () => {
    const { container } = makeContainer();
    const caller = ownerWith(container, ["flow:handoff"]);

    await expect(caller.handoff.targetInputs({ flowId: HIDDEN })).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("saves the acceptance for a flow the caller edits", async () => {
    const { container, setHandoffAcceptance } = makeContainer();
    const caller = ownerWith(container, ["flow:handoff"]);

    await caller.handoff.setAcceptance({ flowId: SOURCE, sourceFlowIds: [TARGET] });

    expect(setHandoffAcceptance.execute).toHaveBeenCalledWith({ flowId: SOURCE, sourceFlowIds: [TARGET] });
  });

  it("returns the slots a visible target's published version declares", async () => {
    const { container } = makeContainer();
    const caller = ownerWith(container, ["flow:handoff"]);

    expect(await caller.handoff.targetSlots({ flowId: TARGET })).toEqual([REVIEW_SLOT]);
  });

  it("refuses the slots of a flow with no published version", async () => {
    const { container } = makeContainer();
    const caller = ownerWith(container, ["flow:handoff"]);

    await expect(caller.handoff.targetSlots({ flowId: HIDDEN })).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("reads and saves the slots of a flow the caller edits", async () => {
    const { container, setContributionSlots } = makeContainer();
    const caller = ownerWith(container, ["flow:handoff"]);

    const saved = await caller.handoff.setContributionSlots({ flowId: SOURCE, slots: [REVIEW_SLOT] });

    expect(setContributionSlots.execute).toHaveBeenCalledWith({ flowId: SOURCE, slots: [REVIEW_SLOT] });
    expect(saved).toEqual({ slots: [REVIEW_SLOT] });
    expect((await caller.handoff.contributionSlots({ flowId: SOURCE })).candidates).toEqual([
      { id: TARGET, name: "Executive sign-off" },
      { id: ABROAD, name: "Partner review" },
    ]);
  });

  it("refuses slot changes from a flow owner without the permission", async () => {
    const { container, setContributionSlots } = makeContainer();
    const caller = ownerWith(container, []);

    await expect(caller.handoff.contributionSlots({ flowId: SOURCE })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(caller.handoff.setContributionSlots({ flowId: SOURCE, slots: [] })).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    expect(setContributionSlots.execute).not.toHaveBeenCalled();
  });

  describe("across organisations", () => {
    it("hides another organisation's flows from the target picker without flow:handoff_cross_org", async () => {
      const { container } = makeContainer();
      const caller = ownerWith(container, ["flow:handoff"]);

      const targets = await caller.handoff.candidateTargets({ flowId: SOURCE });

      expect(targets.map((target) => target.id)).toEqual([TARGET]);
    });

    it("shows them, marked, to a caller who holds it", async () => {
      const { container } = makeContainer();
      const caller = ownerWith(container, ["flow:handoff", "flow:handoff_cross_org"]);

      const targets = await caller.handoff.candidateTargets({ flowId: SOURCE });

      expect(targets.map((target) => [target.id, target.otherOrganisation])).toEqual([
        [TARGET, false],
        [ABROAD, true],
      ]);
    });

    it("lists only same-organisation sources to accept without the permission", async () => {
      const { container } = makeContainer();
      const caller = ownerWith(container, ["flow:handoff"]);

      const acceptance = await caller.handoff.acceptance({ flowId: SOURCE });

      expect(acceptance.candidates.map((candidate) => candidate.id)).toEqual([TARGET]);
    });

    it("reads which accepted sources allow case analysis", async () => {
      const { container } = makeContainer();
      const caller = ownerWith(container, ["flow:handoff", "flow:handoff_cross_org"]);

      const acceptance = await caller.handoff.acceptance({ flowId: ABROAD });

      expect(acceptance).toMatchObject({ sourceFlowIds: [SOURCE], caseAnalysisFlowIds: [SOURCE] });
      expect(acceptance.candidates.map((candidate) => [candidate.id, candidate.otherOrganisation])).toEqual([
        [SOURCE, true],
        [TARGET, true],
      ]);
    });

    it("refuses to accept a flow in another organisation without the permission, and saves nothing", async () => {
      const { container, setHandoffAcceptance } = makeContainer();
      const caller = ownerWith(container, ["flow:handoff"]);

      await expect(caller.handoff.setAcceptance({ flowId: SOURCE, sourceFlowIds: [ABROAD] })).rejects.toMatchObject({
        code: "FORBIDDEN",
      });
      expect(setHandoffAcceptance.execute).not.toHaveBeenCalled();
    });

    it("saves an acceptance that names another organisation's flow, with the analysis choice, for a holder", async () => {
      const { container, setHandoffAcceptance } = makeContainer();
      const caller = ownerWith(container, ["flow:handoff", "flow:handoff_cross_org"]);

      await caller.handoff.setAcceptance({ flowId: SOURCE, sourceFlowIds: [ABROAD], caseAnalysisFlowIds: [ABROAD] });

      expect(setHandoffAcceptance.execute).toHaveBeenCalledWith({
        flowId: SOURCE,
        sourceFlowIds: [ABROAD],
        caseAnalysisFlowIds: [ABROAD],
      });
    });
  });
});
