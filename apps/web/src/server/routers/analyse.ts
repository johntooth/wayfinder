import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { authenticatedProcedure, canOversee, router, type TrpcContext } from "../trpc";
import { toTrpcError } from "../trpc-errors";
import { viewerIsSessionApprover } from "./session";

// Step ids are UUIDs; anything else is refused here rather than reaching the
// uuid column as a server error.
const stepInput = z.object({ sessionId: z.string().guid(), nodeId: z.string().guid() });

const accessDenied = () => new TRPCError({ code: "FORBIDDEN", message: "Access denied." });

type AuthenticatedContext = TrpcContext & { userId: string };

const sessionOwnerIdOf = async (ctx: AuthenticatedContext, sessionId: string): Promise<string> => {
  const session = await ctx.container.repos.sessions.findById(sessionId);
  if (session.error) throw toTrpcError(session.error);
  if (!session.data) throw new TRPCError({ code: "NOT_FOUND", message: "Session not found." });
  return session.data.userId;
};

// Knowing a session id is not authorisation: the owner, an admin and an
// approver of the session may read an analysis (the approver is signing off on it).
const assertCanRead = async (ctx: AuthenticatedContext, sessionId: string): Promise<void> => {
  const ownerId = await sessionOwnerIdOf(ctx, sessionId);
  if (canOversee(ctx) || ownerId === ctx.userId) return;
  if (await viewerIsSessionApprover(ctx.container, ctx.userId, sessionId)) return;
  throw accessDenied();
};

const assertCanCorrect = async (ctx: AuthenticatedContext, sessionId: string): Promise<void> => {
  const ownerId = await sessionOwnerIdOf(ctx, sessionId);
  if (canOversee(ctx) || ownerId === ctx.userId) return;
  throw accessDenied();
};

export const analyseRouter = router({
  getResult: authenticatedProcedure.input(stepInput).query(async ({ ctx, input }) => {
    await assertCanRead(ctx, input.sessionId);
    const result = await ctx.container.useCases.getAnalyseResult.execute(input);
    if (result.error) throw toTrpcError(result.error);
    return result.data;
  }),

  overrideVerdict: authenticatedProcedure
    .input(
      stepInput.extend({
        recordId: z.string().guid(),
        ruleId: z.string().min(1),
        verdict: z.string().min(1),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      await assertCanCorrect(ctx, input.sessionId);
      const editor = await ctx.container.repos.users.findById(ctx.userId);
      const editorLabel = editor.data?.name ?? editor.data?.email ?? "a reviewer";
      const result = await ctx.container.useCases.overrideVerdict.execute({
        ...input,
        editorUserId: ctx.userId,
        editorLabel,
      });
      if (result.error) throw toTrpcError(result.error);
      return { ok: true as const };
    }),
});
