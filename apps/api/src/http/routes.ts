import type { Express } from "express";
import { bridgeRouteHandler, type RouteHandler } from "./fetch-bridge";
import * as approvalsApprovalidEvidence from "./approvals/[approvalId]/evidence/route";
import * as authCert from "./auth/cert/route";
import * as authTestSession from "./auth/test-session/route";
import * as authAll from "./auth/[...all]/route";
import * as brandingLogo from "./branding/logo/route";
import * as chatSessionidStream from "./chat/[sessionId]/stream/route";
import * as chatSessionidUploads from "./chat/[sessionId]/uploads/route";
import * as chatSessionidUploadsUploadid from "./chat/[sessionId]/uploads/[uploadId]/route";
import * as devLogin from "./dev-login/route";
import * as documentsDocumentid from "./documents/[documentId]/route";
import * as flowsImport from "./flows/import/route";
import * as flowsIdContextDocs from "./flows/[id]/context-docs/route";
import * as flowsIdExport from "./flows/[id]/export/route";
import * as flowsIdNodesNodeidTemplate from "./flows/[id]/nodes/[nodeId]/template/route";
import * as flowsIdNodesNodeidTemplateAnalyse from "./flows/[id]/nodes/[nodeId]/template/analyse/route";
import * as flowsIdNodesNodeidTemplateDraft from "./flows/[id]/nodes/[nodeId]/template/draft/route";
import * as impersonationExtend from "./impersonation/extend/route";
import * as impersonationStart from "./impersonation/start/route";
import * as impersonationStop from "./impersonation/stop/route";
import * as sessionsSessionidAnalyseNodeidEvidenceTable from "./sessions/[sessionId]/analyse/[nodeId]/evidence-table/route";
import * as sessionsSessionidEvents from "./sessions/[sessionId]/events/route";
import * as signingCscCallback from "./signing/csc/callback/route";
import * as synthesiseDocumentsDocumentid from "./synthesise/documents/[documentId]/route";
import * as synthesiseRunsRunidArtifactsArtifact from "./synthesise/runs/[runId]/artifacts/[artifact]/route";
import * as testAiScript from "./test/ai-script/route";
import * as testNotifications from "./test/notifications/route";
import * as testSeed from "./test/seed/route";
import * as testTeardown from "./test/teardown/route";
import * as testWatchSource from "./test/watch-source/route";
import * as triggersFlowid from "./triggers/[flowId]/route";
import * as trpcTrpc from "./trpc/[trpc]/route";

const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"] as const;
type RouteModule = Partial<Record<(typeof METHODS)[number], RouteHandler>>;
interface RouteDefinition {
  readonly path: string;
  readonly module: RouteModule;
}

// Every handler that used to be a Next.js route file, at the same path. Specific
// paths precede the `/api/auth/*` catch-all so Express reaches them first.
export const ROUTES: readonly RouteDefinition[] = [
  { path: "/api/approvals/:approvalId/evidence", module: approvalsApprovalidEvidence },
  { path: "/api/auth/cert", module: authCert },
  { path: "/api/auth/test-session", module: authTestSession },
  { path: "/api/auth/*", module: authAll },
  { path: "/api/branding/logo", module: brandingLogo },
  { path: "/api/chat/:sessionId/stream", module: chatSessionidStream },
  { path: "/api/chat/:sessionId/uploads", module: chatSessionidUploads },
  { path: "/api/chat/:sessionId/uploads/:uploadId", module: chatSessionidUploadsUploadid },
  { path: "/api/dev-login", module: devLogin },
  { path: "/api/documents/:documentId", module: documentsDocumentid },
  { path: "/api/flows/import", module: flowsImport },
  { path: "/api/flows/:id/context-docs", module: flowsIdContextDocs },
  { path: "/api/flows/:id/export", module: flowsIdExport },
  { path: "/api/flows/:id/nodes/:nodeId/template", module: flowsIdNodesNodeidTemplate },
  { path: "/api/flows/:id/nodes/:nodeId/template/analyse", module: flowsIdNodesNodeidTemplateAnalyse },
  { path: "/api/flows/:id/nodes/:nodeId/template/draft", module: flowsIdNodesNodeidTemplateDraft },
  { path: "/api/impersonation/extend", module: impersonationExtend },
  { path: "/api/impersonation/start", module: impersonationStart },
  { path: "/api/impersonation/stop", module: impersonationStop },
  { path: "/api/sessions/:sessionId/analyse/:nodeId/evidence-table", module: sessionsSessionidAnalyseNodeidEvidenceTable },
  { path: "/api/sessions/:sessionId/events", module: sessionsSessionidEvents },
  { path: "/api/signing/csc/callback", module: signingCscCallback },
  { path: "/api/synthesise/documents/:documentId", module: synthesiseDocumentsDocumentid },
  { path: "/api/synthesise/runs/:runId/artifacts/:artifact", module: synthesiseRunsRunidArtifactsArtifact },
  { path: "/api/test/ai-script", module: testAiScript },
  { path: "/api/test/notifications", module: testNotifications },
  { path: "/api/test/seed", module: testSeed },
  { path: "/api/test/teardown", module: testTeardown },
  { path: "/api/test/watch-source", module: testWatchSource },
  { path: "/api/triggers/:flowId", module: triggersFlowid },
  { path: "/api/trpc/:trpc", module: trpcTrpc },
];

export const mountRoutes = (app: Express): void => {
  for (const route of ROUTES) {
    for (const method of METHODS) {
      const handler = route.module[method];
      if (!handler) continue;
      app[method.toLowerCase() as Lowercase<typeof method>](route.path, bridgeRouteHandler(handler));
    }
  }
};
