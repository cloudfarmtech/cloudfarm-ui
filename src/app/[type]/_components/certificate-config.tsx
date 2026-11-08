"use client";

/* ========================================================================== *
 *  List config — `/certificates` (Security ▸ Certificates)
 * ========================================================================== *
 *
 * A certificate outlives every listener that points at it and is used by several at
 * once, so it gets its own section — the LIST-ONLY shape (no `/certificates/new`, no
 * `[id]` detail route; the detail is `ViewCertificateDialog.tsx`, matching `flavors`,
 * `key-pairs`, `server-groups`, `volume-snapshots`, `instance-snapshots` and `backups`).
 *
 * COLUMN SET: Common name (locked, the row identity) · Status ·
 * Role · Expires · Issuer · Stored name · Added. The common name leads because
 * the stored name is free text, nullable and not unique — it is a column and
 * never the identity (`certificate-cells.tsx`'s header). Status is its own
 * column (never a sub-line under the name), the same placement
 * `key-manager-config.tsx` uses.
 *
 * EXPIRY IS THE LOAD-BEARING COLUMN, and the reason the section's facet
 * exists — "what expires in the next 30 days" has no other surface in the console.
 * The facet and the column both read the SAME shared helper the picker and the
 * import preview use (`certificate-cells.tsx`'s `certificateExpiryTier`), so all
 * three agree about one date.
 *
 * WHAT THIS LIST CANNOT SAY. There is no "in use" column and there cannot be:
 * the key manager registers no consumer record, so nothing on this side knows
 * which listeners point at a certificate. The delete confirm
 * (`certificate-list-controller.tsx`) says exactly that rather than implying
 * a check happened. A column that guessed would be worse than the silence.
 *
 * NO EDIT, ANYWHERE. A stored certificate is immutable; replacing one is a
 * listener-field act, so it is not a row action either — `ViewCertificateDialog`
 * says so instead of offering something that cannot work.
 */

import { toUtcDate, formatDateTime } from "@/lib/format";
import { CertificateIcon } from "@/components/icons";

import { MutedCell } from "./cells";
import {
  CertificateExpiryCell,
  CertificateNameCell,
  CertificateRoleCell,
  CertificateStatusCell,
  certificateExpiryTier,
  certificateRowLabel,
} from "./certificate-cells";
import type { CertificateListRow } from "@/hooks/use-certificate-list";
import type { FilterFieldConfig, ListColumnOf } from "./_lib/list-config";

export const CERTIFICATES_ERROR_SERVICE_LABEL = "key manager";

export const CERTIFICATES_CATALOG_MISSING_TITLE =
  "Key management isn't available in this region";
export const CERTIFICATES_CATALOG_MISSING_MESSAGE =
  "No key manager is deployed here. Your administrator can enable it, or you can switch to a region that has one.";

// The insecure-origin state (`@/lib/secure-context`). Named for the CAUSE the
// operator can act on, not for the missing capability the guard tests: the
// title says what to change, the message says why it is not merely a browser
// quirk to click past. Same non-retryable `ListUnavailable` shape as the
// catalog-missing state above — retrying an unencrypted page reloads an
// unencrypted page.
export const CERTIFICATES_INSECURE_TITLE = "Certificates need a secure connection";
export const CERTIFICATES_INSECURE_MESSAGE =
  "This page is open over an unencrypted connection, so the browser will not do the cryptography certificates require. A certificate's private key must never travel in the clear. Open the console over HTTPS to manage certificates.";

// The same state as a DIALOG-level panel. `ImportCertificateDialog` opens from
// a listener and pool field as well as from this section's header, so it can
// be reached on an insecure origin even when the list itself is gated — both
// certificate dialogs carry their own guard rather than trusting their
// callers. Shorter than the list copy because the dialog names the act.
export const CERTIFICATES_INSECURE_DIALOG_MESSAGE =
  "This page is open over an unencrypted connection, so the browser will not do the cryptography this needs, and a private key must never travel in the clear. Open the console over HTTPS to continue.";
export const CERTIFICATES_INSECURE_SUBMIT_REASON = "Open the console over HTTPS";

// A self-signed certificate's issuer IS its own subject
// (`CertificateFacts.isSelfSigned`, `lib/certificates/facts.ts`) — the
// Issuer column and its free-text facet already have somewhere to put that fact, so it
// reads "Self-signed" here with no extra column or facet.
function certificateIssuer(row: CertificateListRow): string {
  if (row.kind !== "certificate") return "";
  return row.facts.isSelfSigned ? "Self-signed" : row.facts.issuer;
}

