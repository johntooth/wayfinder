import { describe, expect, it } from "vitest";
import { domainError } from "@wayfinder/domain";
import { toTrpcError } from "./trpc-errors";

describe("toTrpcError", () => {
  it("answers a separation-of-duties refusal as forbidden and keeps the domain code for the client", () => {
    const error = toTrpcError(domainError("SEPARATION_OF_DUTIES", "The approver cannot be the person who raised this approval."));

    expect(error.code).toBe("FORBIDDEN");
    expect(error.message).toBe("The approver cannot be the person who raised this approval.");
    expect((error as { domainCode?: string }).domainCode).toBe("SEPARATION_OF_DUTIES");
  });

  it("maps an ordinary domain error as before", () => {
    expect(toTrpcError(domainError("NOT_FOUND", "gone")).code).toBe("NOT_FOUND");
  });
});
