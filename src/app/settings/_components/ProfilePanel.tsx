"use client";

/**
 * ProfilePanel — the read-only "who am I" body of the /settings Profile tab.
 *
 * PURE presentational: every value arrives as a prop, so the panel has no hooks
 * and no session/query access of its own (page.tsx wires `getSession()` +
 * `useUserProfile()` and hands the resolved values in). This keeps the required
 * unit test mock-free — see ProfilePanel.test.tsx.
 *
 * Identity edit is admin-only, so this renders NO edit affordances.
 *
 * Session is the floor: Name / Domain / Default project / Projects / Roles come
 * straight from the session snapshot and always render. Only Email sits behind
 * the enrich query, so ONLY the Email row carries loading / retry state — an
 * enrich failure degrades that one row, never the whole panel (see
 * CONTRIBUTING.md, "Required states").
 *
 * Field order is Name · Email · Domain · Default project · Projects · Roles. None
 * of the shared canonical fields (Status/Description/Tags/Created/AZ) apply here,
 * so the standard slot order imposes nothing.
 *
 * Profile is a bordered card with row dividers and a wider (160px) label column —
 * an intentional divergence from the standard patterns/FieldRow look (140px, no
 * card), so the rows are inlined here with the panel's own module classes rather
 * than reaching into FieldRow's grid.
 */

import type { ReactNode } from "react";

import { Button } from "@/components/ui/button";
import { InlineSkeleton } from "@/components/patterns/InlineSkeleton";
import { RefreshIcon } from "@/components/icons";
import type { ProfileEnrichState } from "@/hooks/use-user-profile";

import styles from "./ProfilePanel.module.css";

const EM_DASH = "—";

export interface ProfilePanelProps {
  /** Display name (session.user.name). */
  name: string;
  /** Domain name (session.user.domain.name). */
  domain: string;
  /** Resolved default-project name, or null when unset / not in reach list. */
  defaultProject: string | null;
  /** Projects this account can reach (session.projects). */
  projects: ReadonlyArray<{ id: string; name: string }>;
  /** Role names on the current scope (session.roles). */
  roles: ReadonlyArray<string>;
  /** Account email from the enrich read; null when unset or not yet loaded. */
  email: string | null;
  /** Lifecycle of the Email enrich query. */
  enrichState: ProfileEnrichState;
  /** Retry the Email enrich read. */
  onRetry: () => void;
}

/** Value node for the Email row across its loading / error / ready states. */
function EmailValue({
  email,
  enrichState,
  onRetry,
}: Pick<ProfilePanelProps, "email" | "enrichState" | "onRetry">) {
  if (enrichState === "loading") {
    return <InlineSkeleton className={styles.emailSkeleton} data-testid="email-loading" />;
  }
  if (enrichState === "error") {
    return (
      <span className={styles.enrichError} role="alert">
        Couldn’t load email
        <Button
          variant="ghost"
          size="sm"
          onClick={onRetry}
          iconLeft={<RefreshIcon size={14} strokeWidth={1.7} />}
        >
          Retry
        </Button>
      </span>
    );
  }
  return <span>{email}</span>;
}

/** One label/value row inside the Profile card (uppercase muted label · body value). */
function ProfileRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className={styles.row}>
      <span className={styles.rowLabel}>{label}</span>
      <div className={styles.rowValue}>{children}</div>
    </div>
  );
}

export function ProfilePanel({
  name,
  domain,
  defaultProject,
  projects,
  roles,
  email,
  enrichState,
  onRetry,
}: ProfilePanelProps) {
  // "Email (if available)": once the enrich has resolved and there is no email,
  // omit the row entirely rather than render a blank/em-dash value.
  const showEmailRow = enrichState !== "ready" || email != null;

  return (
    <div className={styles.card}>
      <ProfileRow label="Name">{name}</ProfileRow>

      {showEmailRow && (
        <ProfileRow label="Email">
          <EmailValue email={email} enrichState={enrichState} onRetry={onRetry} />
        </ProfileRow>
      )}

      <ProfileRow label="Domain">{domain}</ProfileRow>

      <ProfileRow label="Default project">
        {defaultProject ?? <span className={styles.muted}>{EM_DASH}</span>}
      </ProfileRow>

      <ProfileRow label="Projects">
        {projects.length > 0 ? (
          <div className={styles.stack}>
            {projects.map((p) => (
              <span key={p.id}>{p.name}</span>
            ))}
          </div>
        ) : (
          <span className={styles.muted}>{EM_DASH}</span>
        )}
      </ProfileRow>

      <ProfileRow label="Roles">
        {roles.length > 0 ? roles.join(", ") : <span className={styles.muted}>{EM_DASH}</span>}
      </ProfileRow>
    </div>
  );
}