/** Name column built separately (`buildCertificateNameColumn`) — it carries
 *  the View-open handler, instance state owned by `CertificatesListView`. */
export function buildCertificateNameColumn(
  onView: (row: CertificateListRow) => void,
): ListColumnOf<CertificateListRow> {
  return {
    key: "cn",
    header: "Common name",
    colClass: "locked",
    sortable: true,
    sortAccessor: (r) => certificateRowLabel(r),
    cell: (r) => <CertificateNameCell row={r} onView={() => onView(r)} />,
  };
}

export const certificateBodyColumns: ListColumnOf<CertificateListRow>[] = [
  {
    key: "status",
    header: "Status",
    colClass: "default",
    sortable: true,
    sortAccessor: (r) => (r.kind === "unreadable" ? "Unreadable" : r.kind === "pending" ? "Awaiting signature" : "Active"),
    cell: (r) => <CertificateStatusCell row={r} />,
  },
  {
    key: "role",
    header: "Role",
    colClass: "default",
    sortable: true,
    sortAccessor: (r) => (r.kind === "pending" ? "" : r.role),
    cell: (r) => <CertificateRoleCell row={r} />,
  },
  {
    key: "expiry",
    header: "Expires",
    colClass: "default",
    sortable: true,
    sortAccessor: (r) => (r.kind === "certificate" ? r.facts.notAfter.getTime() : 0),
    cell: (r) => <CertificateExpiryCell row={r} />,
  },
  {
    key: "issuer",
    header: "Issuer",
    colClass: "default",
    sortable: true,
    sortAccessor: (r) => certificateIssuer(r),
    cell: (r) => <MutedCell value={certificateIssuer(r)} />,
  },
  {
    key: "name",
    header: "Stored name",
    colClass: "default",
    sortable: true,
    sortAccessor: (r) => r.secretName,
    cell: (r) => <MutedCell value={r.secretName} />,
  },
  {
    key: "added",
    header: "Added",
    colClass: "default",
    sortable: true,
    sortAccessor: (r) => (r.added ? toUtcDate(r.added).getTime() : 0),
    cell: (r) => <MutedCell value={r.added ? formatDateTime(r.added) : "—"} />,
  },
];

export const certificateFilterFields: FilterFieldConfig<CertificateListRow>[] = [
  { key: "cn", label: "Common name", freeText: true, getValue: (r) => certificateRowLabel(r) },
  {
    key: "expiry",
    label: "Expiry",
    getValue: (r) => {
      if (r.kind === "pending") return "pending";
      if (r.kind === "unreadable") return "unknown";
      return certificateExpiryTier(r) ?? "unknown";
    },
    options: [
      { value: "expired", label: "Expired" },
      { value: "soon", label: "Expires within 30 days" },
      { value: "ok", label: "Valid" },
      { value: "pending", label: "Awaiting signature" },
    ],
  },
  {
    key: "role",
    label: "Role",
    getValue: (r) => (r.kind === "pending" ? "" : r.role),
    options: [
      { value: "server", label: "Server" },
      { value: "ca", label: "Authority" },
    ],
  },
  { key: "issuer", label: "Issuer", freeText: true, getValue: (r) => certificateIssuer(r) },
];

export const CERTIFICATES_TITLE = "Certificates";
export const CERTIFICATES_SUBTITLE = "TLS certificates for load balancer termination.";
export const CERTIFICATES_ICON = CertificateIcon;
export const CERTIFICATES_EMPTY_TITLE = "No certificates yet";
// Names every way out of the empty state — import, authority-signed, self-signed — since
// the console can issue a certificate itself.
export const CERTIFICATES_EMPTY_MESSAGE =
  "Import a certificate you already hold, or create a new one signed by an authority or self-signed for staging and internal services. A listener that terminates TLS needs one before it can serve.";
export const CERTIFICATES_EMPTY_FILTERED_TEXT = "No certificates match your filters";
export const CERTIFICATES_FILTER_PLACEHOLDER = "Filter by common name, expiry, role…";

export const CERTIFICATES_NUMERIC_SORT_KEYS = ["expiry", "added"];

export function defaultCertificateSort(a: CertificateListRow, b: CertificateListRow): number {
  const at = a.added ? toUtcDate(a.added).getTime() : 0;
  const bt = b.added ? toUtcDate(b.added).getTime() : 0;
  return bt - at;
}
