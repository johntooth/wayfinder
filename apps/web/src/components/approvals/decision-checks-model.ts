import type { DecisionChecks, SeparationNotice } from "@wayfinder/application";

export interface DecisionChecksNotice {
  // Reasons the approver may not decide; the confirm button is held while any remain.
  blocked: string[];
  // What the approver should look at first. Shown, never a reason to refuse.
  warnings: string[];
  notes: string[];
}

const plural = (count: number, noun: string): string => `${count} ${noun}${count === 1 ? "" : "s"}`;

// What the decision modal tells the approver before they confirm (ADR-078 §2, §3).
export const decisionChecksNotice = (checks: DecisionChecks): DecisionChecksNotice => {
  const blocked = checks.separation.violations.map((violation) => violation.message);
  const warnings: string[] = [];
  const notes: string[] = [];

  if (checks.separation.skippedForTestRun)
    notes.push("Separation-of-duties rules are skipped in a test run.");

  const { evidence } = checks;
  if (evidence) {
    if (evidence.nowFailing.length > 0) {
      warnings.push(
        `${evidence.nowFailing.length} of ${plural(evidence.checked, "quoted passage")} no longer match their documents. Review them before approving.`,
      );
    }
    if (evidence.unreadableDocumentIds.length > 0) {
      warnings.push(
        `${plural(evidence.unreadableDocumentIds.length, "document")} could not be read again, so their quotes were not re-checked.`,
      );
    }
    if (warnings.length === 0) {
      notes.push(
        `Evidence re-checked just now: all ${plural(evidence.checked, "quoted passage")} still match their documents.`,
      );
    }
  }

  return { blocked, warnings, notes };
};

// What the approver picker tells the operator about the step's rules when it
// raises the request (ADR-078 §2).
export const assignmentNotice = (separation: SeparationNotice | null): string[] => {
  if (!separation) return [];
  if (separation.skippedForTestRun) {
    return ["This is a test run, so the step's separation-of-duties rules are not applied."];
  }
  if (separation.suggestionSkipped.length === 0) return [];
  const reasons = separation.suggestionSkipped.map((violation) => violation.message).join(" ");
  return [`The suggested approver was left out. ${reasons} Choose someone else.`];
};
