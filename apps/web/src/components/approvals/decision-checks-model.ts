import type { DecisionChecks, SeparationNotice } from "@wayfinder/application";

export interface DecisionChecksNotice {
  // Reasons the approver may not decide; the confirm button is held while any remain.
  blocked: string[];
  // What the approver should look at first. Shown, never a reason to refuse.
  warnings: string[];
  notes: string[];
  // Minutes the step requires the approver to have signed in within, when their
  // sign-in is older; the modal offers to sign in again. Null when none is needed.
  reauthMinutes: number | null;
}

const plural = (count: number, noun: string): string => `${count} ${noun}${count === 1 ? "" : "s"}`;

// What the decision modal tells the approver before they confirm (ADR-078 §2, §3).
export const decisionChecksNotice = (
  checks: DecisionChecks,
  { signedWithCertificate = false }: { signedWithCertificate?: boolean } = {},
): DecisionChecksNotice => {
  const blocked = checks.separation.violations.map((violation) => violation.message);
  const warnings: string[] = [];
  const notes: string[] = [];
  const { signIn } = checks;
  const signInStale = signIn.windowMinutes !== null && !signIn.recent;
  const reauthMinutes = signInStale && !signedWithCertificate ? signIn.windowMinutes : null;

  if (signInStale && signedWithCertificate) notes.push("Signing with your certificate counts as signing in again.");
  if (reauthMinutes !== null) {
    const span = reauthMinutes === 1 ? "minute" : `${reauthMinutes} minutes`;
    warnings.push(`This approval needs you to have signed in within the last ${span}.`);
  }
  if (signIn.skippedForTestRun) notes.push("The recent sign-in requirement is skipped in a test run.");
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

  for (const session of checks.lineageEvidence) {
    if (session.nowFailing.length > 0) {
      warnings.push(
        `${session.flowName}: ${session.nowFailing.length} of ${plural(session.checked, "quoted passage")} no longer match their documents. Review them before approving.`,
      );
    }
    if (session.unreadableDocumentIds.length > 0) {
      const count = session.unreadableDocumentIds.length;
      warnings.push(
        `${session.flowName}: ${plural(count, "document")} could not be read again, so ${count === 1 ? "its" : "their"} quotes were not re-checked.`,
      );
    }
    if (session.nowFailing.length === 0 && session.unreadableDocumentIds.length === 0) {
      notes.push(
        `${session.flowName}: evidence re-checked just now, all ${plural(session.checked, "quoted passage")} still match their documents.`,
      );
    }
  }

  return { blocked, warnings, notes, reauthMinutes };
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
