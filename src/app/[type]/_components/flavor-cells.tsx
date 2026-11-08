"use client";

import * as React from "react";

import { AttributeMarker } from "@/components/patterns/AttributeMarker";
import { FlGlyph, FL_PATH } from "@/components/icons";
import { ramGiB, fmtInt } from "./_lib/flavor-format";
import styles from "./flavor.module.css";
import { ClipTooltip, useClipped } from "@/components/patterns/clip-tooltip";

// Re-exported from the pure, Node-import-safe helper module so `./flavor-cells`
// imports (flavor-config, ViewFlavorDialog) resolve.
export { ramGiB, fmtInt };

/* ----------------------------- category taxonomy -------------------------- */
// Derived flavor family (skyline flavor_families joined with extra_specs). The
// friendly label is reused identically in the list cell, the View row, and the
// FilterBar facet — NEVER the raw family id. The chip is always neutral; the
// label carries the category on its own.

export type FlavorCategory =
  | "general"
  | "compute"
  | "memory"
  | "highclock"
  | "gpu";

interface CategoryPresentation {
  label: string;
}

export const CAT: Record<FlavorCategory, CategoryPresentation> = {
  general: { label: "General purpose" },
  compute: { label: "Compute optimized" },
  memory: { label: "Memory optimized" },
  highclock: { label: "High clock speed" },
  gpu: { label: "GPU" },
};

export const CAT_ORDER: FlavorCategory[] = [
  "general",
  "compute",
  "memory",
  "highclock",
  "gpu",
];

// Attribute marker — the category is a plain classification word, so it carries
// no `reason` and no per-category glyph.
export function CategoryChip({
  category,
  size = "sm",
}: {
  category: FlavorCategory;
  size?: "sm" | "md";
}) {
  const m = CAT[category];
  if (!m) return null;
  return <AttributeMarker label={m.label} size={size} />;
}

/* ------------------------------- list cells ------------------------------- */

// Row identity — a mono link-colored button that opens the View dialog (there is
// no detail route for flavors). NEVER navigates. Shows the inline "Disabled"
// AttributeMarker when the flavor is disabled.
export function FlavorNameCell({
  name,
  disabled,
  onView,
}: {
  name: string;
  disabled: boolean;
  onView: () => void;
}) {
  const [ref, clipped] = useClipped<HTMLSpanElement>(name);
  return (
    <button
      type="button"
      className={`cf-resource-link-host ${styles.nameButton}`}
      onClick={(e) => {
        e.stopPropagation();
        onView();
      }}
    >
      <ClipTooltip text={name} clipped={clipped}>
        <span ref={ref} className={`cf-resource-link ${styles.nameButtonName}`}>
          {name}
        </span>
      </ClipTooltip>
      {disabled ? (
        <AttributeMarker label="Disabled" reason="This flavor can’t be used to launch new instances." />
      ) : null}
    </button>
  );
}

// A numeric value: mono tabular-nums (heading color) with an optional dim unit
// suffix (body color).
export function NumCell({ value, unit }: { value: string | number; unit?: string }) {
  return (
    <span className={styles.num}>
      <span className={styles.numMono}>{value}</span>
      {unit ? ` ${unit}` : null}
    </span>
  );
}

export function MutedDash() {
  return <span className={styles.muted}>—</span>;
}

// Category list cell — chip when matched, muted em-dash otherwise.
export function CategoryCell({ category }: { category: FlavorCategory | null }) {
  return category && CAT[category] ? <CategoryChip category={category} /> : <MutedDash />;
}

// Access list cell — Public (open padlock) / Private (closed padlock), both
// neutral: the lock/unlock glyph pair alone carries the distinction.
export function AccessCell({ isPublic }: { isPublic: boolean }) {
  return (
    <span className={styles.accessChip}>
      <FlGlyph d={isPublic ? FL_PATH.unlock : FL_PATH.lock} size={12} sw={1.9} />
      {isPublic ? "Public" : "Private"}
    </span>
  );
}
