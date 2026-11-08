"use client";

/**
 * ViewCertificateDialog — the read-only detail for Security ▸ Certificates.
 * There is no detail route for a certificate; this dialog IS the detail surface, matching
 * `ViewFlavorDialog`/`ViewKeyPairDialog`.
 *
 * THREE BRANCHES, one per row shape the list already draws:
 *   - a healthy, parsed certificate — every public fact this product reads;
 *   - an unreadable payload — the notice says the parse failed IN PLACE OF
 *     the rows, rather than printing a row of dashes for facts this console
 *     never had;
 *   - a pending signing request — the private key is stored, the request is
 *     ready, and nothing terminates TLS until the signed certificate comes
 *     back. A signing request in progress is a Barbican CONTAINER, read
 *     alongside `listSecrets()` and turned into this branch's shape in
 *     `use-certificate-list.ts`.
 *
 * NEVER a Barbican `secret_ref`: the technical zone's "Certificate ID" is
 * `row.id`, the UUID `secretId()` already parsed out of it — the same field
 * `key-manager-config.tsx`'s own "ID" column copies, never the fully-qualified
 * URL naming Barbican's own host.
 *
 * NO EDIT AFFORDANCE, and none is withheld: a stored certificate is
 * immutable. The `note` on every branch says so instead of offering something
 * that cannot work.
 */

import { Badge } from "@/components/ui/badge";
import { ViewDialog, type ViewDialogRow } from "@/components/patterns/ViewDialog";
import { AttributeMarker } from "@/components/patterns/AttributeMarker";
import { CertificateIcon, Glyph } from "@/components/icons";
import { daysUntilExpiry, formatDaysRemaining } from "@/lib/certificates";

import { CERTIFICATE_ROLE_LABEL, certificateExpiryTier, certificateRowLabel } from "./certificate-cells";
import type { CertificateListRow } from "@/hooks/use-certificate-list";

const REPLACE_NOTE =
  "A stored certificate can’t be edited. To replace it, import a new certificate and point the listener field at it.";

interface ViewCertificateDialogProps {
  open: boolean;
  onClose: () => void;
  row: CertificateListRow | null;
  /** Opens `NewCertificateDialog` in `mode="complete"` for this row. */
  onCompleteSigning?: () => void;
}

