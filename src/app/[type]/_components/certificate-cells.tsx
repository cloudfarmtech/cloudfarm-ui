"use client";

/**
 * certificate-cells.tsx — the cells `/certificates` draws that no shared cell
 * already covers: the identity cell, the status indicator, the role badge and
 * the expiry cell. Mirrors `key-manager-cells.tsx`'s shape.
 *
 * ROW IDENTITY: the common name leads, because the stored name is free text, nullable and not
 * unique. A row with no parsed common name — an unreadable payload, or a pending signing
 * request — leads with its OWN stored name instead; the Status column says which case it is.
 */

import * as React from "react";

import { Badge } from "@/components/ui/badge";
import { StatusIndicator } from "@/components/patterns/status-indicator";
import { isExpired, expiresWithinDays, daysUntilExpiry } from "@/lib/certificates";
import { RENEWAL_WINDOW_DAYS } from "@/components/patterns/CertificatePicker";
import { Glyph } from "@/components/icons";
import type { CertificateListRow } from "@/hooks/use-certificate-list";

import styles from "./certificate.module.css";
import { ClipTooltip, useClipped } from "@/components/patterns/clip-tooltip";

export const CERTIFICATE_ROLE_LABEL: Record<"server" | "ca", string> = {
  server: "Server",
  ca: "Authority",
};

/** The row's lead name: the parsed common name, or the stored name when there
 *  is no certificate to read one off — never both, never neither. */
export function certificateRowLabel(row: CertificateListRow): string {
  if (row.kind === "certificate") return row.facts.commonName;
  if (row.kind === "pending") return row.secretName;
  return row.secretName;
}

export function CertificateNameCell({
  row,
  onView,
}: {
  row: CertificateListRow;
  onView: () => void;
}) {
  const label = certificateRowLabel(row);
  const [ref, clipped] = useClipped<HTMLButtonElement>(label);
  return (
    <ClipTooltip text={label} clipped={clipped}>
      <button
        ref={ref}
        type="button"
        className={`cf-resource-link ${styles.nameButton}`}
        onClick={(e) => {
          e.stopPropagation();
          onView();
        }}
      >
        {label}
      </button>
    </ClipTooltip>
  );
}

/**
 * Status is its own column, never a sub-line under the name: a stored
 * certificate is active and usable, a signing request is awaiting a
 * signature, or a payload could not be read. `StatusIndicator`'s vocabulary
 * has no `action-required` kind of its own — "awaiting signature" renders
 * through `warning`, the same kind the shared component's own header
 * documents as the action-required carrier.
 *
 * "Active" is the healthy label. It reads as the state of the certificate, not of
 * the row — and it is NOT Barbican's own `status` field, which is `ACTIVE` on
 * every secret including one whose payload cannot be parsed (see
 * `BarbicanSecret.status` in `src/lib/openstack/barbican.ts`). This column stays
 * derived from the parse.
 */
export function CertificateStatusCell({ row }: { row: CertificateListRow }) {
  if (row.kind === "unreadable") {
    return <StatusIndicator kind="error" label="Unreadable" size="sm" />;
  }
  if (row.kind === "pending") {
    return <StatusIndicator kind="warning" label="Awaiting signature" size="sm" />;
  }
  return <StatusIndicator kind="success" label="Active" size="sm" />;
}

export function CertificateRoleCell({ row }: { row: CertificateListRow }) {
  if (row.kind === "pending") return <span className={styles.muted}>—</span>;
  return (
    <Badge tone="neutral" size="sm">
      {CERTIFICATE_ROLE_LABEL[row.role]}
    </Badge>
  );
}

/** `"expired"` | `"soon"` | `"ok"` from the SAME shared helper the picker and
 *  the import preview use (`isExpired`/`expiresWithinDays`,
 *  `RENEWAL_WINDOW_DAYS` re-exported off `CertificatePicker.tsx`), so this
 *  list can never disagree with either about what "soon" means. */
export function certificateExpiryTier(
  row: CertificateListRow,
  now: Date = new Date(),
): "expired" | "soon" | "ok" | null {
  if (row.kind !== "certificate") return null;
  if (isExpired(row.facts, now)) return "expired";
  if (expiresWithinDays(row.facts, RENEWAL_WINDOW_DAYS, now)) return "soon";
  return "ok";
}

export function CertificateExpiryCell({
  row,
  now = new Date(),
}: {
  row: CertificateListRow;
  now?: Date;
}) {
  if (row.kind === "pending") {
    // `hourglass` marks a signing request awaiting signature. Decorative — the text
    // carries the meaning, so the glyph stays out of the accessible name.
    return (
      <span className={`${styles.muted} inline-flex items-center gap-[var(--space-1)]`}>
        <Glyph name="hourglass" size={13} strokeWidth={1.7} />
        Not signed yet
      </span>
    );
  }
  if (row.kind === "unreadable") {
    return <span className={styles.muted}>Unknown</span>;
  }
  const date = row.facts.notAfter.toLocaleDateString("en-GB", {
    day: "2-digit",
    month: "short",
    year: "numeric",
  });
  const tier = certificateExpiryTier(row, now);
  const dateNode = <span className={styles.expiryDate}>{date}</span>;
  if (tier === "ok" || tier == null) return dateNode;
  if (tier === "expired") {
    return (
      <span className={styles.expiryCell}>
        {dateNode}
        <Badge tone="danger" size="sm">
          <Glyph name="alert" size={12} strokeWidth={1.9} />
          Expired
        </Badge>
      </span>
    );
  }
  const days = daysUntilExpiry(row.facts, now);
  return (
    <span className={styles.expiryCell}>
      {dateNode}
      <Badge tone="warning" size="sm">
        <Glyph name="clock" size={12} strokeWidth={1.9} />
        {days}d
      </Badge>
    </span>
  );
}
