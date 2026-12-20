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
  // Middleware forwards every /api/* request to the API (ADR-079 §3), and Next
  // applies its proxy defaults to all of them: a body cut off after 10 MB and a
  // socket dropped after 30 s without a byte. The API owns each route's real
  // limit, so the proxy only has to stay above the largest (a 50 MB flow archive)
  // and wait out a whole chat turn (300 s, the Lambda web function's timeout).
  experimental: {
    middlewareClientMaxBodySize: 100 * 1024 * 1024,
    proxyTimeout: 300_000,
  },
};

export default config;
