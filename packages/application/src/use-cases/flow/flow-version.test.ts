import { describe, it, expect, beforeEach } from "vitest";
import { buildFlowSnapshot, domainError, err, ok } from "@wayfinder/domain";
import type {
  CreatePublishedVersion,
  Flow,
  FlowEdge,
  FlowNode,
  FlowVersion,
  FlowVersionSummary,
  IAuditLogger,
  IFlowEdgeRepository,
  IFlowNodeRepository,
  IFlowRepository,
  IFlowVersionRepository,
  IMcpServerRepository,
  McpServer,
  NewAuditLog,
  NewFlow,
  NewFlowEdge,
  NewFlowNode,
  RestoreVersion,
  Result,
  UpsertDraftVersion,
} from "@wayfinder/domain";
import { PublishFlowVersion } from "./publish-flow-version";
import { ListFlowVersions } from "./list-flow-versions";
import { GetFlowVersion } from "./get-flow-version";
import { RestoreFlowVersion } from "./restore-flow-version";
import { SyncFlowDraft } from "./sync-flow-draft";

const makeFlow = (overrides: Partial<Flow> = {}): Flow => ({
  id: "flow-1",
  name: "Procurement Intake",
  description: null,
  icon: null,
  expertRole: null,
  ownerUserId: "user-1",
  status: "published",
  visibility: { kind: "private" },
  permissions: [{ userId: "user-1", role: "owner" }],
  contextDocs: [],
  deletedAt: null,
  createdAt: new Date("2026-01-01"),
  updatedAt: new Date("2026-01-01"),
  ...overrides,
});

const makeNode = (overrides: Partial<FlowNode> = {}): FlowNode => ({
  id: "node-1",
  flowId: "flow-1",
  type: "conversational",
  name: "Step 1",
  colour: "#6366f1",
  positionX: 0,
  positionY: 0,
  config: { aiInstruction: "Help", doneWhen: "Done", outputType: "conversation_only" },
  createdAt: new Date("2026-01-01"),
  updatedAt: new Date("2026-01-01"),
  ...overrides,
});

const makeMcpServer = (overrides: Partial<McpServer> = {}): McpServer => ({
  id: "mcp-1",
  label: "Rate table",
  transport: "sse",
  url: "https://mcp.example.com/sse",
  dataClassification: "internal",
  verbatimOnly: false,
  callTimeoutMs: 30_000,
  hasCredential: false,
  customHeaderNames: [],
  oauth: null,
  status: "active",
  createdByUserId: null,
  createdAt: new Date("2026-01-01"),
  updatedAt: new Date("2026-01-01"),
  ...overrides,
});

const makeMcpNode = (responseField: { type: string }): FlowNode =>
  makeNode({
    id: "node-3",
    type: "mcp",
    name: "Look up the rate",
    config: {
      instruction: "Look it up.",
      serverId: "mcp-1",
      toolName: "lookup",
      responseFields: [
        { key: "rate", label: "Rate", type: responseField.type, optional: false, raw: "Rate" },
      ],
    },
  });

const makeEdge = (overrides: Partial<FlowEdge> = {}): FlowEdge => ({
  id: "edge-1",
  flowId: "flow-1",
  fromNodeId: "node-1",
  toNodeId: "node-2",
  createdAt: new Date("2026-01-01"),
  updatedAt: new Date("2026-01-01"),
  ...overrides,
});

// ── Fakes ──────────────────────────────────────────────────────────────────

class FakeFlowRepository implements IFlowRepository {
  flows: Map<string, Flow> = new Map();
  async create(): Promise<Result<Flow>> { return err(domainError("INFRA_FAILURE", "not used")); }
  async findById(id: string): Promise<Result<Flow | null>> { return ok(this.flows.get(id) ?? null); }
  async list(): Promise<Result<Flow[]>> { return ok([...this.flows.values()]); }
  async listForUser(): Promise<Result<Flow[]>> { return ok([]); }
  async update(): Promise<Result<Flow>> { return err(domainError("INFRA_FAILURE", "not used")); }
  async softDelete(): Promise<Result<Flow>> { return err(domainError("INFRA_FAILURE", "not used")); }
  async addContextDoc(): Promise<Result<Flow>> { return err(domainError("INFRA_FAILURE", "not used")); }
  async removeContextDoc(): Promise<Result<Flow>> { return err(domainError("INFRA_FAILURE", "not used")); }
  async setPermission(): Promise<Result<Flow>> { return err(domainError("INFRA_FAILURE", "not used")); }
}

