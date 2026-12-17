import { TRPCError } from "@trpc/server";
import type { DomainError, DomainErrorCode } from "@wayfinder/domain";

const codeMap: Record<DomainErrorCode, TRPCError["code"]> = {
  NOT_FOUND: "NOT_FOUND",
  ALREADY_EXISTS: "CONFLICT",
  VALIDATION_FAILED: "BAD_REQUEST",
  UNAUTHORIZED: "UNAUTHORIZED",
  FORBIDDEN: "FORBIDDEN",
  SEPARATION_OF_DUTIES: "FORBIDDEN",
  REAUTH_REQUIRED: "FORBIDDEN",
  CONFLICT: "CONFLICT",
  AI_PROVIDER_FAILED: "INTERNAL_SERVER_ERROR",
  AGENT_FAILED: "INTERNAL_SERVER_ERROR",
  QUOTA_EXCEEDED: "FORBIDDEN",
  INFRA_FAILURE: "INTERNAL_SERVER_ERROR",
};

// The domain code rides along on the error so the client can tell a refusal it
// should explain (a separation-of-duties rule) from a plain FORBIDDEN.
export const toTrpcError = (error: DomainError): TRPCError =>
  Object.assign(
    new TRPCError({
      code: codeMap[error.code],
      message: error.message,
      cause: error.cause,
    }),
    { domainCode: error.code },
  );
