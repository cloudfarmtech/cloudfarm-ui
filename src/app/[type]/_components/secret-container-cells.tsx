"use client";

/**
 * secret-container-cells.tsx — the cells `/secret-containers` draws that no
 * shared cell already covers.
 *
 * The status cell is NOT here: containers share the secrets state machine, so
 * they compose `SecretStatusCell` from `key-manager-cells` rather than growing
 * a parallel copy of it.
 */

import * as React from "react";

import { Badge } from "@/components/ui/badge";
import { ReasonTooltip } from "@/components/patterns/reason-tooltip";
import { ResourceNameLink } from "@/components/patterns/ResourceNameLink";
import { shortId } from "@/lib/format";

import { MutedCell } from "./cells";

/* ---------------------------------- type ---------------------------------- */

/** Barbican's closed container-type set. */
export const CONTAINER_TYPE_LABEL: Record<string, string> = {
  generic: "Generic",
  rsa: "RSA",
  certificate: "Certificate",
};

const CONTAINER_TYPE_TITLE: Record<string, string> = {
  generic: "Generic: any named set of secrets",
  rsa: "RSA: a public and private key pair, optionally with a passphrase",
  certificate: "Certificate: a certificate with its private key, and optionally intermediates",
};

/**
 * The type chip. Neutral and glyph-free, matching `SecretTypeBadge` on the
 * sibling list — the two screens sit next to each other in the nav and must
 * read as one system.
 *
 * "RSA" keeps its initialism per the casing table; an unrecognised value
 * renders verbatim rather than being coerced to "Generic".
 */
export function ContainerTypeBadge({ value }: { value: string }) {
  if (!value) return <MutedCell value="—" />;
  return (
    <ReasonTooltip reason={CONTAINER_TYPE_TITLE[value]}>
      <Badge tone="neutral" size="sm">
        {CONTAINER_TYPE_LABEL[value] ?? value}
      </Badge>
    </ReasonTooltip>
  );
}

/* -------------------------------- identity -------------------------------- */

/**
 * Row identity, linking to `/secret-containers/[id]` like every other list's
 * name cell.
 *
 * A nameless container still links, and falls back to its short id in the mono
 * face — the same contract `SecretNameCell` keeps one screen over. The id is
 * what the route needs either way; the name was never the identifier.
 */
export function ContainerNameCell({ name, id }: { name: string; id: string }) {
  if (name) {
    return (
      <ResourceNameLink
        href={`/secret-containers/${id}`}
        name={name}
        onClick={(e) => e.stopPropagation()}
      />
    );
  }
  return (
    <ResourceNameLink
      href={`/secret-containers/${id}`}
      name={id}
      ariaLabel={`${shortId(id)} — unnamed secret container, full ID ${id}`}
      onClick={(e) => e.stopPropagation()}
      className="whitespace-nowrap font-mono text-[length:var(--fs-sm)] cf-resource-link"
    >
      {shortId(id)}
    </ResourceNameLink>
  );
}

/* ------------------------------ secret count ------------------------------ */

/**
 * How many secrets the container holds — a count, so it takes the count tier's
 * mono badge rather than plain text, and keeps that badge at zero (zero is a
 * count, not an absence).
 *
 * This is the column that carries the health of the row, which is why it is
 * default-visible and Status is not. Barbican silently DROPS a reference when
 * its secret is deleted, leaving the container ACTIVE: deleting the certificate
 * out of a `certificate` container leaves it holding only its private key and
 * still reporting ACTIVE (see `BarbicanContainer.secret_refs`).
 *
 * The `title` names the expected shape for the typed containers so an operator
 * can tell a complete one from a gutted one. That expectation is Barbican's own
 * create-time validation, not this app's opinion: a `certificate` container is
 * rejected at creation without a `certificate` and a `private_key`, and an
 * `rsa` one without a `public_key` and a `private_key`. No count is styled as
 * an error, though — a container whose secret was deleted deliberately is not
 * a fault, and the tier contract keeps a count neutral.
 */
const EXPECTED_MINIMUM: Record<string, number> = {
  certificate: 2,
  rsa: 2,
};

export function SecretCountCell({ count, type }: { count: number; type: string }) {
  const expected = EXPECTED_MINIMUM[type];
  const title =
    expected != null && count < expected
      ? `${CONTAINER_TYPE_LABEL[type] ?? type} containers are created with at least ${expected} secrets, and one has since been deleted`
      : undefined;
  return (
    <Badge tone="neutral" mono size="sm" title={title}>
      {count}
    </Badge>
  );
}
