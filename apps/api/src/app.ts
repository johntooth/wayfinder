import express, { type Express } from "express";
import type { IClock, IOrgResolver } from "@wayfinder/domain";
import { HmacWorkloadAssertionVerifier } from "@wayfinder/adapters";
import type { Container } from "~api/lib/container";
import { requestTrustGate } from "~api/gate/request-trust-gate";
import { mountRoutes } from "~api/http/routes";
import { forwardRejections } from "~api/lib/forward-rejections";
import { errorHandler } from "./middleware/error-handler";
import { buildWebhooksRouter } from "./webhooks";

export interface AppDependencies {
  readonly orgResolver: IOrgResolver;
  readonly clock: IClock;
}

export const buildApp = (container: Container, { orgResolver, clock }: AppDependencies): Express => {
  const app = express();
  app.disable("x-powered-by");

  // The one route outside the trust gate (ADR-081 §2.5): container and load
  // balancer probes carry no credential, so it answers `{ ok: true }` and nothing
  // else. It builds no org container and reads no database.
  app.get("/health", (_request, response) => {
    response.json({ ok: true });
  });

  // Body parsing is not a decision about trust, but the gate needs the raw bytes to
  // check an inbound webhook's signature, so it runs first on that prefix only.
  app.use(
    "/v1/webhooks",
    express.json({
      limit: "1mb",
      verify: (request, _response, buffer) => {
        (request as express.Request & { rawBody?: Buffer }).rawBody = buffer;
      },
    }),
  );

  const { env } = container;
  app.use(
    requestTrustGate({
      verifier: new HmacWorkloadAssertionVerifier(
        [env.WORKLOAD_ASSERTION_SECRET, env.WORKLOAD_ASSERTION_SECRET_PREVIOUS].filter(
          (secret): secret is string => secret !== undefined,
        ),
      ),
      orgResolver,
      clock,
      resolveSession: (sessionToken, impersonationCookie) =>
        container.resolveSession(sessionToken, impersonationCookie),
      webhookSecretFor: () => env.N8N_WEBHOOK_SECRET,
      auditLogger: container.services.auditLogger,
      logger: container.logger,
    }),
  );

  app.get(
    "/health/details",
    forwardRejections(async (_request, response) => {
      const result = await container.useCases.getSystemHealth.execute();
      if (result.error) {
        response.status(500).json({ ok: false, error: result.error.message });
        return;
      }
      response.json(result.data);
    }),
  );
  app.use("/v1/webhooks", buildWebhooksRouter(container));
  mountRoutes(app);

  app.use(errorHandler(container));
  return app;
};
