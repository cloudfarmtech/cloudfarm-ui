"use client";

import * as React from "react";

import { toast } from "@/components/ui/toast";
import { ReasonTooltip } from "@/components/patterns/reason-tooltip";
import { CheckIcon, CopyIcon } from "@/components/icons";
import { copyToClipboard } from "@/lib/clipboard";
import type { VmRow } from "./resource-config";
import { ResourceNameLink } from "@/components/patterns/ResourceNameLink";

/**
 * Table cell renderers for the instances list. Mono values that carry an
 * identifier (ID, IP address) use CopyCell — a hover-revealed copy button that
 * writes the FULL value to the clipboard, flashes a check, and fires a "Copied"
 * toast. Layout-only token classes; the controls own their own treatment.
 */

export function CopyCell({
  value,
  display,
  label,
  muted = false,
  strong = false,
  title,
  href,
  ariaLabel,
}: {
  /** The full value written to the clipboard (e.g. a full UUID). */
  value: string;
  /** Optional shortened text to render in the cell; the copy affordance and
   *  clipboard still use the full `value` (honest — copy yields the real id). */
  display?: string;
  /** Used for the aria-label ("Copy ID") and the toast ("Copied ID"). */
  label: string;
  muted?: boolean;
  /** Row-identity (primary column) emphasis: heading color. Mono identifiers
   *  never carry extra weight — color alone marks identity. */
  strong?: boolean;
  /** Tooltip on the cell (e.g. the full comma-joined IP list). */
  title?: string;
  /**
   * The resource's detail route. Present → the mono value becomes the row's
   * identity LINK (shared `cf-resource-link` treatment) and keeps the copy
   * affordance beside it; absent → plain mono text.
   *
   * WEIGHT stays Regular either way. `--fw-link` belongs to the SANS identity
   * link (`ResourceNameLink`'s own treatment) and to `/flavors`, whose mono name
   * is a stated exception; a mono identifier carries no extra weight, colour
   * alone marks identity, and `e2e/table-mono-weight.spec.ts` measures this cell
   * as an ordinary mono cell.
   */
  href?: string;
  /** Accessible name when the rendered text is a SHORTENING of the real value
   *  (a `display` short id); pair it with `display`. */
  ariaLabel?: string;
}) {
  const [done, setDone] = React.useState(false);
  const copy = (e: React.MouseEvent) => {
    e.stopPropagation();
    copyToClipboard(value);
    setDone(true);
    toast.success("Copied " + label, value);
    window.setTimeout(() => setDone(false), 1200);
  };
  const monoBase = "min-w-0 overflow-hidden text-ellipsis font-mono text-[length:var(--fs-sm)] ";
  const text = display ?? value;
  return (
    <span
      title={title ?? (display ? value : undefined)}
      className="group inline-flex max-w-full items-center gap-[var(--space-1)] whitespace-nowrap"
    >
      {href ? (
        <ResourceNameLink
          href={href}
          name={value}
          ariaLabel={ariaLabel}
          className={monoBase + "cf-resource-link"}
          onClick={(e) => e.stopPropagation()}
        >
          {text}
        </ResourceNameLink>
      ) : (
        <span
          className={
            monoBase +
            (muted
              ? "text-[var(--text-muted)]"
              : strong
                ? "text-[var(--text-heading)]"
                : "text-foreground")
          }
        >
          {text}
        </span>
      )}
      <button
        type="button"
        aria-label={"Copy " + label}
        title={"Copy " + label}
        onClick={copy}
        className={
          "inline-flex size-6 shrink-0 items-center justify-center rounded-[var(--radius-sm)] text-[var(--text-muted)] transition-opacity " +
          (done
            ? "opacity-100"
            : "opacity-[0.35] group-hover:opacity-100 focus-visible:opacity-100")
        }
      >
        {done ? (
          <CheckIcon size={15} strokeWidth={2.2} />
        ) : (
          <CopyIcon size={15} strokeWidth={1.7} />
        )}
      </button>
    </span>
  );
}

export function NameCell({ row }: { row: VmRow }) {
  return (
    <span className="inline-flex min-w-0 items-center gap-[var(--space-2)]">
      <ResourceNameLink
        href={`/servers/${row.id}`}
        name={row.name}
        onClick={(e) => e.stopPropagation()}
      />
      {row.locked && (
        <ReasonTooltip reason="Locked: mutating actions are blocked until unlocked">
          <span className="inline-flex shrink-0 text-[var(--text-muted)]">
            <svg
              width={13}
              height={13}
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth={1.8}
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-label="Locked"
            >
              <path d="M16.5 10.5V6.75a4.5 4.5 0 1 0-9 0v3.75m-.75 11.25h10.5a2.25 2.25 0 0 0 2.25-2.25v-6.75a2.25 2.25 0 0 0-2.25-2.25H6.75a2.25 2.25 0 0 0-2.25 2.25v6.75a2.25 2.25 0 0 0 2.25 2.25Z" />
            </svg>
          </span>
        </ReasonTooltip>
      )}
    </span>
  );
}

/**
 * Source-instance cell (Instance Snapshots list). Three cases:
 *   1. `sourceInstanceId` didn't resolve (`serverIdForSnapshot`,
 *      `_lib/snapshot-join.ts`) → a plain muted em-dash — there is nothing to
 *      link or look up. On the image-backed path Glance never recorded an
 *      `instance_uuid`; on the boot-from-volume path the image → backing Cinder
 *      snapshot → source volume → attached-server chain missed (source volume
 *      deleted or reattached elsewhere).
 *   2. Resolved to an id but the source instance's NAME can't be resolved
 *      (Nova name-join miss: instance deleted / Nova unreachable) → the muted
 *      raw uuid, not a fake link.
 *   3. Fully resolved → the instance NAME as a link to its detail page.
 */
