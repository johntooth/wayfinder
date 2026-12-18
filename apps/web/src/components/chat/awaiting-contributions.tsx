"use client";

import { trpc } from "@/trpc/client";
import { awaitingSummary } from "./awaiting-contributions-model";

// Shown on a session another flow's handoff started, while the contributions it
// waits for are still arriving (ADR-076 §3). It renders nothing otherwise.
export function AwaitingContributions({ sessionId }: { sessionId: string }) {
  const status = trpc.handoff.joinStatus.useQuery({ sessionId }, { refetchInterval: 15_000, retry: false });
  const summary = awaitingSummary(status.data);
  if (!summary) return null;

  return (
    <div data-testid="awaiting-contributions" className="shrink-0 border-t border-[#e7e3db] bg-[#faf9f7] px-5 py-3">
      <p className="text-[13px] font-medium text-[#1c1b19]">{summary.message}</p>
      <ul className="mt-1 space-y-0.5">
        {summary.slots.map((slot) => (
          <li key={slot.key} className="text-[12.5px] text-[#666055]">
            {slot.label}
            {slot.required ? "" : " (optional)"} · {slot.state}
          </li>
        ))}
      </ul>
    </div>
  );
}