export function ViewCertificateDialog({
  open,
  onClose,
  row,
  onCompleteSigning,
}: ViewCertificateDialogProps) {
  if (!row) {
    return <ViewDialog open={open} onOpenChange={(o) => { if (!o) onClose(); }} resourceType="certificates" rows={[]} />;
  }

  const subject = certificateRowLabel(row);

  if (row.kind === "unreadable") {
    const rows: ViewDialogRow[] = [
      { label: "Stored name", value: row.secretName },
      { label: "Added", type: "datetime", value: row.added ? new Date(row.added).toISOString() : null },
    ];
    return (
      <ViewDialog
        open={open}
        onOpenChange={(o) => { if (!o) onClose(); }}
        resourceType="certificates"
        subject={subject}
        icon={<CertificateIcon size={20} strokeWidth={1.6} aria-hidden="true" />}
        notice="The stored payload couldn’t be read, so none of the certificate’s own fields are available. It can still be selected, because the load balancer reads it directly."
        noticeTone="warning"
        rows={rows}
        technical={[{ label: "Certificate ID", value: row.id, copyLabel: "Copy certificate ID" }]}
        note={REPLACE_NOTE}
      />
    );
  }

  if (row.kind === "pending") {
    const rows: ViewDialogRow[] = [
      { label: "Common name", value: row.commonName },
      {
        label: "Subject alternative names",
        type: "mono",
        span: 2,
        value: row.subjectAltNames.join(", ") || "None",
      },
      { label: "Requested", type: "datetime", value: row.added ? new Date(row.added).toISOString() : null },
    ];
    return (
      <ViewDialog
        open={open}
        onOpenChange={(o) => { if (!o) onClose(); }}
        resourceType="signing request"
        subject={subject}
        // `scroll` — the CSR document mark, not the certificate mark: this row
        // IS the in-flight request, not yet a certificate.
        icon={<Glyph name="scroll" size={20} strokeWidth={1.6} aria-hidden="true" />}
        notice="The private key is stored and the request is ready to send. Nothing terminates TLS until the signed certificate is imported back."
        rows={rows}
        commands={row.csrPem ? [{ label: "Signing request", value: row.csrPem, copyLabel: "certificate signing request" }] : undefined}
        primary={{
          label: "Complete signing",
          icon: <Glyph name="check" size={16} strokeWidth={1.9} aria-hidden="true" />,
          onClick: () => onCompleteSigning?.(),
        }}
        technical={[{ label: "Record ID", value: row.id, copyLabel: "Copy record ID" }]}
        note="The private key is never shown or downloadable. It is paired with the signed certificate here."
      />
    );
  }

  const now = new Date();
  const tier = certificateExpiryTier(row, now);
  const daysRemaining = daysUntilExpiry(row.facts, now);
  const untilValue = (
    <span style={{ display: "inline-flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
      {row.facts.notAfter.toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric" })}
      {tier === "expired" ? (
        <Badge tone="danger" size="sm">Expired</Badge>
      ) : tier === "soon" ? (
        <Badge tone="warning" size="sm">
          Expires in {formatDaysRemaining(daysRemaining)}
        </Badge>
      ) : null}
    </span>
  );

  const rows: ViewDialogRow[] = [
    {
      label: "Subject alternative names",
      type: row.facts.subjectAltNames.length ? "mono" : "text",
      value: row.facts.subjectAltNames.length ? row.facts.subjectAltNames.join(", ") : "None",
    },
    {
      label: "Issuer",
      // Self-signed reads the same "Self-signed" word the list's Issuer
      // column shows (`certificate-config.tsx`'s `certificateIssuer`,
      // `CertificateFacts.isSelfSigned`), qualified here with an
      // `AttributeMarker` — never a banner, since the fact belongs to the
      // record and outlives the dialog that offered it.
      value: row.facts.isSelfSigned ? (
        <span style={{ display: "inline-flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
          Self-signed
          <AttributeMarker
            label="Untrusted"
            reason="Clients don’t trust a self-signed certificate unless they explicitly trust it. Use self-signed certificates for staging or internal services."
            size="md"
          />
        </span>
      ) : (
        row.facts.issuer
      ),
    },
    // The CA explanation sits in the row's own `hint` slot rather than inlined
    // into the value.
    row.role === "ca"
      ? {
          label: "Role",
          value: CERTIFICATE_ROLE_LABEL.ca,
          hint: "Validates client certificates. Not served to clients.",
        }
      : { label: "Role", value: CERTIFICATE_ROLE_LABEL.server },
    { label: "Valid from", type: "datetime", value: row.facts.notBefore.toISOString() },
    { label: "Valid until", value: untilValue },
    { label: "Additional certificates", type: "count", value: String(row.chainCount) },
    // A missing `created` timestamp renders absent, never the certificate's own
    // `notAfter` (a wrong value under the "Added" label). `ValueCell`'s
    // datetime type turns `null` into the shared `MissDash`, the same as every
    // other absent scalar in this product.
    { label: "Added", type: "datetime", value: row.added ? new Date(row.added).toISOString() : null },
  ];

  return (
    <ViewDialog
      open={open}
      onOpenChange={(o) => { if (!o) onClose(); }}
      resourceType="certificates"
      subject={subject}
      icon={<CertificateIcon size={20} strokeWidth={1.6} aria-hidden="true" />}
      rows={rows}
      // Key/Certificate ID/Serial number/Fingerprint — the fingerprint is here
      // so an operator can compare it against `openssl x509 -fingerprint
      // -sha256`.
      technical={[
        { label: "Key", value: row.facts.keyAlgorithm },
        { label: "Certificate ID", value: row.id, copyLabel: "Copy certificate ID" },
        { label: "Serial number", value: row.facts.serial },
        { label: "Fingerprint", value: row.facts.fingerprint },
      ]}
      note={REPLACE_NOTE}
    />
  );
}
