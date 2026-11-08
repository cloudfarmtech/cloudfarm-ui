"use client";

import * as React from "react";

import { AttributeMarker } from "@/components/patterns/AttributeMarker";
import { ResourceLink } from "@/components/patterns/cells";
import { shortId } from "@/lib/format";
import { SgGlyph, SG_PATH } from "@/components/icons";
import styles from "./server-group-cells.module.css";
import { ClipTooltip, useClipped } from "@/components/patterns/clip-tooltip";

/* ------------------------------ policy badge ------------------------------ */

export type ServerGroupPolicy =
  | "anti-affinity"
  | "affinity"
  | "soft-anti-affinity"
  | "soft-affinity";

interface PolicyPresentation {
  label: string;
  glyph: readonly string[];
  tip: string;
}

// The 4-value policy map. Friendly Title-cased labels — NEVER the raw hyphenated
// token. Reused identically in the list cell, the Create option cards, and the
// View dialog. The badge is always neutral — the mirror chevron glyph pair
// alone carries pack (affinity) vs spread (anti-affinity), and the "Soft" word
// in the label alone carries best-effort.
export const POLICY: Record<ServerGroupPolicy, PolicyPresentation> = {
  "anti-affinity": {
    label: "Anti-affinity",
    glyph: SG_PATH.diverge,
    tip: "Spreads instances across different hosts",
  },
  affinity: {
    label: "Affinity",
    glyph: SG_PATH.converge,
    tip: "Packs instances onto the same host",
  },
  "soft-anti-affinity": {
    label: "Soft anti-affinity",
    glyph: SG_PATH.diverge,
    tip: "Spreads instances across hosts when possible",
  },
  "soft-affinity": {
    label: "Soft affinity",
    glyph: SG_PATH.converge,
    tip: "Packs instances onto one host when possible",
  },
};

export function policyLabel(policy: string): string {
  return POLICY[policy as ServerGroupPolicy]?.label ?? policy;
}

// Attribute marker — Policy keeps its glyph (the mirror-chevron pair that tells
// pack from spread), which is why it stays its own component instead of a bare
// label call.
export function PolicyBadge({
  policy,
  size = "sm",
}: {
  policy: string;
  size?: "sm" | "md";
}) {
  const m = POLICY[policy as ServerGroupPolicy] ?? POLICY["anti-affinity"];
  const big = size === "md";
  return (
    <AttributeMarker
      label={m.label}
      reason={m.tip}
      size={size}
      icon={<SgGlyph d={m.glyph} size={big ? 14 : 12} sw={2.1} />}
    />
  );
}

/* ------------------------------- list cells ------------------------------- */

// Row identity — a link-colored button that opens the View-details dialog (there
// is no detail route for server groups). NEVER navigates.
export function ServerGroupNameCell({
  name,
  onView,
}: {
  name: string;
  onView: () => void;
}) {
  const [ref, clipped] = useClipped<HTMLButtonElement>(name);
  return (
    <ClipTooltip text={name} clipped={clipped}>
      <button
        ref={ref}
        type="button"
        className={`cf-resource-link ${styles.nameButton}`}
        onClick={(e) => {
          e.stopPropagation();
          onView();
        }}
      >
        {name}
      </button>
    </ClipTooltip>
  );
}

/**
 * Members — the group's instances, reachable from the cell. Three readings,
 * because the count decides what "go to the member" can even mean:
 *
 *   0  → muted "No instances". Nothing to open.
 *   1  → that instance, by NAME, linked to its detail page. A member the
 *        name-join could not resolve (deleted instance, Nova unreachable)
 *        shows its short id — never a fabricated name.
 *   >1 → the same "N instances" phrase, made operable: it opens the View
 *        dialog, which names every member and links each one. There is no
 *        route that means "these N instances", so this is a button.
 *
 * `servers` is the live instance directory the list hook already joins for the
 * View dialog; the cell reads the same map, so a name never differs between the
 * two surfaces.
 */
export function MembersCell({
  members,
  servers,
  onView,
}: {
  members: string[];
  servers: Record<string, string>;
  onView?: () => void;
}) {
  const count = members.length;
  if (count === 0) {
    return <span className={styles.muted}>No instances</span>;
  }
  if (count === 1) {
    const id = members[0];
    const name = servers[id]?.trim();
    return (
      <ResourceLink href={`/servers/${id}`} name={name || id}>
        {name || shortId(id)}
      </ResourceLink>
    );
  }
  const phrase = (
    <>
      <span className={styles.membersCount}>{count}</span>
      {` instance${count === 1 ? "" : "s"}`}
    </>
  );
  if (!onView) {
    return <span className={styles.members}>{phrase}</span>;
  }
  return (
    <button
      type="button"
      className={`cf-resource-link ${styles.membersButton}`}
      onClick={(e) => {
        e.stopPropagation();
        onView();
      }}
    >
      {phrase}
    </button>
  );
}

// Max instances per host — only meaningful for anti-affinity; muted em-dash
// otherwise (and when the group leaves it at Nova's default).
export function MaxCell({
  policy,
  max,
}: {
  policy: string;
  max: number | null;
}) {
  if (policy === "anti-affinity" && max != null) {
    return <span className={styles.mono}>{max}</span>;
  }
  return <span className={styles.muted}>—</span>;
}

export function ProjectCell({ value }: { value: string }) {
  return <span className={styles.monoMuted}>{value}</span>;
}
