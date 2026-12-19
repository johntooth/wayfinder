import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { NextConfig } from "next";

// The product version lives in the repo-root VERSION file, not in this package's
// package.json (which carries its own). The About modal shows it, so it is
// inlined at build time rather than fetched.
const readAppVersion = (): string => {
  try {
    return readFileSync(join(process.cwd(), "..", "..", "VERSION"), "utf8").trim();
  } catch {
    return "unknown";
  }
};

const config: NextConfig = {
  reactStrictMode: true,
  typedRoutes: true,
  env: {
    NEXT_PUBLIC_APP_VERSION: readAppVersion(),
  },
  // Workspace packages are consumed as TypeScript source. Only the two a UI-only
  // app may import are transpiled: it has no backend graph to bundle (ADR-079 §2).
  transpilePackages: ["@wayfinder/domain", "@wayfinder/shared"],
};

export default config;