class FakeFlowNodeRepository implements IFlowNodeRepository {
  nodes: Map<string, FlowNode> = new Map();
  async create(input: NewFlowNode): Promise<Result<FlowNode>> {
    const node = { ...makeNode(), ...input, id: `node-${this.nodes.size + 1}` } as FlowNode;
    this.nodes.set(node.id, node);
    return ok(node);
  }
  async findById(id: string): Promise<Result<FlowNode | null>> { return ok(this.nodes.get(id) ?? null); }
  async listByFlow(flowId: string): Promise<Result<FlowNode[]>> {
    return ok([...this.nodes.values()].filter((n) => n.flowId === flowId));
  }
  async update(): Promise<Result<FlowNode>> { return err(domainError("INFRA_FAILURE", "not used")); }
  async updatePosition(): Promise<Result<FlowNode>> { return err(domainError("INFRA_FAILURE", "not used")); }
  async delete(): Promise<Result<true>> { return ok(true as const); }
}

class FakeFlowEdgeRepository implements IFlowEdgeRepository {
  edges: Map<string, FlowEdge> = new Map();
  async create(input: NewFlowEdge): Promise<Result<FlowEdge>> {
    const edge = { ...makeEdge(), ...input, id: `edge-${this.edges.size + 1}` } as FlowEdge;
    this.edges.set(edge.id, edge);
    return ok(edge);
  }
  async listByFlow(flowId: string): Promise<Result<FlowEdge[]>> {
    return ok([...this.edges.values()].filter((e) => e.flowId === flowId));
  }
  async delete(): Promise<Result<true>> { return ok(true as const); }
}

// Models the draft→published lifecycle and monotonic numbering in memory so the
// use-cases are exercised against realistic repository behaviour.
class FakeFlowVersionRepository implements IFlowVersionRepository {
  versions: FlowVersion[] = [];
  private seq = 0;

  private nextNumber(flowId: string): number {
    const published = this.versions.filter((v) => v.flowId === flowId && v.versionNumber !== null);
    return published.reduce((max, v) => Math.max(max, v.versionNumber ?? 0), 0) + 1;
  }

  async createPublished(input: CreatePublishedVersion): Promise<Result<FlowVersion>> {
    const number = this.nextNumber(input.flowId);
    const draft = this.versions.find((v) => v.flowId === input.flowId && v.status === "draft");
    const now = new Date();
    if (draft) {
      draft.status = "published";
      draft.versionNumber = number;
      draft.snapshot = input.snapshot;
      draft.changeSummary = input.changeSummary ?? null;
      draft.publishedByUserId = input.publishedByUserId;
      draft.publishedAt = now;
      return ok(draft);
    }
    const version: FlowVersion = {
      id: `version-${++this.seq}`,
      flowId: input.flowId,
      versionNumber: number,
      status: "published",
      snapshot: input.snapshot,
      changeSummary: input.changeSummary ?? null,
      publishedByUserId: input.publishedByUserId,
      publishedAt: now,
      createdAt: now,
      updatedAt: now,
    };
    this.versions.push(version);
    return ok(version);
  }

