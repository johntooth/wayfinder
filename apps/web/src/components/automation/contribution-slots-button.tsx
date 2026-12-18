"use client";

import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Plus, X } from "lucide-react";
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
import { Input } from "@/components/ui/input";
import { trpc } from "@/trpc/client";
import {
  addSlotField,
  emptySlotForm,
  setSlotDeadline,
  slotFormsFromSlots,
  slotsFromForms,
  type DeadlineUnit,
  toggleSlotSource,
  type SlotForm,
} from "./contribution-slots-model";

const SELECT_CLASS =
  "flex h-9 rounded-[9px] border border-[#e7e3db] bg-[#faf9f7] px-3 py-1.5 text-[13px] text-[#1c1b19] focus:border-wf-primary focus:bg-white focus:outline-hidden";

// The slots other flows fill when they hand off to this one (ADR-076 §1). A flow
// with slots holds each handoff-started session until its required slots report.
export function ContributionSlotsButton({ flowId }: { flowId: string }) {
  const [open, setOpen] = useState(false);
  const [forms, setForms] = useState<SlotForm[]>([]);
  const utils = trpc.useUtils();
  const declared = trpc.handoff.contributionSlots.useQuery({ flowId }, { enabled: open });
  const save = trpc.handoff.setContributionSlots.useMutation({
    onSuccess: async () => {
      toast.success("Contribution slots saved");
      await utils.handoff.contributionSlots.invalidate({ flowId });
      setOpen(false);
    },
    onError: (error) => toast.error(error.message),
  });

  useEffect(() => {
    if (declared.data) setForms(slotFormsFromSlots(declared.data.slots));
  }, [declared.data]);

  const update = (index: number, next: SlotForm) =>
    setForms((current) => current.map((form, position) => (position === index ? next : form)));

  return (
    <>
      <Button size="sm" variant="outline" onClick={() => setOpen(true)}>
        Contributions
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-2xl">
          <DialogHeader>
            <DialogTitle>Contribution slots</DialogTitle>
            <DialogCloseButton />
          </DialogHeader>
          <DialogBody className="space-y-3">
            <p className="text-[13px] text-[#736d5f]">
              Other flows fill these slots when they hand off to this one. A session started this way waits at its
              first step until every required slot has reported. Takes effect when you publish.
            </p>
            {!declared.data ? (
              <p className="text-[13px] text-[#736d5f]">Loading…</p>
            ) : (
              forms.map((form, index) => (
                <div key={index} className="space-y-2 rounded-[9px] border border-[#e7e3db] p-3">
                  <div className="flex items-center gap-2">
                    <Input
                      aria-label={`Slot ${index + 1} label`}
                      placeholder="Legal review"
                      value={form.label}
                      onChange={(event) => update(index, { ...form, label: event.target.value })}
                    />
                    <label className="flex shrink-0 items-center gap-1.5 text-[13px]">
                      <input
                        type="checkbox"
                        checked={form.required}
                        onChange={() => update(index, { ...form, required: !form.required })}
                      />
                      Required
                    </label>
                    <button
                      type="button"
                      aria-label={`Remove slot ${index + 1}`}
                      onClick={() => setForms((current) => current.filter((_, position) => position !== index))}
                      className="rounded-md p-2 text-[#666055] hover:bg-[#f1efe9]"
                    >
                      <X size={14} />
                    </button>
                  </div>
                  <fieldset className="space-y-1">
                    <legend className="text-[12px] font-medium text-[#1c1b19]">Filled by</legend>
                    {declared.data.candidates.length === 0 && (
                      <p className="text-[12px] text-[#736d5f]">There are no other published flows you can see.</p>
                    )}
                    {declared.data.candidates.map((candidate) => (
                      <label key={candidate.id} className="flex items-center gap-2 text-[13px]">
                        <input
                          type="checkbox"
                          checked={form.sourceFlowIds.includes(candidate.id)}
                          onChange={() => update(index, toggleSlotSource(form, candidate.id))}
                        />
                        {candidate.name}
                      </label>
                    ))}
                  </fieldset>
                  <div className="space-y-1">
                    <label className="flex items-center gap-2 text-[13px]">
                      <input
                        type="checkbox"
                        checked={form.deadline !== null}
                        onChange={(event) => update(index, setSlotDeadline(form, event.target.checked))}
                      />
                      Stop waiting for it after a set time
                    </label>
                    {form.deadline && (
                      <div className="flex items-center gap-2">
                        <Input
                          aria-label={`Slot ${index + 1} wait`}
                          className="w-20"
                          inputMode="numeric"
                          value={form.deadline.amount}
                          onChange={(event) =>
                            update(index, { ...form, deadline: { ...form.deadline!, amount: event.target.value } })
                          }
                        />
                        <select
                          aria-label={`Slot ${index + 1} wait unit`}
                          className={SELECT_CLASS}
                          value={form.deadline.unit}
                          onChange={(event) =>
                            update(index, {
                              ...form,
                              deadline: { ...form.deadline!, unit: event.target.value as DeadlineUnit },
                            })
                          }
                        >
                          <option value="m">minutes</option>
                          <option value="h">hours</option>
                          <option value="d">days</option>
                          <option value="w">weeks</option>
                        </select>
                        <select
                          aria-label={`Slot ${index + 1} wait starts`}
                          className={SELECT_CLASS}
                          value={form.deadline.anchor}
                          onChange={(event) =>
                            update(index, {
                              ...form,
                              deadline: { ...form.deadline!, anchor: event.target.value as "flow_started" | "node_reached" },
                            })
                          }
                        >
                          <option value="node_reached">after it begins waiting</option>
                          <option value="flow_started">after the session started</option>
                        </select>
                      </div>
                    )}
                    {form.deadline && (
                      <p className="text-[12px] text-[#736d5f]">
                        When time runs out the session carries on and the slot reads as missing, which a branch rule
                        can route on.
                      </p>
                    )}
                  </div>
                  <fieldset className="space-y-1">
                    <legend className="text-[12px] font-medium text-[#1c1b19]">What it carries</legend>
                    {form.fields.map((field, fieldIndex) => (
                      <div key={fieldIndex} className="flex items-center gap-2">
                        <Input
                          aria-label={`Slot ${index + 1} field ${fieldIndex + 1}`}
                          value={field.label}
                          onChange={(event) =>
                            update(index, {
                              ...form,
                              fields: form.fields.map((candidate, position) =>
                                position === fieldIndex ? { ...candidate, label: event.target.value } : candidate,
                              ),
                            })
                          }
                        />
                        <button
                          type="button"
                          aria-label={`Remove field ${fieldIndex + 1} of slot ${index + 1}`}
                          onClick={() =>
                            update(index, {
                              ...form,
                              fields: form.fields.filter((_, position) => position !== fieldIndex),
                            })
                          }
                          className="rounded-md p-2 text-[#666055] hover:bg-[#f1efe9]"
                        >
                          <X size={14} />
                        </button>
                      </div>
                    ))}
                    <Button size="sm" variant="outline" onClick={() => update(index, addSlotField(form))}>
                      <Plus size={14} /> Add field
                    </Button>
                  </fieldset>
                </div>
              ))
            )}
            {declared.data && (
              <Button size="sm" variant="outline" onClick={() => setForms((current) => [...current, emptySlotForm()])}>
                <Plus size={14} /> Add slot
              </Button>
            )}
          </DialogBody>
          <DialogFooter>
            <Button variant="outline" size="sm" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button
              size="sm"
              disabled={!declared.data || save.isPending}
              onClick={() => save.mutate({ flowId, slots: slotsFromForms(forms) })}
            >
              Save
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
