// The Express app as a streaming Lambda handler. `buildApp` is already a pure
// builder (`apps/api/src/app.ts`), so this serves it unchanged on a loopback port
// and streams each response back through the Function URL (stream-bridge.ts).
//
// Everything this app serves sits behind the request trust gate (ADR-081): the
// web function signs its calls with the workload assertion, and the n8n webhook
// carries its own signature. Nothing here is reachable unauthenticated.

import type { AddressInfo } from "node:net";
import { SingleOrgResolver, SystemClock } from "../../../packages/adapters/src/index.js";
import { buildApp } from "../../../apps/api/src/app.js";
import { getContainer } from "./container.js";
import { createStreamingHandler } from "./stream-bridge.js";

const listenOnLoopback = (app: ReturnType<typeof buildApp>): Promise<string> =>
  new Promise((resolve, reject) => {
    const server = app.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as AddressInfo;
      resolve(`http://127.0.0.1:${port}`);
    });
    server.once("error", reject);
  });

// Once per execution environment: a warm invocation reuses the listening server.
let apiOrigin: Promise<string> | null = null;

const resolveApiOrigin = (): Promise<string> => {
  apiOrigin ??= listenOnLoopback(
    buildApp(getContainer(), {
      orgResolver: new SingleOrgResolver({ orgId: "default", slug: "default", status: "active" }),
      clock: new SystemClock(),
    }),
  );
  return apiOrigin;
};

export const handler = awslambda.streamifyResponse(
  createStreamingHandler({
    origin: resolveApiOrigin,
    openResponseStream: (responseStream, metadata) => awslambda.HttpResponseStream.from(responseStream, { ...metadata }),
  }),
);
