import { describe, expect, it, vi } from "vitest";
import { ok } from "@wayfinder/domain";
import type { Container } from "~api/lib/container";
import { createCallerFactory, router, type TrpcContext } from "../trpc";
import { analyseRouter } from "./analyse";

const createCaller = createCallerFactory(router({ analyse: analyseRouter }));

const sessionId = "00000000-0000-4000-8000-000000000001";
const recordId = "00000000-0000-4000-8000-000000000002";

const makeContainer = (options: { sessionOwnerId?: string; approverUserId?: string } = {}) => {
  const getAnalyseResult = vi.fn().mockResolvedValue(ok({ rules: [], documents: [] }));
  const overrideVerdict = vi.fn().mockResolvedValue(ok(undefined));
  const container = {
    services: { errorLogger: { log: async () => undefined } },
    repos: {
      sessions: {
        findById: vi.fn().mockResolvedValue(ok({ id: sessionId, userId: options.sessionOwnerId ?? "user-1" })),
      },
      approvals: {
        listBySession: vi
          .fn()
          .mockResolvedValue(ok(options.approverUserId ? [{ approverUserId: options.approverUserId, approverEmail: null }] : [])),
      },
      users: { findById: vi.fn().mockResolvedValue(ok({ id: "user-1", name: "Ada", email: "ada@example.com" })) },
    },
    useCases: { getAnalyseResult: { execute: getAnalyseResult }, overrideVerdict: { execute: overrideVerdict } },
  } as unknown as Container;
  return { container, getAnalyseResult, overrideVerdict };
};

const contextWith = (container: Container, userId = "user-1", isAdmin = false): TrpcContext => ({
  container,
  userId,
  authSessionId: null,
  isAdmin,
  impersonatorId: null,
  impersonationCookie: null,
  permissions: new Set(),
  headers: new Headers(),
});

const step = { sessionId, nodeId: "00000000-0000-4000-8000-000000000003" };

describe("analyse.getResult", () => {
  it("rejects a step id that is not a step id before reading anything", async () => {
    const { container, getAnalyseResult } = makeContainer();

    await expect(
      createCaller(contextWith(container)).analyse.getResult({ sessionId, nodeId: "not-a-uuid" }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(getAnalyseResult).not.toHaveBeenCalled();
  });

  it("returns the result to the session's owner", async () => {
    const { container, getAnalyseResult } = makeContainer();

    await createCaller(contextWith(container)).analyse.getResult(step);

    expect(getAnalyseResult).toHaveBeenCalledWith(step);
  });

  it("returns the result to an approver of the session", async () => {
    const { container, getAnalyseResult } = makeContainer({ sessionOwnerId: "someone-else", approverUserId: "user-1" });

    await createCaller(contextWith(container)).analyse.getResult(step);

    expect(getAnalyseResult).toHaveBeenCalledTimes(1);
  });

  it("refuses a user with no part in the session", async () => {
    const { container, getAnalyseResult } = makeContainer({ sessionOwnerId: "someone-else" });

    await expect(createCaller(contextWith(container)).analyse.getResult(step)).rejects.toThrow(/access denied/i);
    expect(getAnalyseResult).not.toHaveBeenCalled();
  });
});

describe("analyse.overrideVerdict", () => {
  const override = { ...step, recordId, ruleId: "rule-1", verdict: "pass" };

  it("records the owner's correction under their name", async () => {
    const { container, overrideVerdict } = makeContainer();

    await createCaller(contextWith(container)).analyse.overrideVerdict(override);

    expect(overrideVerdict).toHaveBeenCalledWith({ ...override, editorUserId: "user-1", editorLabel: "Ada" });
  });

  it("refuses an approver who does not own the session", async () => {
    const { container, overrideVerdict } = makeContainer({ sessionOwnerId: "someone-else", approverUserId: "user-1" });

    await expect(createCaller(contextWith(container)).analyse.overrideVerdict(override)).rejects.toThrow(/access denied/i);
    expect(overrideVerdict).not.toHaveBeenCalled();
  });

  it("lets an admin correct a verdict in any session", async () => {
    const { container, overrideVerdict } = makeContainer({ sessionOwnerId: "someone-else" });

    await createCaller(contextWith(container, "admin-1", true)).analyse.overrideVerdict(override);

    expect(overrideVerdict).toHaveBeenCalledTimes(1);
  });

  it("returns a domain failure as a request error", async () => {
    const { container, overrideVerdict } = makeContainer();
    overrideVerdict.mockResolvedValueOnce({ error: { code: "VALIDATION_FAILED", message: "still running" } });

    await expect(createCaller(contextWith(container)).analyse.overrideVerdict(override)).rejects.toThrow(/still running/);
  });
});
