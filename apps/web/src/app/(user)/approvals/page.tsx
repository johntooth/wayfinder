import { createServerHelpers } from "@/trpc/server";
import { ApprovalsContent } from "./_content";

export default async function ApprovalsPage({
  searchParams,
}: {
  searchParams: Promise<{ decide?: string }>;
}) {
  // Set when the approver was sent to sign in again for this approval, so the
  // decision they were making is open when they return.
  const { decide } = await searchParams;
  const { trpc, HydrateClient } = await createServerHelpers();
  // The Active tab is what opens, so it is what is prefetched. The history tabs
  // fetch on demand: they are read far less often and cost a wider query.
  void trpc.approval.list.prefetch({ scope: "pending" });
  return (
    <HydrateClient>
      <ApprovalsContent reopenApprovalId={decide ?? null} />
    </HydrateClient>
  );
}
