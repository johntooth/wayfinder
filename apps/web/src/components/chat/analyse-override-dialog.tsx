"use client";

import { useState } from "react";
import { toast } from "sonner";
import { VERDICT_VALUES, type Verdict } from "@wayfinder/domain";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogCloseButton,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { trpc } from "@/trpc/client";
import { verdictLabel, type EvidenceRow } from "./analyse-evidence-model";

interface AnalyseOverrideDialogProps {
  sessionId: string;
  nodeId: string;
  row: EvidenceRow;
  onClose: () => void;
}

// A reviewer's correction of one verdict. The AI's verdict stays on the record
// and is shown beside the new one; the correction is audited.
export function AnalyseOverrideDialog({ sessionId, nodeId, row, onClose }: AnalyseOverrideDialogProps) {
  const [choice, setChoice] = useState<Verdict | null>(row.verdict.verdict);
  const utils = trpc.useUtils();
  const override = trpc.analyse.overrideVerdict.useMutation({
    onSuccess: async () => {
      await utils.analyse.getResult.invalidate({ sessionId, nodeId });
      onClose();
    },
    onError: (error) => toast.error(error.message),
  });

  const unchanged = choice === null || choice === row.verdict.verdict;

  return (
    <Dialog open onOpenChange={(isOpen) => !isOpen && onClose()}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Correct this verdict</DialogTitle>
          <DialogCloseButton />
        </DialogHeader>
        <DialogBody className="space-y-3">
          <div>
            <p className="text-[12px] font-medium text-[#666055]">{row.filename}</p>
            <p className="text-[13px] text-[#1c1b19]">{row.verdict.description}</p>
          </div>
          <dl className="grid grid-cols-2 gap-3 text-[13px]">
            <div>
              <dt className="text-[12px] font-medium text-[#666055]">Current verdict</dt>
              <dd data-testid="override-original">{verdictLabel(row.verdict.verdict)}</dd>
            </div>
            <div>
              <dt className="text-[12px] font-medium text-[#666055]">Corrected verdict</dt>
              <dd>
                <select
                  aria-label="Corrected verdict"
                  value={choice ?? ""}
                  onChange={(event) => setChoice(event.target.value as Verdict)}
                  className="h-9 rounded-[9px] border border-[#e7e3db] bg-white px-2 text-[13px]"
                >
                  {choice === null && <option value="">Choose…</option>}
                  {VERDICT_VALUES.map((verdict) => (
                    <option key={verdict} value={verdict}>
                      {verdictLabel(verdict)}
                    </option>
                  ))}
                </select>
              </dd>
            </div>
          </dl>
          <p className="text-[12px] text-[#666055]">The AI&apos;s original verdict and its passage are kept on the record.</p>
        </DialogBody>
        <DialogFooter>
          <div className="ml-auto flex gap-2">
            <Button type="button" variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button
              type="button"
              disabled={unchanged || override.isPending}
              onClick={() =>
                choice &&
                override.mutate({
                  sessionId,
                  nodeId,
                  recordId: row.recordId,
                  ruleId: row.verdict.ruleId,
                  verdict: choice,
                })
              }
            >
              {override.isPending ? "Saving…" : "Save correction"}
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
