// The Express app as a Lambda handler. `buildApp` is already a pure builder
// (`apps/api/src/app.ts`), so this wraps it with no change to any route.
//
// Everything this app serves sits behind the request trust gate (ADR-081): the
// web function signs its calls with the workload assertion, and the n8n webhook
// carries its own signature. Nothing here is reachable unauthenticated.

import serverlessExpress from "@codegenie/serverless-express";
import type { Handler } from "aws-lambda";
import { SingleOrgResolver, SystemClock } from "../../../packages/adapters/src/index.js";
import { buildApp } from "../../../apps/api/src/app.js";
import { getContainer } from "./container.js";

let cachedHandler: Handler | null = null;

export const handler: Handler = async (event, context, callback) => {
  if (!cachedHandler) {
    const app = buildApp(getContainer(), {
      orgResolver: new SingleOrgResolver({ orgId: "default", slug: "default", status: "active" }),
      clock: new SystemClock(),
    });
    cachedHandler = serverlessExpress({ app });
  }
  return cachedHandler(event, context, callback);
};
