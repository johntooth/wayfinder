import nodeModule from "node:module";
import { domainError, err, ok, type Result } from "@wayfinder/domain";

// Whether this artefact can run the local provider at all. A Lambda zip ships
// without onnxruntime-node so that cold starts stay sane (ADR-056 §4), which
// makes availability a property of the build rather than of configuration.
// Resolution, not execution: the pipeline itself stays behind the lazy import
// below, and the native runtime is checked because it is the half that is
// actually dropped. Never sniff the platform — a container built without the
// embeddings path is the same fact arrived at differently.
//
// The native runtime is resolved from transformers' own location, not from
// here: it is transformers' dependency, and pnpm links only a package's direct
// dependencies beside it. Resolving it from adapters succeeded only when
// NODE_PATH happened to reach pnpm's hidden hoist directory.
//
// Called as a property of the module, never as a named import: webpack (Next
// bundles adapters into the web server) rewrites a named `createRequire` into
// its own require machinery, which answers "unavailable" every time.
const requireFromAdapters = nodeModule.createRequire(import.meta.url);

// Returns the resolved file path; `fromPath` defaults to this module.
export type ModuleResolver = (specifier: string, fromPath?: string) => string;

const resolveModule: ModuleResolver = (specifier, fromPath) => {
  if (fromPath === undefined) return requireFromAdapters.resolve(specifier);
  return nodeModule.createRequire(fromPath).resolve(specifier);
};

export const isLocalEmbeddingsAvailable = (resolve: ModuleResolver = resolveModule): boolean => {
  try {
    const transformersEntry = resolve("@huggingface/transformers", undefined);
    resolve("onnxruntime-node", transformersEntry);
    return true;
  } catch {
    return false;
  }
};

export interface FeatureExtractionOptions {
  pooling: "mean";
  normalize: true;
}

// Minimal shape of a transformers.js feature-extraction pipeline call: returns a
// Tensor whose `data` is the (mean-pooled, normalised) embedding.
export type FeatureExtractor = (
  text: string,
  options: FeatureExtractionOptions,
) => Promise<{ data: ArrayLike<number> }>;

export type FeatureExtractorFactory = (model: string) => Promise<FeatureExtractor>;

export interface LocalModelEnvOptions {
  // Air-gapped deploys bake the model into the image and disable remote fetches.
  allowRemoteModels?: boolean;
  localModelPath?: string;
  cacheDir?: string;
}

// Loads the transformers.js pipeline lazily via dynamic import so onnxruntime is
// pulled in only when the local provider is actually used, and never during a
// test that injects a fake factory.
export const createTransformersExtractorFactory = (
  envOptions: LocalModelEnvOptions = {},
): FeatureExtractorFactory => {
  return async (model: string) => {
    const { pipeline, env } = await import("@huggingface/transformers");
    if (envOptions.allowRemoteModels !== undefined) env.allowRemoteModels = envOptions.allowRemoteModels;
    if (envOptions.localModelPath !== undefined) env.localModelPath = envOptions.localModelPath;
    if (envOptions.cacheDir !== undefined) env.cacheDir = envOptions.cacheDir;
    const extractor = await pipeline("feature-extraction", model);
    return (text, options) => extractor(text, options) as Promise<{ data: ArrayLike<number> }>;
  };
};

// Who is waiting on the vector: a person (search) or a document being stored.
export type EmbeddingPurpose = "search" | "storage";

export type ModelLoadLimits = Readonly<Record<EmbeddingPurpose, number>>;

// The first load may download the model, which can take minutes. Someone waiting
// on a reply is better served by one without excerpts; indexing waits longer
// because a document that misses it stays unsearchable until re-indexed.
const DEFAULT_LOAD_LIMITS_MS: ModelLoadLimits = { search: 10_000, storage: 60_000 };

const settleWithin = async <T>(work: Promise<T>, limitMs: number): Promise<T> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(`Timed out after ${limitMs}ms`)), limitMs);
  });
  try {
    return await Promise.race([work, limit]);
  } finally {
    clearTimeout(timer);
  }
};

// In-process embeddings (ADR-017) — no external API, works air-gapped. The
// pipeline is built once on first use and reused.
export class LocalEmbeddingsAdapter {
  private extractor: Promise<FeatureExtractor> | null = null;

  constructor(
    private readonly model: string,
    private readonly createExtractor: FeatureExtractorFactory,
    private readonly loadLimitsMs: ModelLoadLimits = DEFAULT_LOAD_LIMITS_MS,
  ) {}

  // A failed load must not poison the singleton, so the next call retries. The
  // failure is handled here rather than by the caller because a load can outlive
  // every caller that waited on it, and would then reject with nobody listening.
  private loadExtractor(): Promise<FeatureExtractor> {
    if (this.extractor) return this.extractor;
    const loading = this.createExtractor(this.model);
    this.extractor = loading;
    loading.catch(() => {
      this.extractor = null;
    });
    return loading;
  }

  async embed(text: string, purpose: EmbeddingPurpose = "search"): Promise<Result<number[]>> {
    let extractor: FeatureExtractor;
    try {
      extractor = await settleWithin(this.loadExtractor(), this.loadLimitsMs[purpose]);
    } catch (cause) {
      return err(domainError("AI_PROVIDER_FAILED", "The local embedding model could not be loaded.", cause));
    }

    try {
      const output = await extractor(text, { pooling: "mean", normalize: true });
      return ok(Array.from(output.data));
    } catch (cause) {
      this.extractor = null;
      return err(domainError("AI_PROVIDER_FAILED", "Local embedding generation failed.", cause));
    }
  }
}
