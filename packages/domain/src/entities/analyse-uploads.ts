export interface UploadStamp {
  createdAt: Date;
}

export interface StepMessageStamp {
  stepNodeId: string | null;
  createdAt: Date;
}

// The uploads an analyse step reads. A session upload records no step of its
// own, so it is attributed by when it was made: it belongs to the step whose
// messages most recently came before it. A step the session returned to owns
// every stretch it was current. Naming no step selects every upload.
export const selectUploadsForSteps = <T extends UploadStamp>(
  uploads: readonly T[],
  messages: readonly StepMessageStamp[],
  stepNodeIds: readonly string[],
): T[] => {
  if (stepNodeIds.length === 0) return [...uploads];

  const wanted = new Set(stepNodeIds);
  const timeline = messages
    .filter((message): message is StepMessageStamp & { stepNodeId: string } => message.stepNodeId !== null)
    .sort((first, second) => first.createdAt.getTime() - second.createdAt.getTime());

  return uploads.filter((upload) => {
    const before = timeline.filter((message) => message.createdAt.getTime() <= upload.createdAt.getTime());
    const current = before[before.length - 1];
    return current !== undefined && wanted.has(current.stepNodeId);
  });
};
