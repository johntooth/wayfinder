import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { env } from "@huggingface/transformers";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { LocalEmbeddingsAdapter, createTransformersExtractorFactory } from "./local-embeddings-adapter";

// Runs the real library, because the defect is in it: when the weights could not
// be downloaded, transformers.js 4.2.0 raised rejections nothing could catch and
// left pipeline() pending forever. In production the API exits on an unhandled
// rejection, so one chat message took it down. patches/ holds the correction; if
// a dependency bump drops it, this fails.

const MODEL_CONFIG = {
  architectures: ["BertModel"],
  model_type: "bert",
  "transformers.js_config": { use_external_data_format: { "model.onnx": 1 } },
};

const failsToConnect = async (): Promise<Response> => {
  throw new TypeError("fetch failed");
};

const breaksOffMidDownload = async (): Promise<Response> =>
  new Response(
    new ReadableStream({
      pull(controller) {
        controller.error(new TypeError("terminated"));
      },
    }),
    { status: 200 },
  );

const answersForbidden = async (): Promise<Response> => new Response("Forbidden", { status: 403 });

describe("local model load when the weights cannot be downloaded", () => {
  const originalFetch = env.fetch;
  const originalCacheDir = env.cacheDir;
  const strayRejections: unknown[] = [];
  const recordStrayRejection = (reason: unknown) => strayRejections.push(reason);
  let vitestListeners: NodeJS.UnhandledRejectionListener[] = [];
  let cacheDir = "";

  beforeEach(async () => {
    cacheDir = await mkdtemp(join(tmpdir(), "wayfinder-embeddings-"));
    strayRejections.length = 0;
    vitestListeners = process.listeners("unhandledRejection");
    process.removeAllListeners("unhandledRejection");
    process.on("unhandledRejection", recordStrayRejection);
  });

  afterEach(async () => {
    process.removeListener("unhandledRejection", recordStrayRejection);
    for (const listener of vitestListeners) process.on("unhandledRejection", listener);
    env.fetch = originalFetch;
    env.cacheDir = originalCacheDir;
    await rm(cacheDir, { recursive: true, force: true });
  });

  it.each([
    ["the download host is unreachable", failsToConnect],
    ["the download breaks off", breaksOffMidDownload],
    ["the download is refused", answersForbidden],
  ])("returns an error and leaves no unhandled rejection when %s", async (_case, downloadWeights) => {
    env.fetch = async (url: string | URL) => {
      if (String(url).includes("/onnx/")) return downloadWeights();
      if (String(url).endsWith("/config.json")) return Response.json(MODEL_CONFIG);
      return new Response("Not found", { status: 404 });
    };
    // Far beyond the limit under test, so only the library itself can settle the load.
    const adapter = new LocalEmbeddingsAdapter(
      "wayfinder-test/unreachable-weights",
      createTransformersExtractorFactory({ cacheDir }),
      { search: 60_000, storage: 60_000 },
    );

    const result = await adapter.embed("hello");
    // Unhandled rejections are reported after the microtask queue drains.
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(result.error?.code).toBe("AI_PROVIDER_FAILED");
    expect(strayRejections).toEqual([]);
  });
});
