"use client";

import * as React from "react";

import { Glyph } from "@/components/icons";
import { InlineSkeleton } from "@/components/patterns/InlineSkeleton";

import type { VolumeAttachment, VolumeRow } from "./volume-config";
import { ResourceNameLink } from "@/components/patterns/ResourceNameLink";

/**
 * Volume list cell renderers:
 *  - NameCell: link + an encrypted (LUKS) lock glyph.
 *  - AttachedCell: an "Attached to" cell pointing at a DIFFERENT resource
 *    (instances) with async name resolution (skeleton → name), showing the
 *    single attachment + device, or an em-dash when detached.
 *  - SizeCell: mono number + muted "GiB".
 */

export function NameCell({ row }: { row: VolumeRow }) {
  return (
    <span className="inline-flex min-w-0 items-center gap-[var(--space-2)]">
      <ResourceNameLink
        href={`/volumes/${row.id}`}
        name={row.name}
        onClick={(e) => e.stopPropagation()}
      />
      {row.encrypted ? (
        <span
          title="Encrypted (LUKS volume type)"
          className="inline-flex shrink-0 text-[var(--text-muted)]"
        >
          <Glyph name="lock" size={13} strokeWidth={1.8} />
        </span>
      ) : null}
    </span>
  );
}

export function SizeCell({ size }: { size: number }) {
  return (
    <span className="whitespace-nowrap font-mono text-[length:var(--fs-sm)] text-foreground">
      {size}
      <span className="ml-[var(--space-1)] text-[var(--text-muted)]">GiB</span>
    </span>
  );
}

/**
 * Plain Enabled/Disabled text for a static attribute (Encrypted, Bootable) —
 * no chip, no glyph. Matches detail's ValueBoolean `kind="attribute"` default.
 */
export function AttributeCell({ on }: { on: boolean }) {
  return (
    <span
      className={
        on
          ? "text-[length:var(--fs-sm)] text-[var(--text-heading)]"
          : "text-[length:var(--fs-sm)] text-[var(--text-muted)]"
      }
    >
      {on ? "Enabled" : "Disabled"}
    </span>
  );
}

/**
 * The "Attached to" cell. Resolves the attachment's instance name
 * asynchronously (Nova lookup, stubbed here with a short timer → skeleton then
 * link). Shows the single attachment as a link to the instance + the device, or
 * an em-dash when the volume is detached.
 */
export function AttachedCell({ attachments }: { attachments: VolumeAttachment[] }) {
  if (attachments.length === 0) {
    return <span className="text-[length:var(--fs-sm)] text-[var(--text-muted)]">—</span>;
  }
  const first = attachments[0];
  return (
    <span className="inline-flex min-w-0 items-center gap-[var(--space-2)] whitespace-nowrap">
      <AsyncInstanceName id={first.server_id} name={first.serverName} />
      <span className="font-mono text-[length:var(--fs-xs)] text-[var(--text-muted)]">{first.device}</span>
    </span>
  );
}

function AsyncInstanceName({ id, name }: { id: string; name: string }) {
  const [resolved, setResolved] = React.useState(false);
  React.useEffect(() => {
    const t = window.setTimeout(() => setResolved(true), 450);
    return () => window.clearTimeout(t);
  }, []);
  if (!resolved) {
    return (
      <InlineSkeleton
        role="status"
        title="Resolving instance name…"
        aria-label="Resolving instance name"
        className="inline-block h-[var(--space-3)] w-[7ch]"
      />
    );
  }
  return (
    <ResourceNameLink
      href={`/servers/${id}`}
      name={name}
      onClick={(e) => e.stopPropagation()}
    />
  );
}
