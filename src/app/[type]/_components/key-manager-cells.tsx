"use client";

/**
 * key-manager-cells.tsx — the cells `/key-manager` draws that no shared cell
 * already covers: the identity cell (which has to survive a nameless secret),
 * the secret-type chip, the status indicator and the expiration cell.
 */

import * as React from "react";


import { Badge } from "@/components/ui/badge";
import { StatusIndicator, type StatusKind } from "@/components/patterns/status-indicator";
import { ReasonTooltip } from "@/components/patterns/reason-tooltip";
import { formatDateTime, shortId, toUtcDate } from "@/lib/format";

import { MutedCell } from "./cells";
import type { SecretStatusBucket } from "@/hooks/use-secrets";
import { ResourceNameLink } from "@/components/patterns/ResourceNameLink";

/* --------------------------------- status --------------------------------- */

// Barbican's status vocabulary is three values wide and closed
// (`barbican.model.models.States`), so this map is complete rather than a
// best-effort subset — which is why an unmapped value is a real signal and gets
// the neutral `raw` treatment instead of being folded into one of the three.
//
// Deliberately NOT Nova's `statusBucket` / `STATUS_KIND` from
// `resource-config.tsx`: those are Nova-shaped (running / off / paused /
// shelved) and none of their buckets means what a secret's status means.
// Exported (not local to `SecretStatusCell`) so `KeyManagerDetailClient` can
// feed the same kind/label pair into `DetailHeader`'s status slot rather than
// growing a second copy of this map.
export const STATUS_KIND: Record<SecretStatusBucket, StatusKind> = {
  active: "success",
  pending: "progress",
  error: "error",
  unknown: "neutral",
};

export const STATUS_LABEL: Record<Exclude<SecretStatusBucket, "unknown">, string> = {
  active: "Active",
  // A metadata-only secret, waiting for its payload. The real state verb, not a
  // generic "Working" — `docs/UI-CONVENTIONS.md`.
  pending: "Awaiting payload",
  error: "Error",
};

export function SecretStatusCell({
  bucket,
  raw,
}: {
  bucket: SecretStatusBucket;
  /** The verbatim Barbican status — shown unchanged when nothing matched. */
  raw: string;
}) {
  const unknown = bucket === "unknown";
  return (
    <StatusIndicator
      kind={STATUS_KIND[bucket]}
      label={unknown ? raw : STATUS_LABEL[bucket]}
      size="sm"
      raw={unknown}
    />
  );
}

/* ------------------------------- secret type ------------------------------ */

/** Barbican's closed `SecretType` set (`barbican.plugin.interface.secret_store`). */
export const SECRET_TYPE_LABEL: Record<string, string> = {
  opaque: "Opaque",
  passphrase: "Passphrase",
  certificate: "Certificate",
  private: "Private key",
  public: "Public key",
  symmetric: "Symmetric key",
};

const SECRET_TYPE_TITLE: Record<string, string> = {
  opaque: "Opaque: arbitrary bytes the key manager stores without interpreting",
  passphrase: "Passphrase: a plain-text secret",
  certificate: "Certificate: an X.509 certificate",
  private: "Private key: the private half of an asymmetric pair",
  public: "Public key: the public half of an asymmetric pair",
  symmetric: "Symmetric key: a single shared key",
};

/**
 * The type chip. Neutral and glyph-free, following the Image `VisibilityBadge`
 * precedent: six values would need six new marks, and inventing them would
 * spend the one-glyph-per-concept budget on a low-cardinality axis that reads
 * perfectly well as a word. The `title` carries what each value means.
 *
 * An unrecognised value renders verbatim rather than being coerced to
 * "Opaque" — Barbican's default at CREATE time is the server's business, and
 * fabricating it on read would tell the operator a type the record does not
 * hold.
 */
export function SecretTypeBadge({ value }: { value: string }) {
  if (!value) return <MutedCell value="—" />;
  return (
    <ReasonTooltip reason={SECRET_TYPE_TITLE[value]}>
      <Badge tone="neutral" size="sm">
        {SECRET_TYPE_LABEL[value] ?? value}
      </Badge>
    </ReasonTooltip>
  );
}

/* -------------------------------- identity -------------------------------- */

/**
 * Row identity, linking to `/key-manager/[id]` — the same affordance every
 * other list carries (compare `ConfigurationNameCell` in
 * `database-configuration-config.tsx`).
 *
 * `stopPropagation` matches the shared named-link recipe (`SourceRefCell`)
 * even though no row-click action exists on this list today, so a future one
 * cannot silently break this link.
 *
 * A NAMELESS secret is a first-class case, not an error — Barbican requires no
 * name and enforces no uniqueness. Such a row falls back to the short id in
 * the mono face, so it reads as the machine literal it is rather than as a
 * name the operator chose, but it stays a real link — the id is still this
 * row's identity and still routes to the same page. The rendered short id is a
 * SHORTENING of that identity, so this is one of the two cells in the product
 * (the unnamed-port cell is the other) that states an `aria-label` — the
 * visible text cannot carry the full value on its own. It LEADS with that
 * visible short id, deliberately: the short id is how this row is identified
 * everywhere else in the product, and an aria-label that opened with anything
 * else would rewrite the row's accessible name out from under every reader and
 * selector that looks for it.
 */
export function SecretNameCell({ name, id }: { name: string; id: string }) {
  if (name) {
    return (
      <ResourceNameLink
        href={`/key-manager/${id}`}
        name={name}
        onClick={(e) => e.stopPropagation()}
      />
    );
  }
  return (
    <ResourceNameLink
      href={`/key-manager/${id}`}
      name={id}
      ariaLabel={`${shortId(id)} — unnamed secret, full ID ${id}`}
      onClick={(e) => e.stopPropagation()}
      className="whitespace-nowrap font-mono text-[length:var(--fs-sm)] cf-resource-link"
    >
      {shortId(id)}
    </ResourceNameLink>
  );
}

/* ------------------------------- expiration ------------------------------- */

/**
 * Expiration — the date, or `Never` when the secret carries none.
 *
 * `Never` is a real domain meaning, so it takes the muted-text slot the em dash
 * would otherwise hold (`docs/UI-CONVENTIONS.md`: a missing scalar is `—`
 * *unless* absence has a distinct domain meaning — here it does, and a dash
 * would leave the operator unable to tell "no expiry" from "not loaded").
 *
 * The list cell renders no "Expired" tier, and that is why the column carries a
 * tooltip rather than just a date. Barbican applies
 * `expiration IS NULL OR expiration > utcnow` to every secret query (see
 * `BarbicanSecret.expiration` in src/lib/openstack/barbican.ts), so the moment
 * a secret expires it disappears from the list AND 404s on its own detail
 * route. A fresh list read therefore never returns a past expiration. (The
 * detail view does render an Expired tier, via `secretExpiryTier`, because a
 * page left open across the deadline recomputes it against the clock.)
 *
 * Two consequences the operator can only understand if we say so:
 *  - Every date in this column is in the FUTURE at read time.
 *  - A row can vanish between one refresh and the next, with nothing deleted.
 * The tooltip is the only place that second fact can live on a list.
 */
export function SecretExpirationCell({ value }: { value: string }) {
  if (!value) return <MutedCell value="Never" />;
  const date = toUtcDate(value);
  if (Number.isNaN(date.getTime())) return <MutedCell value="—" />;
  return (
    <span
      title="The key manager removes this secret when it expires"
      className="text-[length:var(--fs-sm)] text-[var(--text-muted)]"
    >
      {formatDateTime(value)}
    </span>
  );
}