  async upsertDraft(input: UpsertDraftVersion): Promise<Result<FlowVersion>> {
    const existing = this.versions.find((v) => v.flowId === input.flowId && v.status === "draft");
    if (existing) {
      existing.snapshot = input.snapshot;
      return ok(existing);
    }
    const version: FlowVersion = {
      id: `version-${++this.seq}`,
      flowId: input.flowId,
      versionNumber: null,
      status: "draft",
      snapshot: input.snapshot,
      changeSummary: input.changeSummary ?? null,
      publishedByUserId: null,
      publishedAt: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    this.versions.push(version);
    return ok(version);
  }

  async restore(input: RestoreVersion): Promise<Result<FlowVersion>> {
    const number = this.nextNumber(input.flowId);
    const now = new Date();
    // A restore realigns the live flow with the chosen version, so any stale
    // open draft is dropped — mirrors the repository transaction.
    this.versions = this.versions.filter(
      (v) => !(v.flowId === input.flowId && v.status === "draft"),
    );
    const version: FlowVersion = {
      id: `version-${++this.seq}`,
      flowId: input.flowId,
      versionNumber: number,
      status: "published",
      snapshot: input.snapshot,
      changeSummary: input.changeSummary ?? `Restored from version ${input.sourceVersionNumber}`,
      publishedByUserId: input.publishedByUserId,
      publishedAt: now,
      createdAt: now,
      updatedAt: now,
    };
    this.versions.push(version);
    return ok(version);
  }

  async listForFlow(flowId: string): Promise<Result<FlowVersionSummary[]>> {
    const summaries = this.versions
      .filter((v) => v.flowId === flowId)
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
      .map(({ snapshot: _snapshot, ...summary }) => summary);
    return ok(summaries);
  }

  async getById(id: string): Promise<Result<FlowVersion | null>> {
    return ok(this.versions.find((v) => v.id === id) ?? null);
  }

  async getByNumber(flowId: string, versionNumber: number): Promise<Result<FlowVersion | null>> {
    return ok(this.versions.find((v) => v.flowId === flowId && v.versionNumber === versionNumber) ?? null);
  }

  async latestPublished(flowId: string): Promise<Result<FlowVersion | null>> {
    const published = this.versions
      .filter((v) => v.flowId === flowId && v.status === "published")
      .sort((a, b) => (b.versionNumber ?? 0) - (a.versionNumber ?? 0));
    return ok(published[0] ?? null);
  }

  async openDraft(flowId: string): Promise<Result<FlowVersion | null>> {
    return ok(this.versions.find((v) => v.flowId === flowId && v.status === "draft") ?? null);
  }
}

class FakeMcpServerRepository {
  servers = new Map<string, McpServer>();

