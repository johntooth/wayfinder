// The engine-created thread that groups every session of one process
// (ADR-075 §1). Nobody authors a case id and no client supplies one.
export interface Case {
  id: string;
  // The session whose handoff started the case. Null only if that session was removed.
  rootSessionId: string | null;
  title: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface NewCase {
  rootSessionId: string;
  title: string | null;
}

// "<root flow> · <session title>", the way an unattended run titles itself.
export const caseTitleOf = (rootFlowName: string, rootSessionTitle: string | null): string => {
  const title = rootSessionTitle?.trim();
  return title && title !== rootFlowName ? `${rootFlowName} · ${title}` : rootFlowName;
};
