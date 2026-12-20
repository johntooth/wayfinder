import { FLOW_ARCHIVE_LIMITS } from "@wayfinder/domain";
import { CONTEXT_DOCS_MAX_FILE_SIZE_BYTES, SESSION_UPLOADS_DEFAULT_MAX_FILE_SIZE_BYTES } from "@wayfinder/shared";
import { describe, expect, it } from "vitest";
import config from "../next.config";

// Every /api/* request passes through middleware on its way to the API (ADR-079
// §3), so Next's proxy limits apply to all of them. Its defaults (a 10 MB body,
// 30 s without a byte) are far below what the API itself accepts.
const CHAT_TURN_BUDGET_MS = 300_000;

describe("next.config proxy limits", () => {
  it("lets the largest upload the API accepts through middleware untruncated", () => {
    const largestUploadBytes = Math.max(
      FLOW_ARCHIVE_LIMITS.maxArchiveBytes,
      CONTEXT_DOCS_MAX_FILE_SIZE_BYTES,
      SESSION_UPLOADS_DEFAULT_MAX_FILE_SIZE_BYTES,
    );
    const bodyLimit = config.experimental?.middlewareClientMaxBodySize;

    expect(typeof bodyLimit).toBe("number");
    expect(bodyLimit as number).toBeGreaterThan(largestUploadBytes);
  });

  it("keeps a proxied request open for a whole chat turn", () => {
    expect(config.experimental?.proxyTimeout).toBeGreaterThanOrEqual(CHAT_TURN_BUDGET_MS);
  });
});
