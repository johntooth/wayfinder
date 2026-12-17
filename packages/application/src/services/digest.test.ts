import { describe, expect, it } from "vitest";
import { digestOf, sha256Hex } from "./digest";

describe("sha256Hex", () => {
  it("hashes text to the known SHA-256 hex digest", async () => {
    expect(await sha256Hex("abc")).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
  });

  it("hashes bytes and the same text identically", async () => {
    expect(await sha256Hex(new TextEncoder().encode("abc"))).toBe(await sha256Hex("abc"));
  });
});

describe("digestOf", () => {
  it("ignores key order so equal config digests equal", async () => {
    expect(await digestOf({ a: 1, b: { c: 2, d: 3 } })).toBe(await digestOf({ b: { d: 3, c: 2 }, a: 1 }));
  });

  it("changes when any value changes", async () => {
    expect(await digestOf({ a: 1 })).not.toBe(await digestOf({ a: 2 }));
  });

  // Code-unit order, not locale order, so a runtime with other collation data
  // computes the same receipt key and earlier receipts still match.
  it("orders keys by code unit, independent of locale", async () => {
    expect(await digestOf({ a: 2, B: 1 })).toBe(await sha256Hex('{"B":1,"a":2}'));
  });

  it("keeps array order significant", async () => {
    expect(await digestOf([1, 2])).not.toBe(await digestOf([2, 1]));
  });
});
