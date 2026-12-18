import { describe, expect, it } from "vitest";
import { caseTitleOf } from "./case";

describe("caseTitleOf", () => {
  it("joins the root flow and the root session's own title", () => {
    expect(caseTitleOf("Triage", "Contract 42")).toBe("Triage · Contract 42");
  });

  it("uses the flow name alone when the session has no distinct title", () => {
    expect(caseTitleOf("Triage", null)).toBe("Triage");
    expect(caseTitleOf("Triage", "Triage")).toBe("Triage");
  });
});
