"use client";

import { useEffect, useRef, useState } from "react";
import { Plus, X } from "lucide-react";
import type { PriorStepField, TriggerInput } from "@wayfinder/domain";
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
import { FieldProblemText, revealFirstProblem } from "@/components/ui/field-problem";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { trpc } from "@/trpc/client";
import { FieldValueSelector } from "./field-value-selector";
import {
  ASSIGNEE_OPTIONS,
  CARRY_OPTIONS,
  assigneeFromChoice,
  candidateLabel,
  crossOrganisationWarning,
  emptyTargetForm,
  handoffConfigFromForm,
  handoffFormFromConfig,
  joinOptions,
  setCarryChoice,
  setTargetFlow,
  toggleCarryStep,
  type CarryDocumentsChoice,
  type HandoffForm,
  type HandoffTargetForm,
  type JoinChoice,
  type TargetCandidate,
} from "./handoff-step-model";
import { PersonPicker } from "./person-picker";

const SELECT_CLASS =
  "flex h-9 w-full rounded-[9px] border border-[#e7e3db] bg-[#faf9f7] px-3 py-1.5 text-[13px] text-[#1c1b19] focus:border-wf-primary focus:bg-white focus:outline-hidden";

export interface HandoffDocumentStepOption {
  nodeId: string;
  stepLabel: string;
}

export interface HandoffStepModalProps {
  open: boolean;
  flowId: string;
  // The steps whose uploads a target can take along, other than this one.
  documentSteps: HandoffDocumentStepOption[];
  initialName: string;
  initialConfig: Record<string, unknown>;
  priorStepFields: PriorStepField[];
  isSaving: boolean;
  onSave: (name: string, config: Record<string, unknown>) => void;
  onDelete?: () => void;
  onClose: () => void;
}

interface TargetRowProps {
  index: number;
  target: HandoffTargetForm;
  candidates: TargetCandidate[];
  priorStepFields: PriorStepField[];
  documentSteps: HandoffDocumentStepOption[];
  assigneeName: string | null;
  onChange: (next: HandoffTargetForm) => void;
  onAssigneeNamed: (userId: string, name: string) => void;
  onRemove: () => void;
}

