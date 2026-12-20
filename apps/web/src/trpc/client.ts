"use client";

import { createTRPCReact } from "@trpc/react-query";
import type { AppRouter } from "@/trpc/app-router";

export const trpc = createTRPCReact<AppRouter>();
