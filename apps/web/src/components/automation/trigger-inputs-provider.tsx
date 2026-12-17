"use client";

import type { ReactNode } from "react";
import { ContributionSlotsContext, TriggerInputsContext } from "@/components/canvas/field-value-selector";
import { trpc } from "@/trpc/client";

// Makes the flow's declared trigger inputs available to every value picker in
// the flow editor (ADR-064 §2), with the contribution slots it declares (ADR-076).
export function TriggerInputsProvider({ flowId, children }: { flowId: string; children: ReactNode }) {
  const triggers = trpc.automation.flowTriggers.useQuery({ flowId }, { retry: false });
  const slots = trpc.handoff.contributionSlots.useQuery({ flowId }, { retry: false });
  return (
    <TriggerInputsContext.Provider value={triggers.data?.triggerInputs ?? []}>
      <ContributionSlotsContext.Provider value={slots.data?.slots ?? []}>{children}</ContributionSlotsContext.Provider>
    </TriggerInputsContext.Provider>
  );
}
