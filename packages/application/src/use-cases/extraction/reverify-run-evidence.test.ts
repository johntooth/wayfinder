import { describe, expect, it, vi } from "vitest";
import {
  domainError,
  err,
  ok,
  type ExtractionDocument,
  type ExtractionRecord,
  type FieldSourceRef,
} from "@wayfinder/domain";
import { ReverifyRunEvidence } from "./reverify-run-evidence";

const document = (id: string): ExtractionDocument => ({
  id,
  runId: "run-1",
  recordId: "rec-1",
  filename: `${id}.pdf`,
  treePath: `${id}.pdf`,
  storageKey: `key-${id}`,
  mimeType: "application/pdf",
  status: "done",
  attempts: 1,
  error: null,
});

const recordWith = (...fields: Array<[string, FieldSourceRef | undefined]>): ExtractionRecord => ({
  id: "rec-1",
  label: "Acme",
  sourceDocumentIds: ["doc-1"],
  fields: fields.map(([key, sourceRef]) => ({
    key,
    value: "v",
    confidence: 0.9,
    rationale: "r",
    ...(sourceRef ? { sourceRef } : {}),
  })),
});

const build = (options: {
  records: ExtractionRecord[];
  texts: Record<string, string | "unreadable" | "missing">;
}) => {
  const runs = {
    listRecords: vi.fn(async () => ok(options.records)),
    listDocuments: vi.fn(async () => ok(Object.keys(options.texts).map(document))),
    saveRecordFields: vi.fn(),
  };
  const storage = {
    get: vi.fn(async (key: string) => {
      const id = key.replace("key-", "");
      if (options.texts[id] === "missing") return err(domainError("NOT_FOUND", "gone"));
      return ok(Buffer.from(id));
    }),
  };
  const extractor = {
    extract: vi.fn(async ({ buffer }: { buffer: Buffer }) => {
      const text = options.texts[buffer.toString()];
      if (text === "unreadable") return err(domainError("INFRA_FAILURE", "cannot read"));
      return ok(text as string);
    }),
  };
  const auditLogger = { log: vi.fn(async () => ok(true as const)) };
  return {
    runs,
    auditLogger,
    useCase: new ReverifyRunEvidence(runs as never, storage as never, extractor as never, auditLogger as never),
  };
};

const labelled = (check: FieldSourceRef["check"], quote = "Acme Ltd"): FieldSourceRef => ({
  documentId: "doc-1",
  locator: "p1",
  quote,
  anchorLevel: "document",
  check,
});

describe("ReverifyRunEvidence", () => {
  it("reports a check whose outcome changed and writes it to the audit log", async () => {
    const deps = build({
      records: [recordWith(["supplier", labelled("holds")])],
      texts: { "doc-1": "The supplier is Acme Limited." },
    });

    const result = await deps.useCase.execute({ runId: "run-1", actorId: "user-1" });

    expect(result.data!.changes).toEqual([
      { recordId: "rec-1", fieldKey: "supplier", documentId: "doc-1", from: "holds", to: "fails" },
    ]);
    expect(deps.auditLogger.log).toHaveBeenCalledWith(
      expect.objectContaining({
        actorId: "user-1",
        action: "extraction_run.evidence_reverified",
        resourceType: "extraction_run",
        resourceId: "run-1",
        metadata: expect.objectContaining({
          checked: 1,
          changes: [{ recordId: "rec-1", fieldKey: "supplier", documentId: "doc-1", from: "holds", to: "fails" }],
        }),
      }),
    );
  });

  it("leaves a check that still holds out of the changes and does not alter stored records", async () => {
    const deps = build({
      records: [recordWith(["supplier", labelled("holds")])],
      texts: { "doc-1": "The supplier is Acme Ltd." },
    });

    const result = await deps.useCase.execute({ runId: "run-1", actorId: "user-1" });

    expect(result.data).toMatchObject({ checked: 1, changes: [] });
    expect(deps.runs.saveRecordFields).not.toHaveBeenCalled();
  });

  it("notices a failed check that now holds", async () => {
    const deps = build({
      records: [recordWith(["supplier", labelled("fails")])],
      texts: { "doc-1": "Acme Ltd" },
    });

    const result = await deps.useCase.execute({ runId: "run-1", actorId: null });

    expect(result.data!.changes[0]).toMatchObject({ from: "fails", to: "holds" });
  });

  it("skips fields written before checks were labelled, and fields with no source reference", async () => {
    const legacy: FieldSourceRef = { documentId: "doc-1", locator: "p1", quote: "Acme Ltd" };
    const deps = build({
      records: [recordWith(["legacy", legacy], ["bare", undefined])],
      texts: { "doc-1": "Acme Ltd" },
    });

    const result = await deps.useCase.execute({ runId: "run-1", actorId: "user-1" });

    expect(result.data).toMatchObject({ checked: 0, changes: [] });
  });

  it("does not call a check failed when its document cannot be read; it names the document instead", async () => {
    const deps = build({
      records: [recordWith(["supplier", labelled("holds")])],
      texts: { "doc-1": "unreadable" },
    });

    const result = await deps.useCase.execute({ runId: "run-1", actorId: "user-1" });

    expect(result.data).toMatchObject({ checked: 0, changes: [], unreadableDocumentIds: ["doc-1"] });
  });

  it("reads each document once however many fields cite it", async () => {
    const deps = build({
      records: [
        recordWith(["a", labelled("holds")], ["b", labelled("holds")]),
      ],
      texts: { "doc-1": "Acme Ltd" },
    });

    await deps.useCase.execute({ runId: "run-1", actorId: "user-1" });

    expect(deps.runs.listDocuments).toHaveBeenCalledTimes(1);
  });

  it("returns the run read error without writing an audit event", async () => {
    const deps = build({ records: [], texts: {} });
    deps.runs.listRecords.mockResolvedValueOnce(err(domainError("INFRA_FAILURE", "db down")));

    const result = await deps.useCase.execute({ runId: "run-1", actorId: "user-1" });

    expect(result.error?.code).toBe("INFRA_FAILURE");
    expect(deps.auditLogger.log).not.toHaveBeenCalled();
  });
});
