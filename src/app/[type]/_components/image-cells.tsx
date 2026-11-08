"use client";


import { Badge } from "@/components/ui/badge";
import { Glyph } from "@/components/icons";
import { formatSize } from "@/lib/format";
import { ReasonTooltip } from "@/components/patterns/reason-tooltip";
import { StatusIndicator } from "@/components/patterns/status-indicator";

import {
  type ImageRow,
  type ImageVisibility,
  imageStatusKind,
  imageStatusLabel,
} from "./image-config";
import { ResourceNameLink } from "@/components/patterns/ResourceNameLink";

/**
 * Image list cell renderers:
 *  - ImageNameCell: heading-weight link to the image detail route.
 *  - ImageStatusCell: the shared StatusCell chip (success dot / blue spinner /
 *    neutral dot / red dot) driven by the Glance status taxonomy; a `killed`
 *    image appends a danger info glyph carrying the import failure reason.
 *  - VisibilityBadge: 4-value pill (Private / Shared / Public / Community),
 *    neutral tone, with tooltips carrying the distinction.
 *  - SizeCell: derived adaptive size, right-aligned tabular mono; em-dash while
 *    the data hasn't landed (queued / importing).
 *  - ProtectedCell / OsCell: Enabled/Disabled and distro+version; em-dash when blank.
 */

export function ImageNameCell({ row }: { row: ImageRow }) {
  return (
    <span className="inline-flex min-w-0 items-center gap-[var(--space-2)]">
      <ResourceNameLink
        href={`/images/${row.id}`}
        name={row.name}
        onClick={(e) => e.stopPropagation()}
      />
    </span>
  );
}

export function ImageStatusCell({ row }: { row: ImageRow }) {
  const chip = (
    <StatusIndicator kind={imageStatusKind(row.status)} label={imageStatusLabel(row.status)} size="sm" />
  );
  if (row.status === "killed" && row.failReason) {
    return (
      <ReasonTooltip reason={row.failReason}>
        <span className="inline-flex items-center gap-[var(--space-2)]">
          {chip}
          <span className="inline-flex text-[var(--color-danger)]" aria-hidden="true">
            <Glyph name="info" size={13} strokeWidth={1.8} />
          </span>
        </span>
      </ReasonTooltip>
    );
  }
  return chip;
}

export const VIS_LABEL: Record<ImageVisibility, string> = {
  private: "Private",
  shared: "Shared",
  public: "Public",
  community: "Community",
};

export const VIS_TITLE: Record<ImageVisibility, string> = {
  private: "Private: only this project can use it",
  shared: "Shared with specific projects",
  public: "Public: every project can use it",
  community: "Community: discoverable by any project, but unofficial",
};

export function VisibilityBadge({ value }: { value: ImageVisibility }) {
  return (
    <ReasonTooltip reason={VIS_TITLE[value]}>
      <Badge tone="neutral" size="sm">
        {VIS_LABEL[value]}
      </Badge>
    </ReasonTooltip>
  );
}

export function SizeCell({ bytes }: { bytes: number | null }) {
  const size = formatSize(bytes, "B");
  if (size == null) {
    return (
      <span
        title="Size is known once the image data lands"
        className="font-mono text-[length:var(--fs-sm)] text-[var(--text-muted)]"
      >
        —
      </span>
    );
  }
  return (
    <span className="whitespace-nowrap font-mono text-[length:var(--fs-sm)] tabular-nums text-[var(--text-body)]">
      {size}
    </span>
  );
}

/**
 * Plain Enabled/Disabled text — no chip. The static-attribute vocabulary is
 * Enabled/Disabled, not Yes/No.
 */
export function ProtectedCell({ value }: { value: boolean }) {
  return (
    <span
      className={
        value
          ? "text-[length:var(--fs-sm)] text-[var(--text-body)]"
          : "text-[length:var(--fs-sm)] text-[var(--text-muted)]"
      }
    >
      {value ? "Enabled" : "Disabled"}
    </span>
  );
}

export function OsCell({ distro, version }: { distro?: string; version?: string }) {
  if (!distro) {
    return <span className="text-[length:var(--fs-sm)] text-[var(--text-muted)]">—</span>;
  }
  return (
    <span className="text-[length:var(--fs-sm)] text-[var(--text-body)]">
      {distro}
      {version ? ` ${version}` : ""}
    </span>
  );
}

