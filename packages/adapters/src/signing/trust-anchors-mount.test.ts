import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

// The built-in signature engine reads the operator's CA certificates from
// /app/trust (built-in-engines.ts). Since the split (ADR-079) it runs in the api
// service, so the mount has to be there; on web it validates nothing.
const repositoryRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..");
const TRUST_MOUNT = "./trust:/app/trust:ro";

// The text of one top-level service block: from `  <name>:` to the next line at
// the same indent. Compose files here keep two-space service indentation.
const serviceBlock = (composeText: string, service: string): string => {
  const lines = composeText.split("\n");
  const start = lines.findIndex((line) => line === `  ${service}:`);
  if (start === -1) return "";
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((line) => /^ {2}\S/.test(line) || /^\S/.test(line));
  return rest.slice(0, end === -1 ? undefined : end).join("\n");
};

describe("signature trust anchors mount", () => {
  const compose = readFileSync(join(repositoryRoot, "docker-compose.prod.yml"), "utf8");

  it("is mounted on the api service, where signing runs", () => {
    expect(serviceBlock(compose, "api")).toContain(TRUST_MOUNT);
  });

  it("is not mounted on the UI-only web service", () => {
    expect(serviceBlock(compose, "web")).not.toContain(TRUST_MOUNT);
  });
});
