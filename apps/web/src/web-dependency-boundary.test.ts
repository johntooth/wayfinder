import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const sourceRoot = dirname(fileURLToPath(import.meta.url));
const packageRoot = join(sourceRoot, "..");

const packageManifest = JSON.parse(readFileSync(join(packageRoot, "package.json"), "utf8")) as {
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
};

const collectSourceFiles = (directory: string): string[] =>
  readdirSync(directory).flatMap((entry) => {
    const fullPath = join(directory, entry);
    if (statSync(fullPath).isDirectory()) return collectSourceFiles(fullPath);
    return /\.(ts|tsx)$/.test(entry) && !/\.test\.(ts|tsx)$/.test(entry) ? [fullPath] : [];
  });

const productionSources = collectSourceFiles(sourceRoot).map((path) => ({
  path: relative(sourceRoot, path),
  text: readFileSync(path, "utf8"),
}));

// ADR-079: the web tier holds no data-plane code and no data-plane secrets, so a
// compromised web process cannot reach the database, object store or AI providers.
describe("web tier dependency boundary", () => {
  it("does not depend on the application or adapters packages", () => {
    const declared = { ...packageManifest.dependencies, ...packageManifest.devDependencies };
    expect(declared["@wayfinder/application"]).toBeUndefined();
    expect(declared["@wayfinder/adapters"]).toBeUndefined();
  });

  it("depends on the API package only as a development dependency", () => {
    expect(packageManifest.dependencies?.["@wayfinder/api"]).toBeUndefined();
    expect(packageManifest.devDependencies?.["@wayfinder/api"]).toBeDefined();
  });

  it("imports the API package for types only", () => {
    const runtimeImports = productionSources.filter(({ text }) =>
      /^(?!\s*(?:import|export)\s+type\b)\s*(?:import|export)\b[^;]*from\s+["'](?:@wayfinder\/api|~api)/m.test(text),
    );
    expect(runtimeImports.map(({ path }) => path)).toEqual([]);
  });

  it("never imports application or adapters code", () => {
    const offenders = productionSources.filter(({ text }) =>
      /from\s+["']@wayfinder\/(?:application|adapters)/.test(text),
    );
    expect(offenders.map(({ path }) => path)).toEqual([]);
  });

  it("never reads data-plane configuration", () => {
    const forbidden = /process\.env\.(?:DATABASE_URL|MINIO_\w+|S3_\w+|BETTER_AUTH_SECRET|OPENAI_\w+|ANTHROPIC_\w+|AI_\w*KEY)/;
    const offenders = productionSources.filter(({ text }) => forbidden.test(text));
    expect(offenders.map(({ path }) => path)).toEqual([]);
  });
});
