import { describe, expect, it } from "vitest";
import { ok, type SessionHandoff, type SessionMessage, type SessionUpload } from "@wayfinder/domain";
import { ResolveContributionDocuments } from "./resolve-contribution-documents";

const upload = (id: string, sessionId: string, overrides: Partial<SessionUpload> = {}): SessionUpload =>
  ({
    id,
    sessionId,
    filename: `${id}.pdf`,
    mimeType: "application/pdf",
    storagePath: `uploads/${sessionId}/${id}.pdf`,
    handedOffFromUploadId: null,
    ...overrides,
  }) as SessionUpload;

const row = (slot: string, fromSessionId: string, overrides: Partial<SessionHandoff> = {}): SessionHandoff =>
  ({
    id: `h-${slot}`,
    fromSessionId,
    toSessionId: "endpoint",
    slot,
    status: "completed",
    carriedDocuments: [],
    createdAt: new Date("2026-12-18T00:00:00.000Z"),
    ...overrides,
  }) as SessionHandoff;

const generated = (filename: string): SessionMessage =>
  ({ document: { filename, storagePath: `docs/${filename}`, summary: null, generatedAt: "x" } }) as SessionMessage;

const build = (options: {
  rows: SessionHandoff[];
  uploads?: Record<string, SessionUpload[]>;
  messages?: Record<string, SessionMessage[]>;
  withheld?: string[];
}) =>
  new ResolveContributionDocuments({
    withholding: { withheldSlots: async () => ok(new Set(options.withheld ?? [])) },
    handoffs: { listByCase: async () => ok(options.rows) },
    sessionUploads: { listBySession: async (id: string) => ok(options.uploads?.[id] ?? []) },
    sessionMessages: { listBySession: async (id: string) => ok(options.messages?.[id] ?? []) },
  });

const endpoint = { id: "endpoint", caseId: "case-1" } as never;

describe("ResolveContributionDocuments", () => {
  it("reads a contributing session's uploads and generated documents, tagged with the slot and session", async () => {
    const resolver = build({
      rows: [row("legal", "s-legal")],
      uploads: { "s-legal": [upload("contract", "s-legal")] },
      messages: { "s-legal": [generated("memo.docx")] },
    });

    const result = await resolver.execute({ session: endpoint, sources: [{ slot: "legal" }] });

    expect(result.data).toEqual([
      {
        filename: "contract.pdf",
        treePath: "contributions/legal/s-legal/contract.pdf",
        storageKey: "uploads/s-legal/contract.pdf",
        mimeType: "application/pdf",
      },
      {
        filename: "memo.docx",
        treePath: "contributions/legal/s-legal/memo.docx",
        storageKey: "docs/memo.docx",
        mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      },
    ]);
  });

  it("reads only the kinds the step asks for", async () => {
    const resolver = build({
      rows: [row("legal", "s-legal")],
      uploads: { "s-legal": [upload("contract", "s-legal")] },
      messages: { "s-legal": [generated("memo.docx")] },
    });

    const result = await resolver.execute({ session: endpoint, sources: [{ slot: "legal", kinds: ["generated"] }] });

    expect(result.data?.map((document) => document.filename)).toEqual(["memo.docx"]);
  });

  it("adds a carried copy only when the contributor no longer holds its original", async () => {
    const carried = row("legal", "s-legal", {
      carriedDocuments: [
        { fromUploadId: "contract", toUploadId: "copy-of-contract", filename: "contract.pdf", sha256: null },
        { fromUploadId: "removed", toUploadId: "copy-of-gone", filename: "copy-of-gone.pdf", sha256: null },
      ],
    });
    const resolver = build({
      rows: [carried],
      uploads: {
        "s-legal": [upload("contract", "s-legal")],
        endpoint: [
          upload("copy-of-contract", "endpoint", { handedOffFromUploadId: "contract" }),
          upload("copy-of-gone", "endpoint", { handedOffFromUploadId: "removed" }),
          upload("own", "endpoint"),
        ],
      },
    });

    const result = await resolver.execute({ session: endpoint, sources: [{ slot: "legal" }] });

    expect(result.data?.map((document) => document.filename)).toEqual(["contract.pdf", "copy-of-gone.pdf"]);
  });

  it("supplies nothing for a slot nobody filled, or whose contribution was replaced", async () => {
    const resolver = build({ rows: [row("legal", "s-legal", { status: "superseded" })], uploads: { "s-legal": [upload("contract", "s-legal")] } });

    const result = await resolver.execute({ session: endpoint, sources: [{ slot: "legal" }, { slot: "finance" }] });

    expect(result.data).toEqual([]);
  });

  it("supplies nothing outside a case", async () => {
    const result = await build({ rows: [] }).execute({ session: { id: "endpoint", caseId: null } as never, sources: [{ slot: "legal" }] });

    expect(result.data).toEqual([]);
  });

  it("reads nothing from a slot whose contribution is withheld, and still reads the others", async () => {
    const resolver = build({
      rows: [row("legal", "s-legal"), row("finance", "s-finance")],
      uploads: { "s-legal": [upload("contract", "s-legal")], "s-finance": [upload("budget", "s-finance")] },
      withheld: ["legal"],
    });

    const result = await resolver.execute({ session: endpoint, sources: [{ slot: "legal" }, { slot: "finance" }] });

    expect(result.data?.map((document) => document.filename)).toEqual(["budget.pdf"]);
  });
});
