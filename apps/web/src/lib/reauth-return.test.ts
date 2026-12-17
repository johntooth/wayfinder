import { describe, expect, it } from "vitest";
import {
  approvalReturnPath,
  isSafeReturnPath,
  rememberReauthReturn,
  takeReauthReturn,
  type ReturnStorage,
} from "./reauth-return";

const memoryStorage = (): ReturnStorage & { values: Map<string, string> } => {
  const values = new Map<string, string>();
  return {
    values,
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => void values.set(key, value),
    removeItem: (key) => void values.delete(key),
  };
};

describe("isSafeReturnPath", () => {
  it("accepts a path on this site, query string included", () => {
    expect(isSafeReturnPath("/approvals?decide=abc")).toBe(true);
  });

  it.each(["//evil.example", "https://evil.example", "approvals", "", "/\\evil.example"])(
    "refuses %j",
    (path) => {
      expect(isSafeReturnPath(path)).toBe(false);
    },
  );
});

describe("approvalReturnPath", () => {
  it("points at the approvals page with the approval to reopen", () => {
    expect(approvalReturnPath("0a1b")).toBe("/approvals?decide=0a1b");
  });

  it("encodes an identifier that is not URL-safe", () => {
    expect(approvalReturnPath("a b&c")).toBe("/approvals?decide=a%20b%26c");
  });
});

describe("remembering where to return after signing in again", () => {
  it("hands back what was remembered, once", () => {
    const storage = memoryStorage();
    rememberReauthReturn(storage, "/approvals?decide=abc");

    expect(takeReauthReturn(storage)).toBe("/approvals?decide=abc");
    expect(takeReauthReturn(storage)).toBeNull();
  });

  it("hands back nothing when nothing was remembered", () => {
    expect(takeReauthReturn(memoryStorage())).toBeNull();
  });

  it("does not remember a path that leaves the site", () => {
    const storage = memoryStorage();
    rememberReauthReturn(storage, "//evil.example");

    expect(takeReauthReturn(storage)).toBeNull();
  });

  it("discards a stored value that is not a safe path", () => {
    const storage = memoryStorage();
    storage.setItem("wayfinder.reauthReturn", "https://evil.example");

    expect(takeReauthReturn(storage)).toBeNull();
    expect(storage.values.size).toBe(0);
  });
});
