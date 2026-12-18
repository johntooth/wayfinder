"use client";

import { useEffect, useState } from "react";
import { toast } from "sonner";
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

// Which flows may hand off to this one (ADR-075 §2). A flow starts from handoffs
// only when it names the flows it accepts them from.
export function HandoffAcceptanceButton({ flowId }: { flowId: string }) {
  const [open, setOpen] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);
  const utils = trpc.useUtils();
  const acceptance = trpc.handoff.acceptance.useQuery({ flowId }, { enabled: open });
  const save = trpc.handoff.setAcceptance.useMutation({
    onSuccess: async () => {
      toast.success("Handoff sources saved");
      await utils.handoff.acceptance.invalidate({ flowId });
      setOpen(false);
    },
    onError: (error) => toast.error(error.message),
  });

  useEffect(() => {
    if (acceptance.data) setSelected(acceptance.data.sourceFlowIds);
  }, [acceptance.data]);

  const toggle = (sourceFlowId: string) =>
    setSelected((current) =>
      current.includes(sourceFlowId)
        ? current.filter((candidate) => candidate !== sourceFlowId)
        : [...current, sourceFlowId],
    );

  return (
    <>
      <Button size="sm" variant="outline" onClick={() => setOpen(true)}>
        Handoffs
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>Accept handoffs from</DialogTitle>
            <DialogCloseButton />
          </DialogHeader>
          <DialogBody className="space-y-3">
            <p className="text-[13px] text-[#736d5f]">
              Only the flows ticked here can hand work off to this flow. Takes effect when you publish.
            </p>
            {!acceptance.data ? (
              <p className="text-[13px] text-[#736d5f]">Loading…</p>
            ) : acceptance.data.candidates.length === 0 ? (
              <p className="text-[13px] text-[#736d5f]">There are no other published flows you can see.</p>
            ) : (
              <ul className="space-y-1.5">
                {acceptance.data.candidates.map((candidate) => (
                  <li key={candidate.id}>
                    <label className="flex items-center gap-2 text-[13px]">
                      <input
                        type="checkbox"
                        checked={selected.includes(candidate.id)}
                        onChange={() => toggle(candidate.id)}
                      />
                      {candidate.name}
                    </label>
                  </li>
                ))}
              </ul>
            )}
          </DialogBody>
          <DialogFooter>
            <Button variant="outline" size="sm" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button size="sm" disabled={!acceptance.data || save.isPending} onClick={() => save.mutate({ flowId, sourceFlowIds: selected })}>
              Save
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
