import { describe, expect, it } from "vitest";
import type { Container } from "~api/lib/container";
import { createCallerFactory, router, type TrpcContext } from "../trpc";
import { userRouter } from "./user";

const createCaller = createCallerFactory(router({ user: userRouter }));

const contextFor = (overrides: Partial<TrpcContext>): TrpcContext => ({
  container: {} as Container,
  userId: null,
  authSessionId: null,
  isAdmin: false,
  impersonatorId: null,
  impersonationCookie: null,
  permissions: new Set(),
  headers: new Headers(),
  ...overrides,
});

describe("user.viewer", () => {
  it("reports an anonymous caller as not signed in, without failing", async () => {
    const caller = createCaller(contextFor({}));

    expect(await caller.user.viewer()).toEqual({
      authenticated: false,
      userId: null,
      isAdmin: false,
      impersonatorId: null,
      permissions: [],
    });
  });

  it("reports who is in force and what they may open", async () => {
    const caller = createCaller(
      contextFor({ userId: "user-1", isAdmin: false, permissions: new Set(["admin:users"]) }),
    );

    expect(await caller.user.viewer()).toEqual({
      authenticated: true,
      userId: "user-1",
      isAdmin: false,
      impersonatorId: null,
      permissions: ["admin:users"],
    });
  });

  it("names the admin behind a simulated session", async () => {
    const caller = createCaller(contextFor({ userId: "target", impersonatorId: "admin-1", isAdmin: false }));

    expect((await caller.user.viewer()).impersonatorId).toBe("admin-1");
  });
});
