// Who may not approve, as the flow designer decides it (ADR-078 §1). Every rule
// is optional and absent means off, so an approval node authored before the
// setting existed behaves exactly as it did.
//
// The rule set is an open record rather than a closed enumeration of callers, so
// a rule added later (a case rule, ADR-078 §1) widens `SeparationOfDutiesConfig`
// and `evaluateSeparationOfDuties` without any caller changing.
export interface SeparationOfDutiesConfig {
  // The approver is not the person who raised this approval.
  notRequester?: boolean;
  // The approver is neither the session's owner nor one of its participants.
  notParticipant?: boolean;
  // The approver is not the approver at any of these earlier approval nodes of
  // the same flow, in this session.
  distinctFromNodes?: string[];
  // The approver is not the approver of any other contribution to the same case
  // (ADR-076, ADR-078 §1). A session outside any case has no other contributions.
  distinctInCase?: boolean;
}

export type SeparationRule = keyof SeparationOfDutiesConfig;

export interface SeparationIdentity {
  userId: string | null;
  email: string | null;
}

export interface EarlierApprover extends SeparationIdentity {
  nodeId: string;
  nodeName: string;
}

// Someone who decided an approval in another session of the same case.
export interface CaseApprover extends SeparationIdentity {
  sessionId: string;
  flowName: string;
}

// Everything the rules compare against, gathered by the caller so this stays a
// pure function of its inputs.
export interface SeparationContext {
  candidate: SeparationIdentity;
  requester: SeparationIdentity;
  // The owner and every participant of the session.
  participants: SeparationIdentity[];
  earlierApprovers: EarlierApprover[];
  // Who decided approvals in the case's other sessions; empty outside a case.
  caseApprovers: CaseApprover[];
}

export interface SeparationViolation {
  rule: SeparationRule;
  message: string;
}

export const activeSeparationRules = (config: SeparationOfDutiesConfig | null): SeparationRule[] => {
  if (!config) return [];
  const rules: SeparationRule[] = [];
  if (config.notRequester) rules.push("notRequester");
  if (config.notParticipant) rules.push("notParticipant");
  if ((config.distinctFromNodes ?? []).length > 0) rules.push("distinctFromNodes");
  if (config.distinctInCase) rules.push("distinctInCase");
  return rules;
};

// Two identities are one person when they share an account or, for someone
// assigned by address before they have an account, an email address. A missing
// identity is never the same as another missing one.
const samePerson = (first: SeparationIdentity, second: SeparationIdentity): boolean => {
  if (first.userId !== null && first.userId === second.userId) return true;
  if (first.email === null || second.email === null) return false;
  return first.email.toLowerCase() === second.email.toLowerCase();
};

export const evaluateSeparationOfDuties = (
  config: SeparationOfDutiesConfig | null,
  context: SeparationContext,
): SeparationViolation[] => {
  const violations: SeparationViolation[] = [];
  const active = activeSeparationRules(config);

  if (active.includes("notRequester") && samePerson(context.candidate, context.requester)) {
    violations.push({
      rule: "notRequester",
      message: "The approver cannot be the person who raised this approval.",
    });
  }

  if (active.includes("notParticipant") && context.participants.some((person) => samePerson(context.candidate, person))) {
    violations.push({
      rule: "notParticipant",
      message: "The approver cannot be the owner of, or a participant in, this session.",
    });
  }

  if (active.includes("distinctFromNodes")) {
    const named = new Set(config?.distinctFromNodes ?? []);
    const clash = context.earlierApprovers.find(
      (earlier) => named.has(earlier.nodeId) && samePerson(context.candidate, earlier),
    );
    if (clash) {
      violations.push({
        rule: "distinctFromNodes",
        message: `The approver cannot also be the approver of "${clash.nodeName}".`,
      });
    }
  }

  if (active.includes("distinctInCase")) {
    const clash = context.caseApprovers.find((other) => samePerson(context.candidate, other));
    if (clash) {
      violations.push({
        rule: "distinctInCase",
        message: `The approver cannot also have decided another contribution to this case ("${clash.flowName}").`,
      });
    }
  }

  return violations;
};
