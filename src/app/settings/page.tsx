"use client";

import { useAuthenticatedSession } from "@/hooks/use-authenticated-session";
import { useUserProfile } from "@/hooks/use-user-profile";

import { ProfilePanel } from "./_components/ProfilePanel";
import styles from "./_components/settings.module.css";

/**
 * Profile — read-only "who am I" section of the /settings account zone.
 *
 * The shell (SettingsShell) owns the page header + nav rail; this page owns only
 * the section body. Session is the floor: name / domain / default project /
 * projects / roles come from the session snapshot (no fetch). `useUserProfile`
 * adds only the email via a best-effort enrich; its loading / retry state is
 * scoped to the Email row inside ProfilePanel, never the whole section.
 */
export default function SettingsProfilePage() {
  // Read after mount, never during render: `getSession()` reads sessionStorage,
  // which is empty on the server, so a render-time read makes the server and the
  // hydrating client disagree about what this page shows.
  const { session } = useAuthenticatedSession();
  const { email, enrichState, refetch } = useUserProfile();

  // The shell guards the session (redirects to /login without one), so children
  // only mount once it resolves. This guard is a belt-and-braces SSR/type fence.
  if (!session) return null;

  const projects = session.projects ?? [];
  const defaultProject =
    projects.find((p) => p.id === session.defaultProjectId)?.name ?? null;

  return (
    <div className={styles.section}>
      <h2 className={styles.sectionTitle}>Profile</h2>
      <p className={styles.sectionLead}>
        Display name, email, and the projects this account can reach.
      </p>
      <ProfilePanel
        name={session.user.name}
        domain={session.user.domain.name}
        defaultProject={defaultProject}
        projects={projects}
        roles={session.roles ?? []}
        email={email}
        enrichState={enrichState}
        onRetry={refetch}
      />
    </div>
  );
}
