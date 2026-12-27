import type { ContributionSlot } from "./contribution-slot";
import { describe, expect, it } from "vitest";
import type { FieldValueSource } from "./field-value-source";
import { checkFlowReferences, describeReferenceIssues } from "./flow-references";
import type { FlowGraphEdge } from "./flow-graph";
import type { FlowNodeType } from "./flow-node";
import type { TriggerInput } from "./flow-trigger";

interface NodeFixture {
  id: string;
  name: string;
  type: FlowNodeType;
  config: Record<string, unknown>;
}

const producer = (id: string, fieldKeys: string[]): NodeFixture => ({
  id,
  name: `Producer ${id}`,
  type: "auto",
  config: { responseFields: fieldKeys.map((key) => ({ key, label: key, type: "text" })) },
});

const reader = (id: string, requestFieldValues: Record<string, FieldValueSource>): NodeFixture => ({
  id,
  name: `Reader ${id}`,
  type: "auto",
  config: {
    requestFields: Object.keys(requestFieldValues).map((key) => ({ key, label: key, type: "text" })),
    requestFieldValues,
  },
});

const chain = (...nodeIds: string[]): FlowGraphEdge[] =>
  nodeIds.slice(1).map((toNodeId, index) => ({ fromNodeId: nodeIds[index]!, toNodeId }));

const stepField = (nodeId: string, fieldKey: string): FieldValueSource => ({
  kind: "step_field",
  nodeId,
  fieldKey,
});

const triggerInput = (key: string): TriggerInput => ({
  key,
  label: key,
  type: "text",
  required: false,
});

