"use client";

import { useContext, useEffect, useRef, useState } from "react";
import { Plus, X } from "lucide-react";
import type { AnalyseNodeConfig, RuleSeverity } from "@wayfinder/domain";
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
import { Textarea } from "@/components/ui/textarea";
import { ExtractionFieldEditor } from "@/components/extraction/extraction-field-editor";
import { AnalyseFindingsSettings } from "./analyse-findings-settings";
import {
  analyseConfigFromForm,
  analyseFormFromConfig,
  contributionChoices,
  emptyRuleRow,
  toggleContribution,
  type AnalyseForm,
  type AnalyseRuleRow,
  type ContributionRow,
} from "./analyse-step-model";
import { ContributionSlotsContext } from "./field-value-selector";

export interface AnalyseDocumentStepOption {
  nodeId: string;
  stepLabel: string;
}

export interface AnalyseStepModalProps {
  open: boolean;
  initialName: string;
  initialConfig: Record<string, unknown>;
  // The steps whose uploads can be analysed, other than this one.
  documentSteps: AnalyseDocumentStepOption[];
  isSaving: boolean;
  onSave: (name: string, config: Record<string, unknown>) => void;
  onDelete?: () => void;
  onClose: () => void;
}

const SEVERITIES: { value: RuleSeverity; label: string }[] = [
  { value: "low", label: "Low" },
  { value: "medium", label: "Medium" },
  { value: "high", label: "High" },
];

