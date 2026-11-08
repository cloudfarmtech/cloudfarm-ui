import * as React from "react";
import { useRouter } from "next/navigation";
import { getSession, type StoredSession } from "@/lib/auth";

/**
 * Client-only session gate for authenticated (detail) pages: reads the stored
 * session once on mount and redirects to /login if none is present. Callers
 * keep their own post-gate guard (`if (!resolved || !session) return null`) and
 * their own `admin` derivation (which varies: URL flag vs. role check).
 */
export function useAuthenticatedSession(): {
  session: StoredSession | null;
  resolved: boolean;
} {
  const router = useRouter();
  const [session, setSession] = React.useState<StoredSession | null>(null);
  const [resolved, setResolved] = React.useState(false);

  React.useEffect(() => {
    const stored = getSession();
    if (!stored) {
      router.replace("/login");
      return;
    }
    // eslint-disable-next-line react-hooks/set-state-in-effect -- one-time client-only mount hydration from localStorage
    setSession(stored);
    setResolved(true);
  }, [router]);

  return { session, resolved };
}