describe("checkFlowReferences", () => {
  it("returns no issues when every reference names an upstream node and a field it produces", () => {
    const issues = checkFlowReferences(
      chain("a", "b"),
      [producer("a", ["amount"]), reader("b", { total: stepField("a", "amount") })],
      { triggerInputs: [] },
    );

    expect(issues).toEqual([]);
  });

  it("reports input_missing when the referenced node is not in the flow", () => {
    const issues = checkFlowReferences(
      chain("a"),
      [reader("a", { total: stepField("ghost", "amount") })],
      { triggerInputs: [] },
    );

    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({ code: "input_missing", nodeId: "a", location: "total" });
  });

  it("reports input_missing when the referenced node does not produce the field", () => {
    const issues = checkFlowReferences(
      chain("a", "b"),
      [producer("a", ["amount"]), reader("b", { total: stepField("a", "nope") })],
      { triggerInputs: [] },
    );

    expect(issues.map((issue) => issue.code)).toEqual(["input_missing"]);
  });

  it("reports input_out_of_order when the referenced node comes after the reader", () => {
    const issues = checkFlowReferences(
      chain("a", "b"),
      [reader("a", { total: stepField("b", "amount") }), producer("b", ["amount"])],
      { triggerInputs: [] },
    );

    expect(issues.map((issue) => issue.code)).toEqual(["input_out_of_order"]);
  });

  it("reports input_out_of_order when a step reads its own output", () => {
    const issues = checkFlowReferences(
      chain("a"),
      [
        {
          ...producer("a", ["amount"]),
          config: {
            responseFields: [{ key: "amount", label: "amount", type: "text" }],
            requestFieldValues: { amount: stepField("a", "amount") },
          },
        },
      ],
      { triggerInputs: [] },
    );

    expect(issues.map((issue) => issue.code)).toEqual(["input_out_of_order"]);
  });

  it("reports input_unreachable when the referenced node sits on a sibling branch", () => {
    const edges: FlowGraphEdge[] = [
      { fromNodeId: "fork", toNodeId: "left" },
      { fromNodeId: "fork", toNodeId: "right" },
    ];

    const issues = checkFlowReferences(
      edges,
      [
        { id: "fork", name: "Fork", type: "conversational", config: {} },
        producer("left", ["amount"]),
        reader("right", { total: stepField("left", "amount") }),
      ],
      { triggerInputs: [] },
    );

    expect(issues.map((issue) => issue.code)).toEqual(["input_unreachable"]);
  });

  it("accepts a reference to a node that reaches the reader only through a cycle", () => {
    const edges: FlowGraphEdge[] = [
      { fromNodeId: "a", toNodeId: "b" },
      { fromNodeId: "b", toNodeId: "a" },
    ];

    const issues = checkFlowReferences(
      edges,
      [reader("a", { total: stepField("b", "amount") }), producer("b", ["amount"])],
      { triggerInputs: [] },
    );

    expect(issues).toEqual([]);
  });

  it("accepts a trigger input the flow declares and reports one it does not", () => {
    const nodes = [
      reader("a", {
        known: { kind: "trigger_input", inputKey: "claim_id" },
        unknown: { kind: "trigger_input", inputKey: "missing_key" },
      }),
    ];

    const issues = checkFlowReferences([], nodes, { triggerInputs: [triggerInput("claim_id")] });

    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({ code: "input_missing", location: "unknown" });
  });

  it("ignores ai, literal and none sources", () => {
    const issues = checkFlowReferences(
      [],
      [
        reader("a", {
          first: { kind: "ai" },
          second: { kind: "literal", value: "x" },
          third: { kind: "none" },
        }),
      ],
      { triggerInputs: [] },
    );

    expect(issues).toEqual([]);
  });

  it("reads references from ai_task inputs, mcp requests and scheduled anchors", () => {
    const issues = checkFlowReferences(
      chain("a", "b", "c", "d"),
      [
        producer("a", ["amount"]),
        {
          id: "b",
          name: "AI task",
          type: "ai_task",
          config: { inputFieldValues: { input: stepField("gone", "amount") } },
        },
        {
          id: "c",
          name: "Tool call",
          type: "mcp",
          config: { requestFieldValues: { arg: stepField("gone", "amount") } },
        },
        {
          id: "d",
          name: "Wait",
          type: "scheduled",
          config: { anchorSource: stepField("gone", "date"), specSource: stepField("gone", "at") },
        },
      ],
      { triggerInputs: [] },
    );

    expect(issues.map((issue) => [issue.nodeId, issue.location])).toEqual([
      ["b", "input"],
      ["c", "arg"],
      ["d", "anchor"],
      ["d", "spec"],
    ]);
  });

  it("collects every issue in one pass, naming the step each belongs to", () => {
    const issues = checkFlowReferences(
      chain("a", "b"),
      [
        reader("a", { first: stepField("b", "x"), second: stepField("ghost", "y") }),
        producer("b", ["x"]),
      ],
      { triggerInputs: [] },
    );

    expect(issues.map((issue) => issue.code)).toEqual(["input_out_of_order", "input_missing"]);
    expect(issues.every((issue) => issue.nodeName === "Reader a")).toBe(true);
  });

  it("treats a structured conversational step's declared fields as produced", () => {
    const issues = checkFlowReferences(
      chain("a", "b"),
      [
        {
          id: "a",
          name: "Gather",
          type: "conversational",
          config: {
            outputType: "structured",
            structuredFields: [{ key: "amount", label: "Amount", type: "text" }],
          },
        },
        reader("b", { total: stepField("a", "amount") }),
      ],
      { triggerInputs: [] },
    );

    expect(issues).toEqual([]);
  });

  it("treats a document step's signature and approval comment slots as produced", () => {
    const issues = checkFlowReferences(
      chain("a", "b"),
      [
        {
          id: "a",
          name: "Draft",
          type: "conversational",
          config: {
            outputType: "generate_document",
            documentTemplateFields: [
              { key: "signed_by", label: "Signed by", type: "signature" },
              { key: "reason", label: "Reason", type: "approval_comment" },
            ],
          },
        },
        reader("b", { signer: stepField("a", "signed_by"), why: stepField("a", "reason") }),
      ],
      { triggerInputs: [] },
    );

    expect(issues).toEqual([]);
  });

  it("treats the fields an approval decision and a sent email record as produced", () => {
    const issues = checkFlowReferences(
      chain("approve", "send", "b"),
      [
        { id: "approve", name: "Approve", type: "approval", config: {} },
        { id: "send", name: "Send", type: "email", config: {} },
        reader("b", {
          decision: stepField("approve", "outcome"),
          decider: stepField("approve", "decided_by"),
          subject: stepField("send", "subject"),
        }),
      ],
      { triggerInputs: [] },
    );

    expect(issues).toEqual([]);
  });

  it("still reports a field an approval step never records", () => {
    const issues = checkFlowReferences(
      chain("approve", "b"),
      [
        { id: "approve", name: "Approve", type: "approval", config: {} },
        reader("b", { total: stepField("approve", "amount") }),
      ],
      { triggerInputs: [] },
    );

    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({ code: "input_missing", location: "total" });
  });
});

