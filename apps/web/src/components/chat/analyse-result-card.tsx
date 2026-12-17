"use client";

import { useState } from "react";
import { Download, FileSearch } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogCloseButton, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { trpc } from "@/trpc/client";
import { AnalyseEvidenceTable } from "./analyse-evidence-table";
import { AnalyseFindingsSection } from "./analyse-findings-section";
import { reviewCount } from "./analyse-evidence-model";

interface AnalyseResultCardProps {
  sessionId: string;
  nodeId: string;
  stepName: string;
  canCorrect: boolean;
}

const documents = (count: number): string => `${count} document${count === 1 ? "" : "s"} analysed`;

// What an analyse step found (ADR-072), shown under its outcome message: how
// many documents were read and how many verdicts still need a person, with the
// evidence table one click away and downloadable as a workbook.
export function AnalyseResultCard({ sessionId, nodeId, stepName, canCorrect }: AnalyseResultCardProps) {
  const [open, setOpen] = useState(false);
  const resultQuery = trpc.analyse.getResult.useQuery({ sessionId, nodeId });
  const result = resultQuery.data;
  if (resultQuery.isError) return null;

  const waiting = result ? reviewCount(result.documents) : 0;
  const summary = !result
    ? "Loading…"
    : `${documents(result.documents.length)} · ${waiting === 0 ? "nothing needs review" : `${waiting} to review`}`;

  return (
    <div className="my-3 flex justify-center">
      <div
        data-testid="analyse-result-card"
        className="w-full max-w-sm rounded-[10px] border border-[#e7e3db] bg-white p-[12px_14px] shadow-[0_1px_3px_rgba(0,0,0,.06),0_4px_14px_rgba(0,0,0,.05)]"
      >
        <div className="flex items-center gap-3">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-[8px] bg-wf-primary-light text-wf-primary">
            <FileSearch className="h-[18px] w-[18px] stroke-[1.8]" />
          </div>
          <div className="min-w-0 flex-1">
            <p className="truncate text-[13px] font-semibold text-[#1c1b19]">{stepName}</p>
            <p className="truncate text-[11px] text-[#666055]">{summary}</p>
          </div>
          <Button size="sm" variant="secondary" onClick={() => setOpen(true)} disabled={!result}>
            View results
          </Button>
        </div>
        <a
          data-testid="analyse-evidence-download"
          href={`/api/sessions/${sessionId}/analyse/${nodeId}/evidence-table`}
          className="mt-2 inline-flex items-center gap-1.5 text-[12px] font-medium text-wf-primary hover:underline"
        >
          <Download className="h-3.5 w-3.5" /> Download evidence table
        </a>
      </div>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="flex max-h-[90vh] max-w-5xl flex-col">
          <DialogHeader>
            <DialogTitle>{stepName}</DialogTitle>
            <DialogCloseButton />
          </DialogHeader>
          <DialogBody className="min-h-0 flex-1 space-y-5 overflow-y-auto">
            {result && <AnalyseFindingsSection result={result} />}
            {result && <AnalyseEvidenceTable sessionId={sessionId} nodeId={nodeId} result={result} canCorrect={canCorrect} />}
          </DialogBody>
        </DialogContent>
      </Dialog>
    </div>
  );
}
