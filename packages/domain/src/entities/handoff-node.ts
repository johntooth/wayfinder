import { acceptedSourceFlowIds, type AcceptedHandoffSource } from "./handoff-acceptance";
import { selectUploadsForSteps, type StepMessageStamp, type UploadStamp } from "./analyse-uploads";
import type { HandoffNodeConfig, HandoffTarget } from "./flow-node";

// Whether a target flow's published version accepts handoffs from the source
// (ADR-075 §3). Absent means it accepts none.
export const acceptsHandoffFrom = (
  accepted: readonly AcceptedHandoffSource[] | undefined,
  sourceFlowId: string,
): boolean => acceptedSourceFlowIds(accepted).includes(sourceFlowId);

export interface HandoffAuthoringContext {
  isAdmin: boolean;
  // Holds `flow:handoff`.
  holdsPermission: boolean;
  canEditSource: boolean;
  canDiscoverTarget: boolean;
}

export type HandoffAuthoringDecision = { allowed: true } | { allowed: false; reason: string };

// Who may put a handoff target on a flow (ADR-075 §6). An admin may configure
// any flow; anyone else needs the permission, the source flow, and sight of the
// target so a handoff cannot be used to probe flows they cannot discover.
export const canConfigureHandoff = (context: HandoffAuthoringContext): HandoffAuthoringDecision => {
  if (context.isAdmin) return { allowed: true };
  if (!context.holdsPermission) {
    return { allowed: false, reason: "You do not have permission to hand off between flows." };
  }
  if (!context.canEditSource) {
    return { allowed: false, reason: "You do not have permission to edit this flow." };
  }
  if (!context.canDiscoverTarget) {
    return { allowed: false, reason: "You cannot see the flow this step hands off to." };
  }
  return { allowed: true };
};

export const handoffTargetsOf = (config: Record<string, unknown>): HandoffTarget[] =>
  Array.isArray((config as Partial<HandoffNodeConfig>).targets)
    ? ((config as unknown as HandoffNodeConfig).targets)
    : [];

// Problems an author must fix before the step can run. A half-written step is
// saved as the author types, so this is for publish and run time.
export const validateHandoffNodeConfig = (config: Record<string, unknown>): string[] => {
  const targets = handoffTargetsOf(config);
  if (targets.length === 0) return ["Choose at least one flow to hand off to."];

  const problems: string[] = [];
  targets.forEach((target, index) => {
    const label = `Target ${index + 1}`;
    if (!target.flowId) problems.push(`${label} has no flow chosen.`);
    const mode = target.mode as string;
    if (mode !== "continue" && mode !== "wait") {
      problems.push(`${label} must either continue or wait for a result.`);
    }
    if (mode === "wait" && target.slot) {
      problems.push(`${label} waits for a result, so it cannot also fill a contribution slot.`);
    }
    if (mode === "wait" && targets.findIndex((other) => other.flowId === target.flowId && other.mode === "wait") < index) {
      problems.push(`${label} repeats a flow this step already waits on.`);
    }
    if (!target.assignee?.mode) problems.push(`${label} has no owner chosen.`);
    if (target.assignee?.mode === "named_user" && !target.assignee.userId) {
      problems.push(`${label} names a user to assign but none is chosen.`);
    }
    if (target.carryDocuments === "selected" && (target.carryFromSteps ?? []).length === 0) {
      problems.push(`${label} carries selected documents but no step is chosen.`);
    }
  });
  return problems;
};

// The source session's uploads a target takes along. Reads the same step
// attribution an analyse step does, so "the uploads of step X" means one thing.
export const selectCarriedUploads = <T extends UploadStamp>(
  target: HandoffTarget,
  uploads: readonly T[],
  messages: readonly StepMessageStamp[],
): T[] => {
  if (target.carryDocuments === "all") return [...uploads];
  if (target.carryDocuments !== "selected") return [];
  const steps = target.carryFromSteps ?? [];
  return steps.length === 0 ? [] : selectUploadsForSteps(uploads, messages, steps);
};
