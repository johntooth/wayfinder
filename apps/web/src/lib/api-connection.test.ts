import { afterEach, describe, expect, it } from "vitest";
import { readApiConnection } from "./api-connection";

const saved = { ...process.env };
afterEach(() => {
  process.env = { ...saved };
});

describe("readApiConnection", () => {
  it("reads the API origin and the assertion secret from the environment", () => {
    process.env.API_INTERNAL_URL = "http://api:3001/";
    process.env.WORKLOAD_ASSERTION_SECRET = "w".repeat(32);

    expect(readApiConnection()).toEqual({ origin: "http://api:3001", secret: "w".repeat(32) });
  });

  it("falls back to the local API port when the origin is unset", () => {
    delete process.env.API_INTERNAL_URL;
    process.env.WORKLOAD_ASSERTION_SECRET = "w".repeat(32);

    expect(readApiConnection().origin).toBe("http://localhost:3001");
  });

  it("refuses to run without the assertion secret, rather than send unsigned requests", () => {
    delete process.env.WORKLOAD_ASSERTION_SECRET;

    expect(() => readApiConnection()).toThrow("WORKLOAD_ASSERTION_SECRET");
  });
});
