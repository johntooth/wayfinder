import { Router, type Request, type Response } from "express";
import { z } from "zod";
import type { Container } from "~api/lib/container";
import { forwardRejections } from "~api/lib/forward-rejections";

const callbackSchema = z.object({
  correlationId: z.string().optional(),
  nodeId: z.string().min(1),
  status: z.enum(["completed", "pending_approval", "failed"]),
  data: z.record(z.string(), z.unknown()).default({}),
  message: z.string().optional(),
});

// The caller's HMAC signature was already verified, against the resolved org's own
// secret, by the trust gate this router sits behind (ADR-081 §2.4).
export const buildWebhooksRouter = (container: Container): Router => {
  const router = Router();
  const { useCases } = container;

  router.post(
    "/n8n/:sessionId",
    forwardRejections(async (req: Request, res: Response): Promise<void> => {
      const parsed = callbackSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: "Malformed callback body." });
        return;
      }

      const result = await useCases.applyAutoNodeResult.execute({
        sessionId: req.params.sessionId ?? "",
        correlationId: parsed.data.correlationId,
        nodeId: parsed.data.nodeId,
        status: parsed.data.status,
        data: parsed.data.data,
        message: parsed.data.message,
      });

      if (result.error) {
        res.status(500).json({ error: result.error });
        return;
      }

      // A stale or duplicate callback is acknowledged (idempotent) but not acted on.
      if (!result.data.applied) {
        res.status(200).json({ data: { ignored: true } });
        return;
      }

      res.status(200).json({ data: { applied: true, advanced: result.data.advanced } });
    }),
  );

  return router;
};
