"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";

import { getSession, type StoredSession } from "@/lib/auth";
import { ConsoleShell } from "@/components/console/ConsoleShell";
import { OverviewClient } from "./_components/OverviewClient";

/**
 * Console home (`/`) — the post-login Overview. Mirrors the login/auth model:
 * the scoped session lives in the skyline httpOnly cookie, with a non-secret
 * snapshot in sessionStorage (see src/lib/auth.ts). With no snapshot we send the
 * user to /login; otherwise we render the Overview inside the console shell.
 */
export default function HomePage() {
  const router = useRouter();
  const [session, setSession] = useState<StoredSession | null>(null);
  const [resolved, setResolved] = useState(false);

  useEffect(() => {
    const stored = getSession();
    if (!stored) {
      router.replace("/login");
      return;
    }
    setSession(stored);
    setResolved(true);
  }, [router]);

  if (!resolved || !session) return null;

  return (
    <ConsoleShell session={session}>
      <OverviewClient session={session} />
    </ConsoleShell>
  );
}