function TargetRow({
  index,
  target,
  candidates,
  priorStepFields,
  documentSteps,
  assigneeName,
  onChange,
  onAssigneeNamed,
  onRemove,
}: TargetRowProps) {
  const inputs = trpc.handoff.targetInputs.useQuery({ flowId: target.flowId }, { enabled: Boolean(target.flowId) });
  const declared: TriggerInput[] = inputs.data ?? [];
  const slots = trpc.handoff.targetSlots.useQuery({ flowId: target.flowId }, { enabled: Boolean(target.flowId) });
  const chosen = candidates.find((candidate) => candidate.id === target.flowId);
  const rowId = `handoff-target-${index}`;

  return (
    <div className="space-y-3 rounded-[9px] border border-[#e7e3db] p-3" data-testid={rowId}>
      <div className="flex items-end gap-2">
        <div className="min-w-0 flex-1 space-y-1">
          <Label htmlFor={`${rowId}-flow`}>Flow to start</Label>
          <select
            id={`${rowId}-flow`}
            className={SELECT_CLASS}
            value={target.flowId}
            onChange={(event) => onChange(setTargetFlow(target, event.target.value, declared))}
          >
            <option value="">Choose a flow…</option>
            {candidates.map((candidate) => (
              <option key={candidate.id} value={candidate.id}>
                {candidateLabel(candidate)}
              </option>
            ))}
          </select>
        </div>
        <button
          type="button"
          aria-label={`Remove target ${index + 1}`}
          onClick={onRemove}
          className="rounded-md p-2 text-[#666055] hover:bg-[#f1efe9]"
        >
          <X size={14} />
        </button>
      </div>

      {chosen && !chosen.acceptsThisFlow && (
        <p className="text-[12px] text-[#9a3412]">
          {chosen.name} does not accept handoffs from this flow yet. Add this flow in its Handoffs setting, then
          publish it, or the handoff will be refused.
        </p>
      )}

      {crossOrganisationWarning(chosen, target.assignee) && (
        <p className="text-[12px] text-[#9a3412]">{crossOrganisationWarning(chosen, target.assignee)}</p>
      )}

      {target.flowId && inputs.isSuccess && declared.length > 0 && (
        <fieldset className="space-y-2">
          <legend className="text-[13px] font-medium text-[#1c1b19]">What to send</legend>
          {declared.map((input) => (
            <div key={input.key} className="space-y-1">
              <Label>
                {input.label}
                {input.required ? " (required)" : ""}
              </Label>
              <FieldValueSelector
                value={target.inputMapping[input.key] ?? { kind: "none" }}
                priorStepFields={priorStepFields}
                onChange={(source) =>
                  onChange({ ...target, inputMapping: { ...target.inputMapping, [input.key]: source } })
                }
              />
            </div>
          ))}
        </fieldset>
      )}

      <div className="space-y-1">
        <Label htmlFor={`${rowId}-join`}>After it starts</Label>
        <select
          id={`${rowId}-join`}
          className={SELECT_CLASS}
          value={target.join}
          onChange={(event) => onChange({ ...target, join: event.target.value as JoinChoice })}
        >
          {joinOptions(slots.data ?? [], target.join).map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
        {target.join === "wait" && (
          <p className="text-[12px] text-[#736d5f]">
            This step pauses until the new session finishes, then carries on with how it ended.
          </p>
        )}
      </div>

      <div className="space-y-1">
        <Label htmlFor={`${rowId}-documents`}>Documents to send along</Label>
        <select
          id={`${rowId}-documents`}
          className={SELECT_CLASS}
          value={target.carryDocuments}
          onChange={(event) => onChange(setCarryChoice(target, event.target.value as CarryDocumentsChoice))}
        >
          {CARRY_OPTIONS.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
        {target.carryDocuments === "selected" && (
          <fieldset className="space-y-1">
            <legend className="sr-only">Steps whose uploads are sent</legend>
            {documentSteps.map((step) => (
              <label key={step.nodeId} className="flex items-center gap-2 text-[13px] text-[#1c1b19]">
                <input
                  type="checkbox"
                  checked={target.carryFromSteps.includes(step.nodeId)}
                  onChange={() => onChange(toggleCarryStep(target, step.nodeId))}
                />
                {step.stepLabel}
              </label>
            ))}
          </fieldset>
        )}
        <p className="text-[12px] text-[#736d5f]">
          Each document is copied, so the new owner can read it without access to this session.
        </p>
      </div>

      <div className="space-y-1">
        <Label htmlFor={`${rowId}-assignee`}>Who owns the new session</Label>
        <select
          id={`${rowId}-assignee`}
          className={SELECT_CLASS}
          value={target.assignee.mode}
          onChange={(event) =>
            onChange({
              ...target,
              assignee: assigneeFromChoice(event.target.value as HandoffTargetForm["assignee"]["mode"], target.assignee),
            })
          }
        >
          {ASSIGNEE_OPTIONS.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
        {target.assignee.mode === "dynamic" && (
          <Input
            aria-label="Position"
            value={target.assignee.roleHint ?? ""}
            placeholder="e.g. Director of Finance"
            onChange={(event) => onChange({ ...target, assignee: { mode: "dynamic", roleHint: event.target.value } })}
          />
        )}
        {target.assignee.mode === "named_user" && (
          <div className="space-y-1">
            {target.assignee.userId && (
              <p className="text-[13px] text-[#1c1b19]">
                Owner: <span className="font-medium">{assigneeName ?? "the person chosen earlier"}</span>
              </p>
            )}
            <PersonPicker
              id={`${rowId}-person`}
              label={target.assignee.userId ? "Change owner" : "Owner"}
              onPick={(person) => {
                if (!person.userId) return;
                onChange({ ...target, assignee: { mode: "named_user", userId: person.userId } });
                onAssigneeNamed(person.userId, person.displayName ?? person.email);
              }}
            />
            <p className="text-[12px] text-[#736d5f]">Only people with a Wayfinder account can own a session.</p>
          </div>
        )}
        <p className="text-[12px] text-[#736d5f]">
          Whoever owns it sees it in their sessions. Starting it does not give anyone else access.
        </p>
      </div>
    </div>
  );
}

// The editor for a handoff step (ADR-075): the flows it starts, what it sends
// each, and who owns what it starts. This step carries on without waiting.
export function HandoffStepModal({
  open,
  flowId,
  documentSteps,
  initialName,
  initialConfig,
  priorStepFields,
  isSaving,
  onSave,
  onDelete,
  onClose,
}: HandoffStepModalProps) {
  const [name, setName] = useState(initialName);
  const [form, setForm] = useState<HandoffForm>(() => handoffFormFromConfig(initialConfig));
  const [assigneeNames, setAssigneeNames] = useState<Record<string, string>>({});
  const [showProblems, setShowProblems] = useState(false);
  const wasOpenRef = useRef(false);
  const formRef = useRef<HTMLDivElement>(null);
  const candidates = trpc.handoff.candidateTargets.useQuery({ flowId }, { enabled: open });

  // Seed only on the open transition so a canvas refresh while the editor is
  // open cannot wipe the author's edits.
  useEffect(() => {
    if (open && !wasOpenRef.current) {
      setName(initialName);
      setForm(handoffFormFromConfig(initialConfig));
      setShowProblems(false);
    }
    wasOpenRef.current = open;
  }, [open, initialName, initialConfig]);

  const built = handoffConfigFromForm(form);
  const updateTarget = (index: number, next: HandoffTargetForm) =>
    setForm((current) => ({
      targets: current.targets.map((target, position) => (position === index ? next : target)),
    }));
  const removeTarget = (index: number) =>
    setForm((current) => {
      const remaining = current.targets.filter((_, position) => position !== index);
      return { targets: remaining.length > 0 ? remaining : [emptyTargetForm()] };
    });

  const handleSave = () => {
    if (built.problems.length > 0) {
      setShowProblems(true);
      revealFirstProblem(formRef.current);
      return;
    }
    onSave(name, built.config as unknown as Record<string, unknown>);
  };

  return (
    <Dialog open={open} onOpenChange={(isOpen) => !isOpen && onClose()}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>Handoff step</DialogTitle>
          <DialogCloseButton />
        </DialogHeader>
        <DialogBody className="max-h-[70vh] space-y-4 overflow-y-auto">
          <div className="space-y-1">
            <Label htmlFor="handoff-step-name">Step name</Label>
            <Input id="handoff-step-name" value={name} onChange={(event) => setName(event.target.value)} />
          </div>
          <div ref={formRef} className="space-y-3">
            {showProblems && <FieldProblemText id="handoff-problems" messages={built.problems} />}
            {candidates.isError && (
              <p className="text-[13px] text-[#9a3412]">{candidates.error.message}</p>
            )}
            {form.targets.map((target, index) => (
              <TargetRow
                key={index}
                index={index}
                target={target}
                candidates={candidates.data ?? []}
                priorStepFields={priorStepFields}
                documentSteps={documentSteps}
                assigneeName={
                  target.assignee.mode === "named_user" ? (assigneeNames[target.assignee.userId] ?? null) : null
                }
                onChange={(next) => updateTarget(index, next)}
                onAssigneeNamed={(userId, personName) =>
                  setAssigneeNames((current) => ({ ...current, [userId]: personName }))
                }
                onRemove={() => removeTarget(index)}
              />
            ))}
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => setForm((current) => ({ targets: [...current.targets, emptyTargetForm()] }))}
            >
              <Plus size={14} /> Add another flow
            </Button>
          </div>
        </DialogBody>
        <DialogFooter>
          {onDelete && (
            <Button type="button" variant="ghost" onClick={onDelete}>
              Delete step
            </Button>
          )}
          <div className="ml-auto flex gap-2">
            <Button type="button" variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button type="button" onClick={handleSave} disabled={isSaving}>
              {isSaving ? "Saving…" : "Save"}
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
