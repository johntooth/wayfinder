import { createServerHelpers } from "@/trpc/server";
import { DecisionLineageContent } from "./_content";

export default async function DecisionLineagePage({
  params,
}: {
  params: Promise<{ approvalId: string }>;
}) {
  const { approvalId } = await params;
  const { trpc, HydrateClient } = await createServerHelpers();
  void trpc.case.lineage.prefetch({ approvalId });
  return (
    <HydrateClient>
      <DecisionLineageContent approvalId={approvalId} />
    </HydrateClient>
  );
}
