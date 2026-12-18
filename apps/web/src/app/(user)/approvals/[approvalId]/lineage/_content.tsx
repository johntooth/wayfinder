"use client";

import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { trpc } from "@/trpc/client";

const Section = ({ title, children }: { title: string; children: React.ReactNode }) => (
  <section className="rounded-[14px] border-[1.5px] border-[#e7e3db] bg-white p-[16px_18px]">
    <h2 className="mb-2 text-[11px] font-semibold uppercase tracking-[0.06em] text-[#666055]">{title}</h2>
    {children}
  </section>
);

const Hash = ({ value }: { value: string | null }) => (
  <code className="break-all font-mono text-[11.5px] text-[#666055]">{value ?? "none"}</code>
);

const Payload = ({ label, value }: { label: string; value: Record<string, unknown> | null }) => (
  <div className="mt-1">
    <span className="text-[12px] font-medium text-[#666055]">{label}</span>
    {value ? (
      <pre className="mt-0.5 max-h-40 overflow-auto rounded-[8px] bg-[#faf8f4] p-2 text-[12px] text-[#1c1b19]">
        {JSON.stringify(value, null, 2)}
      </pre>
    ) : (
      <span className="ml-2 text-[12px] text-[#666055]">Not held.</span>
    )}
  </div>
);

// What fed one decision across the sessions that led to it (ADR-077 §5). A
// session the viewer cannot open shows its outcome and hashes only.
export function DecisionLineageContent({ approvalId }: { approvalId: string }) {
  const lineageQuery = trpc.case.lineage.useQuery({ approvalId });

  if (lineageQuery.isPending) {
    return <p className="container py-6 text-[13px] text-[#666055]">Loading…</p>;
  }

  if (lineageQuery.error || !lineageQuery.data) {
    return (
      <div className="container py-6">
        <p className="text-[14px] font-semibold text-[#1c1b19]">This lineage isn&apos;t available</p>
        <p className="mt-1 text-[13px] text-[#666055]">{lineageQuery.error?.message ?? "It may have been removed."}</p>
        <Link href={`/approvals/${approvalId}`} className="mt-3 inline-block text-[13px] font-medium text-wf-primary">
          Back to the decision
        </Link>
      </div>
    );
  }

  const view = lineageQuery.data;
  const flowNameOf = (sessionId: string): string =>
    view.sessions.find((entry) => entry.session.id === sessionId)?.session.flowName ?? sessionId;

  return (
    <div className="flex h-full flex-col overflow-hidden">
      <header className="flex h-[52px] shrink-0 items-center gap-3 border-b border-[#e7e3db] bg-white px-5">
        <Link
          href={`/approvals/${approvalId}`}
          aria-label="Back to the decision"
          className="flex h-7 w-7 items-center justify-center rounded-[8px] text-[#666055] hover:bg-[#f3ede2] hover:text-[#1c1b19]"
        >
          <ArrowLeft className="h-4 w-4" />
        </Link>
        <h1 className="min-w-0 flex-1 truncate text-[16px] font-bold text-[#1c1b19]">Decision lineage</h1>
        <span className="text-[12px] text-[#666055]">Decided {new Date(view.decidedAt).toLocaleString()}</span>
      </header>

      <div className="flex-1 overflow-auto">
        <div className="container flex flex-col gap-4 py-6" data-testid="decision-lineage">
          <Section title="Sessions">
            <ul className="flex flex-col gap-3">
              {view.sessions.map((entry) => (
                <li key={entry.session.id} data-access={entry.access} className="border-b border-[#f5f3ee] pb-3 last:border-0">
                  <div className="flex flex-wrap items-center gap-2 text-[13px] text-[#1c1b19]">
                    <span className="font-medium">{entry.session.flowName}</span>
                    <span className="text-[#666055]">· {entry.session.outcome}</span>
                    {entry.otherOrganisation && (
                      <span className="text-[12px] text-[#666055]" data-testid="lineage-other-organisation">
                        Another organisation
                      </span>
                    )}
                    {entry.access === "full" ? (
                      <Link href={`/chats/${entry.session.id}`} className="font-medium text-wf-primary">
                        Open the session
                      </Link>
                    ) : (
                      <span className="text-[12px] text-[#666055]">Outcome and hashes only</span>
                    )}
                  </div>
                  {entry.approvals.map((approval) => (
                    <p key={approval.id} className="mt-1 text-[12.5px] text-[#666055]">
                      Approval {approval.decision}
                      {approval.signatureMethod ? `, signed by ${approval.signatureMethod}` : ""}
                    </p>
                  ))}
                  {entry.analyseRuns.map((run) => (
                    <p key={run.id} className="mt-1 text-[12.5px] text-[#666055]">
                      Analysis run{run.model ? ` on ${run.model}` : ""}
                    </p>
                  ))}
                  {entry.documents.map((document) => (
                    <p key={`${document.kind}-${document.sha256}-${document.filename}`} className="mt-1 text-[12.5px] text-[#1c1b19]">
                      {document.filename ?? `A ${document.kind === "upload" ? "document" : "generated document"}`}{" "}
                      <Hash value={document.sha256} />
                    </p>
                  ))}
                </li>
              ))}
            </ul>
          </Section>

          <Section title="Handoffs">
            {view.handoffs.map((handoff) => (
              <div key={handoff.id} className="border-b border-[#f5f3ee] py-2 last:border-0">
                <p className="text-[13px] font-medium text-[#1c1b19]">
                  {flowNameOf(handoff.fromSessionId)} → {flowNameOf(handoff.toSessionId)}
                  {handoff.superseded === true && (
                    <span className="ml-2 text-[12px] font-normal text-[#9a3412]">Replaced after changes were requested</span>
                  )}
                </p>
                <Payload label="Sent" value={handoff.inputs} />
                <Hash value={handoff.inputsSha256} />
                <Payload label="Reported back" value={handoff.result} />
                <Hash value={handoff.resultSha256} />
              </div>
            ))}
          </Section>

          {view.knowledge && (
            <Section title="Knowledge used">
              {view.knowledge.documents.map((document) => (
                <p key={document.id} className="text-[13px] text-[#1c1b19]">
                  {document.filename} <Hash value={document.sha256} />
                </p>
              ))}
              {view.knowledge.chunks.map((chunk) => (
                <p key={`${chunk.chunkId}-${chunk.chunkVersion}`} className="text-[12.5px] text-[#666055]">
                  {chunk.source}, passage {chunk.chunkId.slice(0, 8)} (version {chunk.chunkVersion})
                </p>
              ))}
            </Section>
          )}
        </div>
      </div>
    </div>
  );
}