describe("describeReferenceIssues", () => {
  it("lists each issue by step name", () => {
    const issues = checkFlowReferences(
      [],
      [reader("a", { total: stepField("ghost", "amount") })],
      { triggerInputs: [] },
    );

    const lines = describeReferenceIssues(issues);

    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("Reader a");
    expect(lines[0]).toContain("input_missing");
  });
});

describe("checkFlowReferences — analyse document steps", () => {
  const analyse = (documentSteps: string[]): NodeFixture => ({
    id: "analyse",
    name: "Analyse",
    type: "analyse",
    config: { documentSteps },
  });

  it("accepts document steps that run before the analyse step", () => {
    const issues = checkFlowReferences(chain("upload", "analyse"), [producer("upload", []), analyse(["upload"])], {
      triggerInputs: [],
    });
    expect(issues).toEqual([]);
  });

  it("reports a document step that is not in the flow", () => {
    const issues = checkFlowReferences(chain("upload", "analyse"), [producer("upload", []), analyse(["gone"])], {
      triggerInputs: [],
    });
    expect(issues).toEqual([expect.objectContaining({ code: "input_missing", nodeId: "analyse", location: "documents" })]);
  });

  it("reports a document step that runs after the analyse step", () => {
    const issues = checkFlowReferences(chain("analyse", "upload"), [producer("upload", []), analyse(["upload"])], {
      triggerInputs: [],
    });
    expect(issues).toEqual([expect.objectContaining({ code: "input_out_of_order", location: "documents" })]);
  });

  it("reports a document step on a branch that never leads to the analyse step", () => {
    const issues = checkFlowReferences(
      [
        { fromNodeId: "start", toNodeId: "upload" },
        { fromNodeId: "start", toNodeId: "analyse" },
      ],
      [producer("start", []), producer("upload", []), analyse(["upload"])],
      { triggerInputs: [] },
    );
    expect(issues).toEqual([expect.objectContaining({ code: "input_unreachable", location: "documents" })]);
  });

  it("reads an analyse step with no document steps as every upload in the session", () => {
    const issues = checkFlowReferences([], [analyse([])], { triggerInputs: [] });
    expect(issues).toEqual([]);
  });
});

