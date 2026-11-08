"use client";

import * as React from "react";

import { Badge } from "@/components/ui/badge";
import { KpGlyph, KP_PATH } from "@/components/icons";

import styles from "./keypair.module.css";
import { ClipTooltip, useClipped } from "@/components/patterns/clip-tooltip";

/* ------------------------------- type badge ------------------------------- */

export type KeypairType = "ssh" | "x509";

interface TypePresentation {
  label: string;
  tone: "neutral";
  icon: readonly string[];
}

// ssh / x509 enum badge — ONE treatment per value, reused between the list cell
// and the View / Create / Import type displays so the concept reads identically
// everywhere. Both are neutral — the glyph (key vs certificate seal) carries
// the distinction, not tone.
export const KEYPAIR_TYPE: Record<KeypairType, TypePresentation> = {
  ssh: { label: "SSH", tone: "neutral", icon: KP_PATH.keyLuc },
  x509: { label: "X.509", tone: "neutral", icon: KP_PATH.badgeCheck },
};

export function typeLabel(type: string): string {
  return KEYPAIR_TYPE[type as KeypairType]?.label ?? type;
}

export function TypeBadge({
  type,
  size = "sm",
}: {
  type: string;
  size?: "sm" | "md";
}) {
  const present = KEYPAIR_TYPE[type as KeypairType] ?? KEYPAIR_TYPE.ssh;
  return (
    <Badge tone={present.tone} size={size}>
      <KpGlyph d={present.icon} size={size === "md" ? 14 : 12.5} sw={1.8} />
      {present.label}
    </Badge>
  );
}

/* -------------------------------- name cell ------------------------------- */

// Row identity — a link-colored button that opens the View-details dialog (there
// is no detail route for key pairs). NEVER navigates.
export function KeyPairNameCell({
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

/* ------------------------------- mono block ------------------------------- */
