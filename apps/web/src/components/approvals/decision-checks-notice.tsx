import type { DecisionChecksNotice as Notice } from "./decision-checks-model";

// The checks a decision makes, shown before the approver confirms. Reasons they
// may not decide read as errors; evidence that no longer matches reads as a
// warning, because the approver is the one who judges it.
export function DecisionChecksNotice({ notice }: { notice: Notice }) {
  if (notice.blocked.length === 0 && notice.warnings.length === 0 && notice.notes.length === 0)
    return null;

  return (
    <div className="space-y-1.5" data-testid="decision-checks">
      {notice.blocked.map((message) => (
        <p
          key={message}
          role="alert"
          className="rounded-[9px] bg-[#fbeaea] px-3 py-2 text-[12.5px] text-[#8a1f1f]"
        >
          {message} You cannot decide this approval.
        </p>
      ))}
      {notice.warnings.map((message) => (
        <p
          key={message}
          className="rounded-[9px] bg-[#fdf3e3] px-3 py-2 text-[12.5px] text-[#7a4b0c]"
        >
          {message}
        </p>
      ))}
      {notice.notes.map((message) => (
        <p key={message} className="text-[12px] text-[#666055]">
          {message}
        </p>
      ))}
    </div>
  );
}
