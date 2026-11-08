"use client";

/**
 * providers.tsx — client-side context providers for the App Router tree.
 *
 * Wires the TanStack Query client (all async server state goes through TanStack
 * Query; see CONTRIBUTING.md, "Stack and layout"). Mounted once in the root layout.
 */

import { useEffect } from "react";
import { QueryClientProvider } from "@tanstack/react-query";
import { getQueryClient } from "@/lib/query-client";
import { evictMigratedToken } from "@/lib/auth";
import { TooltipProvider } from "@/components/ui/tooltip";
import { Toaster } from "@/components/ui/sonner";
import { OperationToaster } from "@/lib/notifications";
import { TransferTrayHost } from "@/components/patterns/TransferTrayHost";

export function Providers({ children }: { children: React.ReactNode }) {
  const queryClient = getQueryClient();

  // MIGRATION EVICTION, once per app start (not per navigation): a browser
  // signed in on a build before the token moved to an HttpOnly cookie may still
  // have a raw keystone token sitting in localStorage, and nothing else removes
  // it because persistSession() does not write it. Mounted here because this
  // tree covers every route, including /login. See the matching eviction in
  // `clearSession()` (src/lib/auth.ts) for the sign-out path; delete both once
  // no browser can still hold such a token.
  useEffect(() => {
    evictMigratedToken();
  }, []);

  return (
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>{children}</TooltipProvider>
      {/* Global toast surface: one sonner host + the store→sonner subscriber. */}
      <Toaster />
      <OperationToaster />
      {/* Transfers belong to the SESSION, not to a page: an upload started in
          one bucket stays visible after the operator navigates away. */}
      <TransferTrayHost />
    </QueryClientProvider>
  );
}