// The editor for an analyse step (ADR-072): which uploads to read, what to pull
// from each, the rules to judge them against, and when a verdict is listed for
// review. Kept apart from NodeConfigModal, whose form state is shaped around
// conversational steps.
export function AnalyseStepModal({
  open,
  initialName,
  initialConfig,
  documentSteps,
  isSaving,
  onSave,
  onDelete,
  onClose,
}: AnalyseStepModalProps) {
  const [name, setName] = useState(initialName);
  const [form, setForm] = useState<AnalyseForm>(() =>
    analyseFormFromConfig(initialConfig as AnalyseNodeConfig),
  );
  const [showProblems, setShowProblems] = useState(false);
  const wasOpenRef = useRef(false);
  const formRef = useRef<HTMLDivElement>(null);

  // Seed only on the open transition so a canvas refresh while the editor is
  // open cannot wipe the author's edits.
  useEffect(() => {
    if (open && !wasOpenRef.current) {
      setName(initialName);
      setForm(analyseFormFromConfig(initialConfig as AnalyseNodeConfig));
      setShowProblems(false);
    }
    wasOpenRef.current = open;
  }, [open, initialName, initialConfig]);

  const built = analyseConfigFromForm(form);
  const set = <K extends keyof AnalyseForm>(key: K, value: AnalyseForm[K]) =>
    setForm((current) => ({ ...current, [key]: value }));

  const updateRule = (index: number, patch: Partial<AnalyseRuleRow>) =>
    set(
      "rules",
      form.rules.map((rule, position) => (position === index ? { ...rule, ...patch } : rule)),
    );

  const removeRule = (index: number) => {
    const remaining = form.rules.filter((_, position) => position !== index);
    set("rules", remaining.length > 0 ? remaining : [emptyRuleRow()]);
  };

  const contributionSlots = useContext(ContributionSlotsContext);
  const choices = contributionChoices(contributionSlots, form.contributions);

  const updateContribution = (slot: string, patch: Partial<ContributionRow>) =>
    set(
      "contributions",
      form.contributions.map((row) => (row.slot === slot ? { ...row, ...patch } : row)),
    );

  const toggleDocumentStep = (nodeId: string) =>
    set(
      "documentStepIds",
      form.documentStepIds.includes(nodeId)
        ? form.documentStepIds.filter((id) => id !== nodeId)
        : [...form.documentStepIds, nodeId],
    );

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
          <DialogTitle>Analyse step</DialogTitle>
          <DialogCloseButton />
        </DialogHeader>
        <DialogBody className="max-h-[70vh] space-y-5 overflow-y-auto">
          <>
            <div className="space-y-1">
              <Label htmlFor="analyse-step-name">Step name</Label>
              <Input
                id="analyse-step-name"
                value={name}
                onChange={(event) => setName(event.target.value)}
              />
            </div>

            <div ref={formRef} className="space-y-5">
              {showProblems && <FieldProblemText id="analyse-problems" messages={built.problems} />}

              <fieldset className="space-y-1">
                <legend className="text-[13px] font-medium text-[#1c1b19]">
                  Documents to analyse
                </legend>
                <p className="text-[12px] text-[#666055]">
                  Tick the steps whose uploads are read. Leave all unticked to read every file
                  uploaded in the session.
                </p>
                {documentSteps.map((step) => (
                  <label
                    key={step.nodeId}
                    className="flex items-center gap-2 text-[13px] text-[#1c1b19]"
                  >
                    <input
                      type="checkbox"
                      checked={form.documentStepIds.includes(step.nodeId)}
                      onChange={() => toggleDocumentStep(step.nodeId)}
                    />
                    {step.stepLabel}
                  </label>
                ))}
              </fieldset>

              {choices.length > 0 && (
                <fieldset className="space-y-1">
                  <legend className="text-[13px] font-medium text-[#1c1b19]">
                    Documents from other flows
                  </legend>
                  <p className="text-[12px] text-[#666055]">
                    Tick the contribution slots whose documents are read too. When you tick any and no step
                    above, only these are read, not the files in this session. A slot that supplied nothing is
                    reported as missing.
                  </p>
                  {choices.map((choice) => {
                    const row = form.contributions.find((candidate) => candidate.slot === choice.slot);
                    return (
                      <div key={choice.slot} className="flex flex-wrap items-center gap-3 text-[13px] text-[#1c1b19]">
                        <label className="flex items-center gap-2">
                          <input
                            type="checkbox"
                            checked={row !== undefined}
                            onChange={() => set("contributions", toggleContribution(form.contributions, choice.slot))}
                          />
                          {choice.label}
                        </label>
                        {row && (
                          <>
                            <label className="flex items-center gap-1.5 text-[12px]">
                              <input
                                type="checkbox"
                                checked={row.uploads}
                                onChange={() => updateContribution(choice.slot, { uploads: !row.uploads })}
                              />
                              Uploads
                            </label>
                            <label className="flex items-center gap-1.5 text-[12px]">
                              <input
                                type="checkbox"
                                checked={row.generated}
                                onChange={() => updateContribution(choice.slot, { generated: !row.generated })}
                              />
                              Generated documents
                            </label>
                          </>
                        )}
                      </div>
                    );
                  })}
                </fieldset>
              )}

              <ExtractionFieldEditor
                fields={form.fields}
                onChange={(fields) => set("fields", fields)}
              />

              <fieldset className="space-y-2">
                <legend className="text-[13px] font-medium text-[#1c1b19]">Rules</legend>
                <p className="text-[12px] text-[#666055]">
                  Each rule gets one verdict per document: pass, fail, partial or not applicable,
                  with the passage that supports it.
                </p>
                {form.rules.map((rule, index) => (
                  <div key={index} className="flex items-center gap-2">
                    <Input
                      aria-label={`Rule ${index + 1}`}
                      value={rule.description}
                      onChange={(event) => updateRule(index, { description: event.target.value })}
                      placeholder="e.g. The contract states an ABN"
                      className="flex-1"
                    />
                    <select
                      aria-label={`Severity of rule ${index + 1}`}
                      value={rule.severity}
                      onChange={(event) =>
                        updateRule(index, { severity: event.target.value as RuleSeverity })
                      }
                      className="h-9 rounded-[9px] border border-[#e7e3db] bg-white px-2 text-[13px]"
                    >
                      {SEVERITIES.map((severity) => (
                        <option key={severity.value} value={severity.value}>
                          {severity.label}
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      aria-label={`Remove rule ${index + 1}`}
                      onClick={() => removeRule(index)}
                      className="rounded-md p-1 text-[#666055] hover:bg-[#f1efe9]"
                    >
                      <X size={14} />
                    </button>
                  </div>
                ))}
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => set("rules", [...form.rules, emptyRuleRow()])}
                >
                  <Plus size={14} /> Add a rule
                </Button>
              </fieldset>

              <div className="space-y-1">
                <Label htmlFor="analyse-instruction">How the AI should read the documents</Label>
                <Textarea
                  id="analyse-instruction"
                  value={form.instruction}
                  onChange={(event) => set("instruction", event.target.value)}
                  placeholder="Optional guidance, e.g. read the schedule before the terms."
                  rows={3}
                />
              </div>

              <div className="space-y-1">
                <Label htmlFor="analyse-threshold">
                  List a verdict for review when confidence is under (%)
                </Label>
                <Input
                  id="analyse-threshold"
                  inputMode="numeric"
                  value={form.reviewThresholdPercent}
                  onChange={(event) => set("reviewThresholdPercent", event.target.value)}
                  className="w-24"
                />
                <p className="text-[12px] text-[#666055]">
                  Partial verdicts and verdicts whose passage cannot be found in the document are
                  always listed.
                </p>
              </div>

              <AnalyseFindingsSettings
                form={form}
                onChange={(findings) => set("findings", findings)}
              />
            </div>
          </>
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