describe("checkFlowReferences — handoff targets", () => {
  const declared = (key: string, required: boolean): TriggerInput => ({ key, label: key, type: "text", required });

  const handoff = (inputMapping: Record<string, FieldValueSource>, flowId = "flow-b"): NodeFixture => ({
    id: "handoff",
    name: "Hand off",
    type: "handoff",
    config: { targets: [{ flowId, inputMapping, mode: "continue", assignee: { mode: "source_owner" } }] },
  });

  const meta = (
    targets: Record<
      string,
      { name: string; triggerInputs: TriggerInput[]; contributionSlots?: ContributionSlot[] } | null
    >,
  ) => ({
    triggerInputs: [],
    handoffTargets: targets,
  });

  it("returns no issue when the mapping covers every required input of the target", () => {
    const issues = checkFlowReferences(
      chain("fetch", "handoff"),
      [producer("fetch", ["amount"]), handoff({ amount: stepField("fetch", "amount") })],
      meta({ "flow-b": { name: "Executive sign-off", triggerInputs: [declared("amount", true)] } }),
    );

    expect(issues).toEqual([]);
  });

  it("reports a required target input the mapping leaves out", () => {
    const issues = checkFlowReferences(
      [],
      [handoff({})],
      meta({ "flow-b": { name: "Executive sign-off", triggerInputs: [declared("amount", true)] } }),
    );

    expect(issues).toEqual([
      expect.objectContaining({
        code: "target_input_missing",
        nodeId: "handoff",
        location: "Executive sign-off.amount",
      }),
    ]);
  });

  describe("contribution slots", () => {
    const slot = { key: "finance", label: "Finance", sourceFlowIds: [], fields: [], required: true };
    const targetMeta = (slots: ContributionSlot[]) =>
      meta({ "flow-b": { name: "Executive sign-off", triggerInputs: [], contributionSlots: slots } });
    const toSlot = (key: string): NodeFixture => ({
      ...handoff({}),
      config: {
        targets: [{ flowId: "flow-b", inputMapping: {}, mode: "continue", assignee: { mode: "source_owner" }, slot: key }],
      },
    });

    it("accepts a handoff to a slot the target declares", () => {
      expect(checkFlowReferences([], [toSlot("finance")], targetMeta([slot]))).toEqual([]);
    });

    it("reports a handoff to a slot the target does not declare", () => {
      const issues = checkFlowReferences([], [toSlot("legal")], targetMeta([slot]));

      expect(issues).toEqual([
        expect.objectContaining({
          code: "target_slot_unknown",
          location: "Executive sign-off.legal",
          message: expect.stringContaining('"legal"'),
        }),
      ]);
    });

    it("reports a slot handoff to a target that declares no slots", () => {
      expect(checkFlowReferences([], [toSlot("finance")], targetMeta([])).map((issue) => issue.code)).toEqual([
        "target_slot_unknown",
      ]);
    });
  });

  it("reports a required target input mapped to none as missing", () => {
    const issues = checkFlowReferences(
      [],
      [handoff({ amount: { kind: "none" } })],
      meta({ "flow-b": { name: "Executive sign-off", triggerInputs: [declared("amount", true)] } }),
    );

    expect(issues.map((issue) => issue.code)).toEqual(["target_input_missing"]);
  });

  it("does not require an input the target marks optional", () => {
    const issues = checkFlowReferences(
      [],
      [handoff({})],
      meta({ "flow-b": { name: "Executive sign-off", triggerInputs: [declared("note", false)] } }),
    );

    expect(issues).toEqual([]);
  });

  it("reports a target flow that has no published version", () => {
    const issues = checkFlowReferences([], [handoff({})], meta({ "flow-b": null }));

    expect(issues).toEqual([expect.objectContaining({ code: "input_missing", location: "flow-b" })]);
  });

  it("checks the references inside a mapping like any other value source", () => {
    const issues = checkFlowReferences(
      [],
      [handoff({ amount: stepField("gone", "amount") })],
      meta({ "flow-b": { name: "Executive sign-off", triggerInputs: [declared("amount", true)] } }),
    );

    expect(issues).toEqual([expect.objectContaining({ code: "input_missing", location: "Executive sign-off.amount" })]);
  });

  it("leaves target checks out when the caller supplies no target information", () => {
    const issues = checkFlowReferences([], [handoff({})], { triggerInputs: [] });

    expect(issues).toEqual([]);
  });
});

describe("checkFlowReferences — contribution slots of this flow", () => {
  const slot = { key: "legal", label: "Legal review", sourceFlowIds: [], fields: [{ key: "clause", label: "Clause" }], required: true };
  const analysing = (slotKey: string): NodeFixture => ({
    id: "analyse",
    name: "Analyse",
    type: "analyse",
    config: { contributions: [{ slot: slotKey }] },
  });

  it("accepts an analyse step reading a slot the flow declares", () => {
    const issues = checkFlowReferences([], [analysing("legal")], { triggerInputs: [], contributionSlots: [slot] });

    expect(issues).toEqual([]);
  });

  it("reports an analyse step reading a slot the flow does not declare", () => {
    const issues = checkFlowReferences([], [analysing("finance")], { triggerInputs: [], contributionSlots: [slot] });

    expect(issues).toEqual([
      expect.objectContaining({ code: "contribution_slot_unknown", nodeId: "analyse", location: "contributions.finance" }),
    ]);
  });

  it("reports a value read from a slot or a field the flow does not declare", () => {
    const read = (source: FieldValueSource) => reader("reader", { request: source });

    const issues = checkFlowReferences(
      [],
      [
        read({ kind: "contribution", slot: "legal", fieldKey: "clause" }),
        { ...read({ kind: "contribution", slot: "legal", fieldKey: "missing" }), id: "second" },
        { ...read({ kind: "contribution", slot: "gone", fieldKey: "clause" }), id: "third" },
      ],
      { triggerInputs: [], contributionSlots: [slot] },
    );

    expect(issues.map((issue) => [issue.nodeId, issue.code])).toEqual([
      ["second", "contribution_slot_unknown"],
      ["third", "contribution_slot_unknown"],
    ]);
  });

  it("does not check slots when the caller did not supply them", () => {
    expect(checkFlowReferences([], [analysing("anything")], { triggerInputs: [] })).toEqual([]);
  });
});
