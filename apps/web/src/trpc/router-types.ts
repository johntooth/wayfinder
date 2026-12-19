import type { inferRouterOutputs } from "@trpc/server";
import type { AppRouter } from "./app-router";

// What the UI receives from the API, read off the router itself rather than
// imported from the application layer the web app may not depend on (ADR-079 §2).
export type RouterOutputs = inferRouterOutputs<AppRouter>;

export type DecisionChecks = RouterOutputs["approval"]["decisionChecks"];
export type SeparationNotice = NonNullable<RouterOutputs["approval"]["suggest"]["separation"]>;
export type SessionSummary = RouterOutputs["analytics"]["flowDeepDive"]["sessionSummary"];
