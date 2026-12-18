import { describe, expect, it } from "vitest";
import {
  activeSeparationRules,
  evaluateSeparationOfDuties,
  type SeparationContext,
} from "./separation-of-duties";

const context = (overrides: Partial<SeparationContext> = {}): SeparationContext => ({
  candidate: { userId: "approver", email: "approver@example.com" },
  requester: { userId: "requester", email: "requester@example.com" },
  participants: [
    { userId: "owner", email: "owner@example.com" },
    { userId: "collaborator", email: "collaborator@example.com" },
  ],
  earlierApprovers: [{ nodeId: "node-legal", nodeName: "Legal review", userId: "legal", email: "legal@example.com" }],
  caseApprovers: [],
  ...overrides,
});

describe("activeSeparationRules", () => {
  it("lists only the rules that are switched on", () => {
    expect(activeSeparationRules({ notRequester: true, notParticipant: false, distinctFromNodes: ["a"] })).toEqual([
      "notRequester",
      "distinctFromNodes",
    ]);
  });

  it("lists the case rule when it is on", () => {
    expect(activeSeparationRules({ distinctInCase: true })).toEqual(["distinctInCase"]);
    expect(activeSeparationRules({ distinctInCase: false })).toEqual([]);
  });

  it("counts an empty node list as off", () => {
    expect(activeSeparationRules({ distinctFromNodes: [] })).toEqual([]);
  });

  it("is empty when nothing is configured", () => {
    expect(activeSeparationRules(null)).toEqual([]);
  });
});

describe("evaluateSeparationOfDuties", () => {
  it("finds no violation when no rules are configured, whoever the approver is", () => {
    const sameAsRequester = context({ candidate: { userId: "requester", email: null } });

    expect(evaluateSeparationOfDuties(null, sameAsRequester)).toEqual([]);
    expect(evaluateSeparationOfDuties({}, sameAsRequester)).toEqual([]);
  });

  it("refuses the person who raised the approval under notRequester", () => {
    const violations = evaluateSeparationOfDuties(
      { notRequester: true },
      context({ candidate: { userId: "requester", email: null } }),
    );

    expect(violations).toEqual([{ rule: "notRequester", message: "The approver cannot be the person who raised this approval." }]);
  });

  it("allows someone else under notRequester", () => {
    expect(evaluateSeparationOfDuties({ notRequester: true }, context())).toEqual([]);
  });

  it("refuses the session's owner and its participants under notParticipant", () => {
    for (const userId of ["owner", "collaborator"]) {
      const violations = evaluateSeparationOfDuties(
        { notParticipant: true },
        context({ candidate: { userId, email: null } }),
      );
      expect(violations.map((violation) => violation.rule)).toEqual(["notParticipant"]);
    }
  });

  it("refuses an approver of a named earlier approval, naming the step", () => {
    const violations = evaluateSeparationOfDuties(
      { distinctFromNodes: ["node-legal"] },
      context({ candidate: { userId: "legal", email: null } }),
    );

    expect(violations).toEqual([
      { rule: "distinctFromNodes", message: "The approver cannot also be the approver of \"Legal review\"." },
    ]);
  });

  it("ignores an earlier approval at a node that is not named", () => {
    const violations = evaluateSeparationOfDuties(
      { distinctFromNodes: ["node-finance"] },
      context({ candidate: { userId: "legal", email: null } }),
    );

    expect(violations).toEqual([]);
  });

  it("recognises the same person by email when the approver has no account yet", () => {
    const violations = evaluateSeparationOfDuties(
      { notRequester: true },
      context({ candidate: { userId: null, email: "Requester@Example.com" } }),
    );

    expect(violations.map((violation) => violation.rule)).toEqual(["notRequester"]);
  });

  it("reports every rule a person breaks", () => {
    const violations = evaluateSeparationOfDuties(
      { notRequester: true, notParticipant: true },
      context({
        candidate: { userId: "owner", email: null },
        requester: { userId: "owner", email: null },
      }),
    );

    expect(violations.map((violation) => violation.rule)).toEqual(["notRequester", "notParticipant"]);
  });

  it("does not mistake two unknown people for the same person", () => {
    const violations = evaluateSeparationOfDuties(
      { notRequester: true },
      context({ candidate: { userId: null, email: null }, requester: { userId: "requester", email: null } }),
    );

    expect(violations).toEqual([]);
  });
});

describe("distinctInCase", () => {
  const caseApprovers = [
    { sessionId: "s-legal", flowName: "Legal review", userId: "legal", email: "legal@example.com" },
    { sessionId: "s-finance", flowName: "Finance review", userId: "finance", email: "finance@example.com" },
  ];

  it("refuses someone who decided another contribution to the same case, naming it", () => {
    const violations = evaluateSeparationOfDuties(
      { distinctInCase: true },
      context({ candidate: { userId: "finance", email: null }, caseApprovers }),
    );

    expect(violations).toEqual([
      { rule: "distinctInCase", message: 'The approver cannot also have decided another contribution to this case ("Finance review").' },
    ]);
  });

  it("matches a person by address when they have no account", () => {
    const violations = evaluateSeparationOfDuties(
      { distinctInCase: true },
      context({ candidate: { userId: null, email: "LEGAL@example.com" }, caseApprovers }),
    );

    expect(violations.map((violation) => violation.rule)).toEqual(["distinctInCase"]);
  });

  it("allows someone who decided nothing else in the case", () => {
    expect(evaluateSeparationOfDuties({ distinctInCase: true }, context({ caseApprovers }))).toEqual([]);
  });

  it("is satisfied for a session outside any case, which has no other contributions", () => {
    expect(
      evaluateSeparationOfDuties({ distinctInCase: true }, context({ candidate: { userId: "finance", email: null }, caseApprovers: [] })),
    ).toEqual([]);
  });

  it("does nothing while the rule is off", () => {
    expect(
      evaluateSeparationOfDuties({}, context({ candidate: { userId: "finance", email: null }, caseApprovers })),
    ).toEqual([]);
  });
});