export function SourceInstanceCell({
  row,
}: {
  row: { sourceInstanceId: string | null; sourceInstanceName: string | null };
}) {
  // Case 1 — neither join hop resolved a source instance.
  if (!row.sourceInstanceId) {
    return (
      <span
        title="No source instance could be resolved for this snapshot"
        className="text-[length:var(--fs-sm)] text-[var(--text-muted)]"
      >
        —
      </span>
    );
  }
  // Cases 2 and 3 — the name if it resolved, the raw id if it did not. Case 1
  // above is the only genuinely empty reading on this cell, and it is the only
  // one that keeps the em-dash.
  return (
    <SourceRefCell
      id={row.sourceInstanceId}
      name={row.sourceInstanceName}
      href={`/servers/${row.sourceInstanceId}`}
      kind="instance"
    />
  );
}

export function MutedCell({ value, title }: { value: string; title?: string }) {
  return (
    <span className="text-[length:var(--fs-sm)] text-[var(--text-muted)]" title={title}>
      {value}
    </span>
  );
}

export function MonoCell({
  value,
  muted,
  title,
}: {
  value: string;
  muted?: boolean;
  /** Tooltip — so a fallback identifier can explain itself without a second
   *  wrapper element and a second mono recipe. */
  title?: string;
}) {
  return (
    <span
      title={title}
      className={
        "whitespace-nowrap font-mono text-[length:var(--fs-sm)] " +
        (muted ? "text-[var(--text-muted)]" : "text-foreground")
      }
    >
      {value}
    </span>
  );
}

/* ------------------------------ source reference -------------------------- */

/**
 * A cross-resource reference in a list cell: the source volume of a snapshot or
 * a backup, the source instance of an instance snapshot.
 *
 * ONE rule: show the NAME, and when the name is empty show the ID — never both.
 * The two spellings keep the treatments the lists already use and do not mix
 * them: a resolved name is the shared named-link recipe (Sans 14 / --fw-link /
 * --text-link, hover underline, pinned by `cells.namecell.test.tsx`), an
 * unresolved id is the shared `MonoCell`, muted.
 *
 * No em-dash precedes the id: `—` is the empty-value marker, so printing it in
 * front of an id would say "no value" and then show one.
 *
 * The row itself is clickable on these screens, so the link stops propagation —
 * following the reference must not also open the row's dialog.
 */
export function SourceRefCell({
  id,
  name,
  href,
  kind,
}: {
  id: string;
  name?: string | null;
  href: string;
  /** The referenced resource in words — "volume", "instance". Used verbatim in
   *  the link title and the fallback tooltip. */
  kind: string;
}) {
  if (name) {
    return (
      <ResourceNameLink
        href={href}
        name={name}
        onClick={(e) => e.stopPropagation()}
      />
    );
  }
  return (
    <MonoCell
      value={id}
      muted
      title={`Source ${kind} not found (it may have been deleted), showing the raw id`}
    />
  );
}

/**
 * Fixed (private) IP + copy — the instance's own address, NEVER a floating IP
 * (swapping to the floating address once one exists would hide which address is
 * reachable from where). Mirrors `FloatingIpCell`'s shape exactly (muted em-dash
 * when none, copy affordance, "+N" overflow with the full list in the title) so
 * the two always-visible columns read as one system.
 */
export function IpCell({ row }: { row: VmRow }) {
  const f = row.fixedIps;
  if (f.length === 0) {
    return (
      <span
        title="No fixed IP"
        className="font-mono text-[length:var(--fs-sm)] text-[var(--text-muted)]"
      >
        —
      </span>
    );
  }
  if (f.length === 1) {
    return <CopyCell value={f[0]} label="fixed IP" />;
  }
  return (
    <span
      title={f.join(", ")}
      className="inline-flex items-center gap-[var(--space-2)] whitespace-nowrap"
    >
      <CopyCell value={f[0]} label="fixed IP" />
      <span className="font-mono text-[length:var(--fs-xs)] text-[var(--text-muted)]">
        +{f.length - 1}
      </span>
    </span>
  );
}

/**
 * Dedicated Floating IP column — distinct from the fixed-IP cell. Shape:
 *   0 floating IPs → muted em-dash (NEVER blank), title "No floating IP: private"
 *   1             → the address + copy affordance
 *   many          → first address + copy, then a muted "+N", full list in the title
 */
export function FloatingIpCell({ row }: { row: VmRow }) {
  const f = row.floatingIps;
  if (f.length === 0) {
    return (
      <span
        title="No floating IP: private"
        className="font-mono text-[length:var(--fs-sm)] text-[var(--text-muted)]"
      >
        —
      </span>
    );
  }
  if (f.length === 1) {
    return <CopyCell value={f[0]} label="floating IP" />;
  }
  return (
    <span
      title={f.join(", ")}
      className="inline-flex items-center gap-[var(--space-2)] whitespace-nowrap"
    >
      <CopyCell value={f[0]} label="floating IP" />
      <span className="font-mono text-[length:var(--fs-xs)] text-[var(--text-muted)]">
        +{f.length - 1}
      </span>
    </span>
  );
}
