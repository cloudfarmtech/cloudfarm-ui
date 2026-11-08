import * as React from "react";
import { getSession, isAdminRoles, type StoredSession } from "@/lib/auth";

/**
 * One-time client-only snapshot of the stored session for list surfaces — no
 * redirect (unauthenticated lists just render empty/role-gated). Shared so a
 * screen does not hand-roll its own `useState + useEffect(getSession)` hydration.
 * `admin` is derived so admin-only call sites need only `.admin`.
 */
export function useSessionSnapshot(): {
  session: StoredSession | null;
  admin: boolean;
} {
  const [session, setSession] = React.useState<StoredSession | null>(null);
  React.useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- one-time client-only mount hydration from the session snapshot
    setSession(getSession());
  }, []);
  return { session, admin: isAdminRoles(session?.roles) };
}
