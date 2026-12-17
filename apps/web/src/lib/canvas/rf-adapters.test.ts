import { describe, expect, it } from "vitest";
import { NODE_TYPES, toRfNode } from "./rf-adapters";

describe("toRfNode for an analyse step", () => {
  const analyse = (config: Record<string, unknown>) =>
    toRfNode({ id: "n1", name: "Review contracts", colour: null, type: "analyse", positionX: 10, positionY: 20, config }, 2);

  it("draws it as an analyse card", () => {
    const node = analyse({});

    expect(node.type).toBe("analyseNode");
    expect(NODE_TYPES).toHaveProperty("analyseNode");
    expect(node.position).toEqual({ x: 10, y: 20 });
  });

  it("asks for rules on an unconfigured step", () => {
    expect((analyse({}).data as { subtitle: string }).subtitle).toBe("No rules yet");
  });

  it("counts the rules and fields of a configured step", () => {
    const node = analyse({
      rules: [{ id: "a", description: "A", severity: "low" }],
      fields: [{ label: "X", annotation: "X (text)", instruction: "x", doneWhen: null }],
    });

    expect((node.data as { subtitle: string }).subtitle).toBe("1 rule · 1 field");
  });
});
