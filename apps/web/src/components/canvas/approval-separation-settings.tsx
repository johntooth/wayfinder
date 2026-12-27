"use client";

import { earlierApprovalSteps, type PriorStep } from "./approval-node-config";
import type { NodeConfigValues } from "./node-config-values";

interface ApprovalSeparationSettingsProps {
  values: NodeConfigValues;
  set: <K extends keyof NodeConfigValues>(key: K, value: NodeConfigValues[K]) => void;
  priorSteps: PriorStep[];
}

// Who may not approve this step (ADR-078 §1). Every rule is off until the author
// switches it on, so a step authored before the setting existed is unchanged.
export function ApprovalSeparationSettings({
  values,
  set,
  priorSteps,
}: ApprovalSeparationSettingsProps) {
  const earlier = earlierApprovalSteps(priorSteps);
  const toggleEarlier = (nodeId: string) =>
    set(
      "separationDistinctFromNodeIds",
      values.separationDistinctFromNodeIds.includes(nodeId)
        ? values.separationDistinctFromNodeIds.filter((id) => id !== nodeId)
        : [...values.separationDistinctFromNodeIds, nodeId],
    );

  return (
    <fieldset className="space-y-2" data-approval-separation>
      <legend className="text-[13px] font-medium text-[#1c1b19]">Who may not approve</legend>
      <label className="flex items-center gap-2 text-[13px] text-[#1c1b19]">
        <input
          type="checkbox"
          checked={values.separationNotRequester}
          onChange={(event) => set("separationNotRequester", event.target.checked)}
        />
        The person who raised the approval
      </label>
      <label className="flex items-center gap-2 text-[13px] text-[#1c1b19]">
        <input
          type="checkbox"
          checked={values.separationNotParticipant}
          onChange={(event) => set("separationNotParticipant", event.target.checked)}
        />
        The session&apos;s owner or any participant
      </label>
      {earlier.length > 0 && (
        <div className="space-y-1">
          <p className="text-[12px] text-[#666055]">Whoever approved these earlier steps:</p>
          {earlier.map((step) => (
            <label key={step.nodeId} className="flex items-center gap-2 text-[13px] text-[#1c1b19]">
              <input
                type="checkbox"
                checked={values.separationDistinctFromNodeIds.includes(step.nodeId)}
                onChange={() => toggleEarlier(step.nodeId)}
              />
              {step.stepLabel}
            </label>
          ))}
        </div>
      )}
      <p className="text-[12px] text-[#666055]">
        Checked when an approver is chosen and again when they decide. A small pool of approvers can
        leave a flow with nobody allowed to approve. Test runs skip these rules.
      </p>
    </fieldset>
  );
}
