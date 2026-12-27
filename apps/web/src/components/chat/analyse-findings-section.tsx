import type { AnalyseResult } from "@wayfinder/application";
import { contributionCoverageViews, findingViews } from "./analyse-findings-model";

interface AnalyseFindingsSectionProps {
  result: AnalyseResult;
}

// What holds across the documents (ADR-074). The statement is wording; the
// figures it rests on and the documents it spans sit beside it so it can be
// checked, and the coverage line says what the finding was not able to see.
export function AnalyseFindingsSection({ result }: AnalyseFindingsSectionProps) {
  const views = findingViews(result.findings, result.documents);
  const coverage = contributionCoverageViews(result.contributions);
  if (views.length === 0 && coverage.length === 0) return null;

  return (
    <>
      {coverage.length > 0 && (
        <section data-testid="analyse-contribution-coverage" aria-label="Contributions analysed" className="space-y-2">
          <h3 className="text-[13px] font-semibold text-[#1c1b19]">Contributions analysed</h3>
          <ul className="space-y-1.5">
            {coverage.map((entry) => (
              <li key={entry.slot} className="rounded-[9px] border border-[#e7e3db] bg-white px-3 py-2 text-[12.5px]">
                <span className="font-medium text-[#1c1b19]">{entry.label}</span>
                <span className="ml-2 text-[#666055]">{entry.status}</span>
                <p className="mt-0.5 text-[#4a463d]">{entry.summary}</p>
              </li>
            ))}
          </ul>
        </section>
      )}
      {views.length > 0 && <FindingsList views={views} />}
    </>
  );
}

function FindingsList({ views }: { views: ReturnType<typeof findingViews> }) {
  return (
    <section
      data-testid="analyse-findings"
      aria-label="Findings across documents"
      className="space-y-3"
    >
      <h3 className="text-[13px] font-semibold text-[#1c1b19]">Findings across documents</h3>
      <ul className="space-y-2">
        {views.map((view) => (
          <li key={view.id} className="rounded-[9px] border border-[#e7e3db] bg-white px-3 py-2.5">
            <p className="text-[11px] font-medium uppercase tracking-wide text-[#666055]">
              {view.kindLabel}
            </p>
            <p className="mt-0.5 text-[13px] text-[#1c1b19]">{view.statement}</p>
            <dl className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-[11.5px] text-[#4a463d]">
              {view.basis.map((line) => (
                <div key={line.name} className="flex gap-1">
                  <dt className="text-[#666055]">{line.name}</dt>
                  <dd className="font-medium">{line.value}</dd>
                </div>
              ))}
            </dl>
            {view.contributions.length > 0 && (
              <p className="mt-2 text-[12px] text-[#4a463d]">Drawn from: {view.contributions.join(", ")}</p>
            )}
            {view.documents.length > 0 && (
              <p className="mt-2 text-[12px] text-[#4a463d]">
                Spans: {view.documents.map((document) => document.filename).join(", ")}
              </p>
            )}
            {view.evidence.map((source) => (
              <blockquote
                key={`${source.documentId}-${source.locator}-${source.quote}`}
                className="mt-1.5 border-l-2 border-[#e7e3db] pl-2 text-[12px] italic"
              >
                {source.quote}
              </blockquote>
            ))}
            <p className="mt-2 text-[11px] text-[#666055]">{view.coverage}</p>
          </li>
        ))}
      </ul>
    </section>
  );
}
