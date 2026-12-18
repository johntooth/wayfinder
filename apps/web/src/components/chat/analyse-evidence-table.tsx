"use client";

import { useState } from "react";
import type { AnalyseResult } from "@wayfinder/application";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { AnalyseOverrideDialog } from "./analyse-override-dialog";
import {
  checkLabel,
  correctionNote,
  evidenceRows,
  pageOf,
  reviewCount,
  verdictLabel,
  type EvidenceFilter,
  type EvidenceRow,
} from "./analyse-evidence-model";

const PAGE_SIZE = 20;

interface AnalyseEvidenceTableProps {
  sessionId: string;
  nodeId: string;
  result: AnalyseResult;
  canCorrect: boolean;
}

// Every verdict beside the passage that supports it and whether that passage was
// found in the document (ADR-073), with a filter down to what needs a person's
// eye and a way to correct a verdict.
export function AnalyseEvidenceTable({ sessionId, nodeId, result, canCorrect }: AnalyseEvidenceTableProps) {
  const [filter, setFilter] = useState<EvidenceFilter>("all");
  const [page, setPage] = useState(0);
  const [correcting, setCorrecting] = useState<EvidenceRow | null>(null);

  const rows = evidenceRows(result.documents, filter);
  const visible = pageOf(rows, page, PAGE_SIZE);
  const waiting = reviewCount(result.documents);

  const chooseFilter = (next: EvidenceFilter) => {
    setFilter(next);
    setPage(0);
  };

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2" role="group" aria-label="Show">
        <Button
          type="button"
          size="sm"
          variant={filter === "all" ? "secondary" : "ghost"}
          aria-pressed={filter === "all"}
          onClick={() => chooseFilter("all")}
        >
          All verdicts
        </Button>
        <Button
          type="button"
          size="sm"
          variant={filter === "review" ? "secondary" : "ghost"}
          aria-pressed={filter === "review"}
          onClick={() => chooseFilter("review")}
        >
          Needs review ({waiting})
        </Button>
      </div>

      {rows.length === 0 ? (
        <p className="text-[13px] text-[#666055]">
          {filter === "review" ? "Nothing needs review." : "No verdicts were recorded."}
        </p>
      ) : (
        <Table data-testid="analyse-evidence-table">
          <TableHeader>
            <TableRow>
              <TableHead>Document</TableHead>
              <TableHead>Rule</TableHead>
              <TableHead>Verdict</TableHead>
              <TableHead>Evidence</TableHead>
              {canCorrect && <TableHead />}
            </TableRow>
          </TableHeader>
          <TableBody>
            {visible.items.map((row) => (
              <TableRow key={`${row.recordId}-${row.verdict.ruleId}`}>
                <TableCell className="align-top text-[12.5px]">
                  {row.filename}
                  {row.source && <span className="block text-[11px] text-[#666055]">{row.source}</span>}
                </TableCell>
                <TableCell className="align-top text-[12.5px]">{row.verdict.description}</TableCell>
                <TableCell className="align-top text-[12.5px]">
                  <span className="font-medium">{verdictLabel(row.verdict.verdict)}</span>
                  <span className="block text-[11px] text-[#666055]">{Math.round(row.verdict.confidence * 100)}% confident</span>
                  {row.verdict.needsReview && <span className="block text-[11px] text-[#b45309]">Needs review</span>}
                  {correctionNote(row.verdict) && (
                    <span className="block text-[11px] text-[#666055]">{correctionNote(row.verdict)}</span>
                  )}
                </TableCell>
                <TableCell className="align-top text-[12.5px]">
                  {row.verdict.sourceRef?.quote && (
                    <blockquote className="border-l-2 border-[#e7e3db] pl-2 italic">{row.verdict.sourceRef.quote}</blockquote>
                  )}
                  <span className="block text-[11px] text-[#666055]">
                    {checkLabel(row.verdict.sourceRef?.check)}
                    {row.verdict.sourceRef?.locator ? ` · ${row.verdict.sourceRef.locator}` : ""}
                  </span>
                  {row.verdict.rationale && <span className="mt-1 block text-[11.5px] text-[#4a463d]">{row.verdict.rationale}</span>}
                </TableCell>
                {canCorrect && (
                  <TableCell className="align-top">
                    <Button type="button" size="sm" variant="ghost" onClick={() => setCorrecting(row)}>
                      Correct
                    </Button>
                  </TableCell>
                )}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}

      {visible.pageCount > 1 && (
        <div className="flex items-center justify-between text-[12px] text-[#666055]">
          <Button type="button" size="sm" variant="ghost" disabled={visible.page === 0} onClick={() => setPage(visible.page - 1)}>
            Previous
          </Button>
          <span>
            Page {visible.page + 1} of {visible.pageCount}
          </span>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={visible.page === visible.pageCount - 1}
            onClick={() => setPage(visible.page + 1)}
          >
            Next
          </Button>
        </div>
      )}

      {result.excluded.length > 0 && (
        <div className="rounded-[9px] bg-[#fdf3e3] px-3 py-2 text-[12.5px] text-[#7a4b0c]">
          <p className="font-medium">Not analysed</p>
          <ul className="list-disc pl-4">
            {result.excluded.map((document) => (
              <li key={document.documentId}>
                {document.filename}
                {document.error ? ` — ${document.error}` : ""}
              </li>
            ))}
          </ul>
        </div>
      )}

      {correcting && (
        <AnalyseOverrideDialog sessionId={sessionId} nodeId={nodeId} row={correcting} onClose={() => setCorrecting(null)} />
      )}
    </div>
  );
}
