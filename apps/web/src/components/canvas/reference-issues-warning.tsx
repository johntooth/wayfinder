import type { ReferenceIssue } from "@wayfinder/domain";

/**
 * Advisory for references publish would refuse (ADR-071). Each line leads with
 * the step that holds the reference, so the author knows which editor to open.
 * Mirrors the other canvas warnings: the live region stays mounted and only its
 * contents change.
 */
export function ReferenceIssuesWarning({ issues }: { issues: ReferenceIssue[] }) {
  return (
    <div role="status" data-reference-issues={issues.length}>
      {issues.length > 0 && (
        <div className="rounded-[9px] border border-[#e7c200] bg-[#fff8e1] px-4 py-2.5 shadow-md">
          <p className="text-left text-[12px] leading-normal text-[#886b00]">
            ⚠ {issues.length === 1 ? "A step reads a value" : `${issues.length} steps read values`}{" "}
            that cannot resolve. Publishing is refused until{" "}
            {issues.length === 1 ? "it is" : "they are"} fixed.
          </p>
          <ul className="mt-1 list-disc pl-5 text-left text-[12px] leading-normal text-[#886b00]">
            {issues.map((issue) => (
              <li key={`${issue.nodeId}:${issue.location}`}>
                <strong>{issue.nodeName}</strong> ({issue.location}) {issue.message}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
