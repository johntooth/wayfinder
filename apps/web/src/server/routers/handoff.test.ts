import { describe, expect, it, vi } from "vitest";
import type { PermissionKey } from "@wayfinder/domain";
import type { Container } from "@/lib/container";
import { createCallerFactory, router, type TrpcContext } from "../trpc";
import { handoffRouter } from "./handoff";

const createCaller = createCallerFactory(router({ handoff: handoffRouter }));

const SOURCE = "11111111-1111-4111-8111-111111111111";
const TARGET = "33333333-3333-4333-8333-333333333333";
const HIDDEN = "44444444-4444-4444-8444-444444444444";
const OWNER = "22222222-2222-4222-8222-222222222222";

const flowRow = (id: string, name: string, accepts: string[] = []) => ({
  id,
  name,
  ownerUserId: OWNER,
  status: "published",
  flowType: "guided",
  visibility: { kind: "global" },
  permissions: [],
  acceptsHandoffsFrom: accepts,
  triggerInputs: [],
});

const makeContainer = () => {
  const setHandoffAcceptance = { execute: vi.fn(async () => ({ data: { acceptsHandoffsFrom: [SOURCE] } })) };
  const flows = [flowRow(SOURCE, "Triage"), flowRow(TARGET, "Executive sign-off", [SOURCE])];
  const container = {
    services: { errorLogger: { log: async () => undefined } },
    repos: {
      flows: { findById: async (id: string) => ({ data: flows.find((flow) => flow.id === id) ?? null }) },
      flowVersions: {
        latestPublished: async (flowId: string) => ({
          data:
            flowId === TARGET
              ? { snapshot: { flow: { triggerInputs: [{ key: "amount", label: "Amount", type: "number", required: true }] } } }
              : null,
        }),
      },
      users: { findByIds: async () => ({ data: [] }) },
    },
    useCases: {
      getFlowCanvas: {
        execute: async () => ({ data: { flow: { id: SOURCE, ownerUserId: OWNER, permissions: [] } } }),
      },
      listFlows: { execute: async () => ({ data: flows }) },
      resolveGroupAuthorization: { execute: async () => ({ data: { memberships: [] } }) },
      setHandoffAcceptance,
    },
  } as unknown as Container;
  return { container, setHandoffAcceptance };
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

    expect(targets).toEqual([{ id: TARGET, name: "Executive sign-off", acceptsThisFlow: true }]);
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
});
