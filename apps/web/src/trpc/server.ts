import "server-only";
import { createTRPCClient, httpBatchLink } from "@trpc/client";
import { createHydrationHelpers } from "@trpc/react-query/rsc";
import { headers as requestHeaders } from "next/headers";
import { cache } from "react";
import superjson from "superjson";
import { readApiConnection } from "@/lib/api-connection";
import { createQueryClient } from "@/lib/query-client";
import { mintWorkloadAssertion } from "@/lib/workload-assertion";
import type { AppRouter } from "./app-router";

export const getQueryClient = cache(createQueryClient);

// Built per call: the assertion lives 60 seconds, so a link created once would
// start failing a minute after it was made (ADR-081 §2.1).
export const buildApiHeaders = async (): Promise<Record<string, string>> => {
  const incoming = await requestHeaders();
  const host = incoming.get("host") ?? "";
  const { secret } = readApiConnection();

  const forwarded: Record<string, string> = {
    "x-workload-assertion": await mintWorkloadAssertion({ secret, host }),
    "x-wayfinder-host": host,
  };
  const cookie = incoming.get("cookie");
  if (cookie) forwarded.cookie = cookie;
  const forwardedFor = incoming.get("x-forwarded-for");
  if (forwardedFor) forwarded["x-forwarded-for"] = forwardedFor;
  return forwarded;
};

// A server component's view of the API: the same typed procedures the browser
// calls, over HTTP, as the visitor (ADR-079 §2).
export const createApiClient = () =>
  createTRPCClient<AppRouter>({
    links: [
      httpBatchLink({
        url: `${readApiConnection().origin}/api/trpc`,
        transformer: superjson,
        headers: buildApiHeaders,
      }),
    ],
  });

type ApiClient = ReturnType<typeof createApiClient>;

// `createHydrationHelpers` calls `caller.some.procedure(input)`; an HTTP client
// exposes `.query(input)` instead, so each call is translated.
const asCaller = (client: ApiClient): Parameters<typeof createHydrationHelpers<AppRouter>>[0] => {
  const at = (path: readonly string[]): unknown =>
    new Proxy(() => undefined, {
      get: (_target, key) => (typeof key === "string" ? at([...path, key]) : undefined),
      apply: (_target, _thisArgument, [input]) => {
        const procedure = path.reduce<Record<string, unknown>>(
          (node, key) => node[key] as Record<string, unknown>,
          client as unknown as Record<string, unknown>,
        ) as { query: (input: unknown) => Promise<unknown> };
        return procedure.query(input);
      },
    });
  return at([]) as Parameters<typeof createHydrationHelpers<AppRouter>>[0];
};

export const createServerHelpers = async () =>
  createHydrationHelpers<AppRouter>(asCaller(createApiClient()), getQueryClient);
