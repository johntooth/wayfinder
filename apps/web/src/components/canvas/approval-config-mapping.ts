import {
  recentSignInWindowOf,
  separationOfDutiesOf,
  type ApprovalNodeConfig,
  type ApprovalSubject,
  type ChangesRequestedTarget,
  type SeparationOfDutiesConfig,
} from "@wayfinder/domain";
import {
  decodeApprovalSubject,
  decodeChangesRequestedTarget,
  encodeApprovalSubject,
  encodeChangesRequestedTarget,
} from "./approval-node-config";
import type { NodeConfigValues } from "./node-config-values";

// The approval node's persisted config, read from and written to the modal's
// form values. Each of the three new fields is written only when the author
// chose something other than the default, so an untouched node stores nothing
// new and keeps behaving exactly as it did.

const separationFromValues = (values: NodeConfigValues): SeparationOfDutiesConfig | null => {
  const rules: SeparationOfDutiesConfig = {
    ...(values.separationNotRequester ? { notRequester: true } : {}),
    ...(values.separationNotParticipant ? { notParticipant: true } : {}),
    ...(values.separationDistinctFromNodeIds.length > 0
      ? { distinctFromNodes: values.separationDistinctFromNodeIds }
      : {}),
    ...(values.separationDistinctInCase ? { distinctInCase: true } : {}),
  };
  return Object.keys(rules).length > 0 ? rules : null;
};

// Typed text, so anything that is not a whole number of minutes is dropped
// rather than stored as a window nobody can satisfy.
const recentSignInFromValues = (values: NodeConfigValues): number | null => {
  const typed = values.requireRecentSignInMinutes.trim();
  if (!/^\d+$/.test(typed)) return null;
  const minutes = Number(typed);
  return minutes > 0 ? minutes : null;
};

export const approvalConfigFromValues = (values: NodeConfigValues): Record<string, unknown> => {
  const approvalSubject = decodeApprovalSubject({
    kind: values.approvalSubjectKind,
    nodeId: values.approvalSubjectNodeId,
    instruction: values.approvalSubjectInstruction,
  });
  const changesRequestedTarget = decodeChangesRequestedTarget(values.changesRequestedTargetNodeId);

  const separationOfDuties = separationFromValues(values);
  const requireRecentSignIn = recentSignInFromValues(values);

  return {
    approverSource: values.approverSource,
    roleHint: values.roleHint,
    instructions: values.approvalInstructions,
    ...(approvalSubject ? { approvalSubject } : {}),
    ...(values.signatureFieldKey ? { signatureFieldKey: values.signatureFieldKey } : {}),
    ...(changesRequestedTarget ? { changesRequestedTarget } : {}),
    // Written only when refused. Absent means allowed at runtime, so storing
    // `true` would be storing the default — and a node that never opened this
    // modal would then differ from one that did.
    ...(values.allowOffSystemApproval ? {} : { allowOffSystemApproval: false }),
    // Written only when on: absent means off, and forced on at runtime under
    // the certificate method whatever is stored (ADR-067 §1).
    ...(values.convertToPdfOnSigning ? { convertToPdfOnSigning: true } : {}),
    // Written only when a rule is on: absent means every rule is off.
    ...(separationOfDuties ? { separationOfDuties } : {}),
    // Written only when a window is set: absent means no sign-in age is required.
    ...(requireRecentSignIn ? { requireRecentSignIn } : {}),
    notifyOnComplete: values.notifyOnComplete,
  };
};

export const approvalValuesFromConfig = (
  config: Record<string, unknown>,
): Pick<
  NodeConfigValues,
  | "approvalSubjectKind"
  | "approvalSubjectNodeId"
  | "approvalSubjectInstruction"
  | "signatureFieldKey"
  | "changesRequestedTargetNodeId"
  | "allowOffSystemApproval"
  | "convertToPdfOnSigning"
  | "separationNotRequester"
  | "separationNotParticipant"
  | "separationDistinctFromNodeIds"
  | "separationDistinctInCase"
  | "requireRecentSignInMinutes"
> => {
  const subject = encodeApprovalSubject(config.approvalSubject as ApprovalSubject | undefined);
  const separation = separationOfDutiesOf(config as unknown as ApprovalNodeConfig);
  return {
    approvalSubjectKind: subject.kind,
    approvalSubjectNodeId: subject.nodeId,
    approvalSubjectInstruction: subject.instruction,
    signatureFieldKey: (config.signatureFieldKey as string | null) ?? "",
    changesRequestedTargetNodeId: encodeChangesRequestedTarget(
      config.changesRequestedTarget as ChangesRequestedTarget | undefined,
    ),
    // Mirrors `offSystemApprovalAllowed` in the domain: anything but an explicit
    // `false` is allowed, so the box opens checked on a node authored before the
    // setting existed.
    allowOffSystemApproval: config.allowOffSystemApproval !== false,
    convertToPdfOnSigning: config.convertToPdfOnSigning === true,
    separationNotRequester: separation?.notRequester === true,
    separationNotParticipant: separation?.notParticipant === true,
    separationDistinctFromNodeIds: separation?.distinctFromNodes ?? [],
    separationDistinctInCase: separation?.distinctInCase === true,
    requireRecentSignInMinutes: String(recentSignInWindowOf(config as unknown as ApprovalNodeConfig) ?? ""),
  };
};