  async findById(id: string): Promise<Result<McpServer | null>> {
    return ok(this.servers.get(id) ?? null);
  }
}

class FakeAuditLogger implements IAuditLogger {
  entries: NewAuditLog[] = [];
  async log(payload: NewAuditLog): Promise<Result<true>> {
    this.entries.push(payload);
    return ok(true as const);
  }
}

// ── PublishFlowVersion ───────────────────────────────────────────────────────

describe("PublishFlowVersion", () => {
  let flows: FakeFlowRepository;
  let nodes: FakeFlowNodeRepository;
  let edges: FakeFlowEdgeRepository;
  let versions: FakeFlowVersionRepository;
  let audit: FakeAuditLogger;
  let mcpServers: FakeMcpServerRepository;
  let useCase: PublishFlowVersion;

  beforeEach(() => {
    flows = new FakeFlowRepository();
    nodes = new FakeFlowNodeRepository();
    edges = new FakeFlowEdgeRepository();
    versions = new FakeFlowVersionRepository();
    audit = new FakeAuditLogger();
    mcpServers = new FakeMcpServerRepository();
    flows.flows.set("flow-1", makeFlow());
    nodes.nodes.set("node-1", makeNode());
    nodes.nodes.set("node-2", makeNode({ id: "node-2" }));
    edges.edges.set("edge-1", makeEdge());
    useCase = new PublishFlowVersion(
      flows,
      nodes,
      edges,
      versions,
      audit,
      mcpServers as unknown as IMcpServerRepository,
      (text) => `hash(${text})`,
    );
  });

  it("stamps each knowledge document in the published snapshot with the hash of its text", async () => {
    flows.flows.set(
      "flow-1",
      makeFlow({
        contextDocs: [
          {
            id: "doc-1",
            filename: "policy.pdf",
            mimeType: "application/pdf",
            sizeBytes: 10,
            storagePath: "flow/policy.pdf",
            extractedText: "Policy text",
            extractionStatus: "complete",
          },
        ],
      }),
    );

    const result = await useCase.execute({ flowId: "flow-1", publishedByUserId: "user-1" });

    expect(result.data?.snapshot.flow.contextDocs[0]?.sha256).toBe("hash(Policy text)");
    expect(flows.flows.get("flow-1")?.contextDocs[0]?.sha256).toBeUndefined();
  });

  it("refuses to publish a step that reshapes a verbatim-only connection's results", async () => {
    mcpServers.servers.set("mcp-1", makeMcpServer({ verbatimOnly: true }));
    nodes.nodes.set("node-3", makeMcpNode({ type: "currency" }));

    const result = await useCase.execute({ flowId: "flow-1", publishedByUserId: "user-1" });

    expect(result.error?.code).toBe("VALIDATION_FAILED");
    expect(result.error?.message).toContain("Look up the rate");
    expect(result.error?.message).toContain("rate");
    expect(versions.versions).toHaveLength(0);
  });

  it("publishes the same step when the connection is not verbatim-only", async () => {
    mcpServers.servers.set("mcp-1", makeMcpServer({ verbatimOnly: false }));
    nodes.nodes.set("node-3", makeMcpNode({ type: "currency" }));

    const result = await useCase.execute({ flowId: "flow-1", publishedByUserId: "user-1" });

    expect(result.error).toBeUndefined();
    expect(versions.versions).toHaveLength(1);
  });

  it("publishes a verbatim-only step that passes the result through untouched", async () => {
    mcpServers.servers.set("mcp-1", makeMcpServer({ verbatimOnly: true }));
    nodes.nodes.set("node-3", makeMcpNode({ type: "text" }));

    const result = await useCase.execute({ flowId: "flow-1", publishedByUserId: "user-1" });

    expect(result.error).toBeUndefined();
    expect(versions.versions).toHaveLength(1);
  });

  it("refuses to publish a flow whose imported references are still unresolved", async () => {
    nodes.nodes.set(
      "node-3",
      makeNode({
        id: "node-3",
        name: "Draft the order",
        config: {
          aiInstruction: "Draft.",
          unresolvedDependencies: [
            { kind: "skill", sourceId: "src-skill", name: "Procurement Policy", nodeIds: ["node-3"] },
          ],
        },
      }),
    );

    const result = await useCase.execute({ flowId: "flow-1", publishedByUserId: "user-1" });

    expect(result.error?.code).toBe("VALIDATION_FAILED");
    expect(result.error?.message).toContain("Procurement Policy");
    expect(result.error?.message).toContain("Draft the order");
    expect(versions.versions).toHaveLength(0);
  });

  it("names an unresolved MCP tool by its server as well as its tool name", async () => {
    nodes.nodes.set(
      "node-3",
      makeNode({
        id: "node-3",
        config: {
          unresolvedDependencies: [
            {
              kind: "mcp_tool",
              sourceId: "src-server",
              name: "Finance",
              toolName: "lookup_supplier",
              nodeIds: ["node-3"],
            },
          ],
        },
      }),
    );

    const result = await useCase.execute({ flowId: "flow-1", publishedByUserId: "user-1" });

    expect(result.error?.message).toContain("lookup_supplier");
    expect(result.error?.message).toContain("Finance");
  });

  it("publishes once the unresolved reference has been cleared", async () => {
    nodes.nodes.set("node-3", makeNode({ id: "node-3", config: { unresolvedDependencies: [] } }));

    const result = await useCase.execute({ flowId: "flow-1", publishedByUserId: "user-1" });

    expect(result.error).toBeUndefined();
  });

  describe("contribution slots (ADR-076)", () => {
    const withSlots = (slots: unknown[]) => flows.flows.set("flow-1", makeFlow({ contributionSlots: slots as never }));

    it("refuses to publish slots that repeat a key", async () => {
      const slot = { key: "finance", label: "Finance", sourceFlowIds: [], fields: [], required: true };
      withSlots([slot, slot]);

      const result = await useCase.execute({ flowId: "flow-1", publishedByUserId: "user-1" });

      expect(result.error?.code).toBe("VALIDATION_FAILED");
      expect(result.error?.message).toContain('repeats the key "finance"');
    });

    it("refuses a slot deadline that is not a duration", async () => {
      withSlots([{ key: "finance", label: "Finance", sourceFlowIds: [], fields: [], required: true, deadline: { spec: "soon", anchor: "node_reached" } }]);

      const result = await useCase.execute({ flowId: "flow-1", publishedByUserId: "user-1" });

      expect(result.error?.message).toContain('deadline "soon"');
    });

    it("refuses an approval step that sends changes back to an undeclared slot", async () => {
      withSlots([{ key: "finance", label: "Finance", sourceFlowIds: [], fields: [], required: true }]);
      nodes.nodes.set(
        "node-2",
        makeNode({
          id: "node-2",
          type: "approval",
          name: "Sign-off",
          config: { changesRequestedTarget: { kind: "contribution", slot: "legal" } },
        }),
      );

      const result = await useCase.execute({ flowId: "flow-1", publishedByUserId: "user-1" });

      expect(result.error?.message).toContain('Sign-off sends changes back to the "legal" slot');
    });

    it("refuses an analyse step that reads a slot the flow does not declare", async () => {
      withSlots([{ key: "finance", label: "Finance", sourceFlowIds: [], fields: [], required: true }]);
      nodes.nodes.set(
        "node-2",
        makeNode({ id: "node-2", type: "analyse", name: "Review the case", config: { contributions: [{ slot: "legal" }] } }),
      );

      const result = await useCase.execute({ flowId: "flow-1", publishedByUserId: "user-1" });

      expect(result.error?.message).toContain("contribution_slot_unknown");
    });

    it("publishes the slots into the version", async () => {
      const slot = { key: "finance", label: "Finance", sourceFlowIds: [], fields: [], required: true };
      withSlots([slot]);

      const result = await useCase.execute({ flowId: "flow-1", publishedByUserId: "user-1" });

      expect(result.data?.snapshot.flow.contributionSlots).toEqual([slot]);
    });
  });

  describe("handoff targets (ADR-075)", () => {
    const publishTarget = async (triggerInputs: Flow["triggerInputs"]) => {
      flows.flows.set("flow-b", makeFlow({ id: "flow-b", name: "Executive sign-off", triggerInputs }));
      await versions.createPublished({
        flowId: "flow-b",
        snapshot: buildFlowSnapshot(flows.flows.get("flow-b")!, [], []),
        publishedByUserId: "user-1",
      });
    };

    const handoffNode = (inputMapping: Record<string, unknown>): FlowNode =>
      makeNode({
        id: "node-2",
        type: "handoff",
        name: "Hand off",
        config: { targets: [{ flowId: "flow-b", inputMapping, mode: "continue", assignee: { mode: "source_owner" } }] },
      });

    it("refuses a handoff whose mapping leaves a required input of the target unbound", async () => {
      await publishTarget([{ key: "amount", label: "Amount", type: "number", required: true }]);
      nodes.nodes.set("node-2", handoffNode({}));

      const result = await useCase.execute({ flowId: "flow-1", publishedByUserId: "user-1" });

      expect(result.error?.code).toBe("VALIDATION_FAILED");
      expect(result.error?.message).toContain("target_input_missing");
      expect(result.error?.message).toContain("Hand off");
    });

    it("refuses a handoff to a contribution slot the target does not declare", async () => {
      await publishTarget([]);
      nodes.nodes.set(
        "node-2",
        makeNode({
          id: "node-2",
          type: "handoff",
          name: "Hand off",
          config: {
            targets: [{ flowId: "flow-b", inputMapping: {}, mode: "continue", assignee: { mode: "source_owner" }, slot: "finance" }],
          },
        }),
      );

      const result = await useCase.execute({ flowId: "flow-1", publishedByUserId: "user-1" });

      expect(result.error?.message).toContain("target_slot_unknown");
    });

    it("refuses a handoff to a flow that has no published version", async () => {
      flows.flows.set("flow-b", makeFlow({ id: "flow-b", name: "Executive sign-off" }));
      nodes.nodes.set("node-2", handoffNode({}));

      const result = await useCase.execute({ flowId: "flow-1", publishedByUserId: "user-1" });

      expect(result.error?.message).toContain("not published");
    });

    it("publishes a handoff whose mapping covers the target's required inputs", async () => {
      await publishTarget([{ key: "amount", label: "Amount", type: "number", required: true }]);
      nodes.nodes.set("node-2", handoffNode({ amount: { kind: "literal", value: "10" } }));

      const result = await useCase.execute({ flowId: "flow-1", publishedByUserId: "user-1" });

      expect(result.error).toBeUndefined();
    });

    it("refuses a handoff step that names no flow to hand off to", async () => {
      nodes.nodes.set("node-2", makeNode({ id: "node-2", type: "handoff", name: "Hand off", config: { targets: [] } }));

      const result = await useCase.execute({ flowId: "flow-1", publishedByUserId: "user-1" });

      expect(result.error?.code).toBe("VALIDATION_FAILED");
      expect(result.error?.message).toContain("Hand off — Choose at least one flow to hand off to.");
    });

    it("freezes the flows it accepts handoffs from into the version", async () => {
      flows.flows.set("flow-1", makeFlow({ acceptsHandoffsFrom: ["flow-a"] }));

      const result = await useCase.execute({ flowId: "flow-1", publishedByUserId: "user-1" });

      expect(result.data?.snapshot.flow.acceptsHandoffsFrom).toEqual(["flow-a"]);
    });
  });

  describe("reference integrity (ADR-071)", () => {
    const readerNode = (id: string, name: string, source: unknown): FlowNode =>
      makeNode({
        id,
        name,
        type: "auto",
        config: {
          instruction: "Send",
          executor: "mock",
          webhookUrl: "",
          requestFields: [{ key: "total", label: "Total", type: "text" }],
          requestFieldValues: { total: source },
        },
      });

    it("lists every unresolved reference by step name before refusing", async () => {
      nodes.nodes.set("node-1", readerNode("node-1", "Send order", { kind: "step_field", nodeId: "ghost", fieldKey: "x" }));
      nodes.nodes.set("node-2", readerNode("node-2", "Notify", { kind: "trigger_input", inputKey: "nope" }));

      const result = await useCase.execute({ flowId: "flow-1", publishedByUserId: "user-1" });

      expect(result.error?.code).toBe("VALIDATION_FAILED");
      expect(result.error?.message).toContain("Send order");
      expect(result.error?.message).toContain("Notify");
      expect(result.error?.message).toContain("input_missing");
      expect(versions.versions).toHaveLength(0);
    });

    it("refuses a reference to a step that runs later", async () => {
      nodes.nodes.set(
        "node-1",
        readerNode("node-1", "Send order", { kind: "step_field", nodeId: "node-2", fieldKey: "total" }),
      );
      nodes.nodes.set(
        "node-2",
        makeNode({
          id: "node-2",
          type: "auto",
          config: { responseFields: [{ key: "total", label: "Total", type: "text" }] },
        }),
      );

      const result = await useCase.execute({ flowId: "flow-1", publishedByUserId: "user-1" });

      expect(result.error?.message).toContain("input_out_of_order");
    });

    it("publishes a flow whose references all resolve, unchanged", async () => {
      nodes.nodes.set(
        "node-1",
        makeNode({
          id: "node-1",
          type: "auto",
          config: { responseFields: [{ key: "total", label: "Total", type: "text" }] },
        }),
      );
      nodes.nodes.set(
        "node-2",
        readerNode("node-2", "Send order", { kind: "step_field", nodeId: "node-1", fieldKey: "total" }),
      );

      const result = await useCase.execute({ flowId: "flow-1", publishedByUserId: "user-1" });

      expect(result.error).toBeUndefined();
      expect(result.data?.snapshot.nodes).toHaveLength(2);
    });

    it("accepts a trigger input the flow declares", async () => {
      flows.flows.set("flow-1", makeFlow({ triggerInputs: [{ key: "claim", label: "Claim", type: "text", required: true }] }));
      nodes.nodes.set("node-2", readerNode("node-2", "Send order", { kind: "trigger_input", inputKey: "claim" }));

      const result = await useCase.execute({ flowId: "flow-1", publishedByUserId: "user-1" });

      expect(result.error).toBeUndefined();
    });
  });

  it("records version 1 with a complete snapshot of the live definition", async () => {
    const result = await useCase.execute({ flowId: "flow-1", publishedByUserId: "user-1" });

    expect(result.error).toBeUndefined();
    expect(result.data?.versionNumber).toBe(1);
    expect(result.data?.status).toBe("published");
    expect(result.data?.snapshot.nodes).toHaveLength(2);
    expect(result.data?.snapshot.edges).toHaveLength(1);
  });

  it("allocates the next number on a second publish", async () => {
    await useCase.execute({ flowId: "flow-1", publishedByUserId: "user-1" });
    const second = await useCase.execute({ flowId: "flow-1", publishedByUserId: "user-1" });

    expect(second.data?.versionNumber).toBe(2);
  });

  it("promotes the open draft rather than creating a parallel row", async () => {
    const draft = await versions.upsertDraft({
      flowId: "flow-1",
      snapshot: buildFlowSnapshot(makeFlow(), [makeNode()], []),
    });

    const published = await useCase.execute({ flowId: "flow-1", publishedByUserId: "user-1" });

    expect(published.data?.id).toBe(draft.data?.id);
    expect(published.data?.status).toBe("published");
    expect(versions.versions.filter((v) => v.status === "draft")).toHaveLength(0);
  });

  it("stores an optional change summary", async () => {
    const result = await useCase.execute({
      flowId: "flow-1",
      publishedByUserId: "user-1",
      changeSummary: "Added approval step",
    });

    expect(result.data?.changeSummary).toBe("Added approval step");
  });

  it("writes a flow.version.published audit event", async () => {
    await useCase.execute({ flowId: "flow-1", publishedByUserId: "user-1" });

    expect(audit.entries).toHaveLength(1);
    expect(audit.entries[0]?.action).toBe("flow.version.published");
    expect(audit.entries[0]?.resourceId).toBe("flow-1");
  });

  it("returns NOT_FOUND when the flow does not exist", async () => {
    const result = await useCase.execute({ flowId: "missing", publishedByUserId: "user-1" });
    expect(result.error?.code).toBe("NOT_FOUND");
  });

  it("promotes an extraction flow's open draft snapshot instead of rebuilding from nodes/edges", async () => {
    flows.flows.set("ex-1", makeFlow({ id: "ex-1", flowType: "extraction" }));
    await versions.upsertDraft({
      flowId: "ex-1",
      snapshot: {
        kind: "extraction",
        flow: { name: "Ex", description: null, icon: null, expertRole: null, contextDocs: [] },
        nodes: [],
        edges: [],
        extraction: {
          fields: [
            {
              field: { key: "supplier_name", label: "Supplier Name", type: "text", optional: false, raw: "Supplier Name" },
              instruction: "The legal name.",
              doneWhen: null,
            },
          ],
          input: { cardinality: "one_per_file", selectionCriteria: null, guidance: "" },
          output: { format: "xlsx", outputTemplate: null, instruction: "", generateSummary: false, summaryTemplate: null, contextDocs: [] },
        },
      },
    });

    const result = await useCase.execute({ flowId: "ex-1", publishedByUserId: "user-1" });

    expect(result.error).toBeUndefined();
    expect(result.data!.status).toBe("published");
    expect(result.data!.snapshot.kind).toBe("extraction");
    expect(result.data!.snapshot.extraction!.fields[0]!.field.key).toBe("supplier_name");
  });

  it("refuses to publish an extraction flow with no authored draft", async () => {
    flows.flows.set("ex-2", makeFlow({ id: "ex-2", flowType: "extraction" }));

    const result = await useCase.execute({ flowId: "ex-2", publishedByUserId: "user-1" });

    expect(result.error?.code).toBe("VALIDATION_FAILED");
  });
});

// ── ListFlowVersions / GetFlowVersion ────────────────────────────────────────

describe("ListFlowVersions", () => {
  it("returns metadata summaries without the snapshot payload", async () => {
    const versions = new FakeFlowVersionRepository();
    await versions.createPublished({
      flowId: "flow-1",
      snapshot: buildFlowSnapshot(makeFlow(), [makeNode()], []),
      publishedByUserId: "user-1",
    });
    const useCase = new ListFlowVersions(versions);

    const result = await useCase.execute("flow-1");

    expect(result.data).toHaveLength(1);
    expect(result.data?.[0]).not.toHaveProperty("snapshot");
    expect(result.data?.[0]?.versionNumber).toBe(1);
  });
});

describe("GetFlowVersion", () => {
  let versions: FakeFlowVersionRepository;
  let useCase: GetFlowVersion;

  beforeEach(async () => {
    versions = new FakeFlowVersionRepository();
    await versions.createPublished({
      flowId: "flow-1",
      snapshot: buildFlowSnapshot(makeFlow(), [makeNode()], []),
      publishedByUserId: "user-1",
    });
    useCase = new GetFlowVersion(versions);
  });

  it("returns the full snapshot for a version", async () => {
    const result = await useCase.execute("version-1");
    expect(result.data?.snapshot.nodes).toHaveLength(1);
  });

  it("returns NOT_FOUND for an unknown version", async () => {
    const result = await useCase.execute("missing");
    expect(result.error?.code).toBe("NOT_FOUND");
  });
});

// ── RestoreFlowVersion ───────────────────────────────────────────────────────

describe("RestoreFlowVersion", () => {
  let versions: FakeFlowVersionRepository;
  let audit: FakeAuditLogger;
  let useCase: RestoreFlowVersion;

  beforeEach(() => {
    versions = new FakeFlowVersionRepository();
    audit = new FakeAuditLogger();
    useCase = new RestoreFlowVersion(versions, audit);
  });

  it("records a new published version noting the source and writes an audit event", async () => {
    await versions.createPublished({
      flowId: "flow-1",
      snapshot: buildFlowSnapshot(makeFlow({ name: "v1" }), [makeNode({ id: "keep" })], []),
      publishedByUserId: "user-1",
    });
    await versions.createPublished({
      flowId: "flow-1",
      snapshot: buildFlowSnapshot(makeFlow({ name: "v2" }), [makeNode({ id: "other" })], []),
      publishedByUserId: "user-1",
    });

    const result = await useCase.execute({ versionId: "version-1", restoredByUserId: "user-1" });

    expect(result.data?.versionNumber).toBe(3);
    expect(result.data?.changeSummary).toContain("version 1");
    expect(result.data?.snapshot.nodes[0]?.id).toBe("keep");
    expect(audit.entries[0]?.action).toBe("flow.version.restored");
  });

  it("clears the stale open draft so a post-restore edit opens a fresh draft", async () => {
    await versions.createPublished({
      flowId: "flow-1",
      snapshot: buildFlowSnapshot(makeFlow({ name: "v1" }), [makeNode({ id: "keep" })], []),
      publishedByUserId: "user-1",
    });
    // Edits made before the restore leave a stale draft behind.
    const stale = await versions.upsertDraft({
      flowId: "flow-1",
      snapshot: buildFlowSnapshot(makeFlow({ name: "stale" }), [makeNode()], []),
    });

    await useCase.execute({ versionId: "version-1", restoredByUserId: "user-1" });

    // The pre-restore draft is gone — the live flow now matches the restored version.
    const afterRestore = await versions.openDraft("flow-1");
    expect(afterRestore.data).toBeNull();

    // A subsequent edit opens a brand-new draft (not the recycled stale one) that
    // shows up in version history.
    await versions.upsertDraft({
      flowId: "flow-1",
      snapshot: buildFlowSnapshot(makeFlow({ name: "fresh edit" }), [makeNode()], []),
    });
    const freshDraft = await versions.openDraft("flow-1");
    expect(freshDraft.data).not.toBeNull();
    expect(freshDraft.data?.id).not.toBe(stale.data?.id);

    const history = await versions.listForFlow("flow-1");
    expect(history.data?.some((v) => v.status === "draft")).toBe(true);
  });

  it("refuses to restore an unpublished draft", async () => {
    await versions.upsertDraft({
      flowId: "flow-1",
      snapshot: buildFlowSnapshot(makeFlow(), [makeNode()], []),
    });

    const result = await useCase.execute({ versionId: "version-1", restoredByUserId: "user-1" });
    expect(result.error?.code).toBe("VALIDATION_FAILED");
  });

  it("returns NOT_FOUND for an unknown version", async () => {
    const result = await useCase.execute({ versionId: "missing", restoredByUserId: "user-1" });
    expect(result.error?.code).toBe("NOT_FOUND");
  });
});

// ── SyncFlowDraft ────────────────────────────────────────────────────────────

describe("SyncFlowDraft", () => {
  let flows: FakeFlowRepository;
  let nodes: FakeFlowNodeRepository;
  let edges: FakeFlowEdgeRepository;
  let versions: FakeFlowVersionRepository;
  let useCase: SyncFlowDraft;

  beforeEach(() => {
    flows = new FakeFlowRepository();
    nodes = new FakeFlowNodeRepository();
    edges = new FakeFlowEdgeRepository();
    versions = new FakeFlowVersionRepository();
    nodes.nodes.set("node-1", makeNode());
    useCase = new SyncFlowDraft(flows, nodes, edges, versions);
  });

  it("opens a single draft when editing a published flow", async () => {
    flows.flows.set("flow-1", makeFlow({ status: "published" }));

    const first = await useCase.execute("flow-1");
    const second = await useCase.execute("flow-1");

    expect(first.data?.status).toBe("draft");
    expect(second.data?.id).toBe(first.data?.id);
    expect(versions.versions.filter((v) => v.status === "draft")).toHaveLength(1);
  });

  it("is a no-op for a never-published flow", async () => {
    flows.flows.set("flow-1", makeFlow({ status: "draft" }));

    const result = await useCase.execute("flow-1");

    expect(result.data).toBeNull();
    expect(versions.versions).toHaveLength(0);
  });
});
