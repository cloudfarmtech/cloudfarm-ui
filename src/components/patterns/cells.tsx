"use client";

// ID-driven cell links (glyphless) for SubResourceTable. A resource WITH an id → <a> to its
// detail page; WITHOUT an id → plain text (never a fake href).
import * as React from "react";

import Link from "next/link";

import { CopyButton } from "./ValueCell";
import valueCellStyles from "./ValueCell.module.css";
import styles from "./SubResourceTable.module.css";
import { ClipTooltip, useClipped } from "./clip-tooltip";

export function ResourceLink({
  href,
  name,
  children,
}: {
  href?: string;
  /** The referenced resource's FULL name — the link's content, and the text the
   *  clip tooltip reveals when the cell is too narrow to show all of it. */
  name: string;
  children?: React.ReactNode;
}) {
  const content = children ?? name;
  // No native `title` on either branch: a native title would fire on every row
  // whether or not anything is cut off — a browser tooltip repeating text
  // already on screen — and the keyboard can never reach it. Both branches
  // reveal the full name through the shared `ClipTooltip`, and only when the
  // geometry says the text does not fit. The link's content IS its accessible
  // name. The no-href branch is plain text (never a link-styled anchor) but
  // renders in the NON-muted strong-heading tone: a present-but-unroutable
  // value is not an absent one (muted "—" is reserved for absent). Strong named
  // cross-link cell size = 14px. Screens route through this component rather
  // than forking their own unlinked style.
  if (!href) return <UnlinkedStrong name={name}>{content}</UnlinkedStrong>;
  return <LinkedName className={styles.linkStrong} href={href} name={name}>{content}</LinkedName>;
}

/** A present-but-unroutable value. Plain text, never a link-styled anchor — but
 *  still clip-prone, so it keeps the same truncation reveal as the linked
 *  branch instead of a native `title`. */
function UnlinkedStrong({ name, children }: { name: string; children: React.ReactNode }) {
  const [ref, clipped] = useClipped<HTMLSpanElement>(children);
  return (
    <ClipTooltip text={name} clipped={clipped}>
      <span ref={ref} className={styles.unlinkedStrong}>{children}</span>
    </ClipTooltip>
  );
}

/** The linked branch of both cross-link tiers: the shared link treatment, and
 *  the full name revealed only when the cell is genuinely too narrow for it. */
function LinkedName({
  href,
  name,
  className,
  children,
}: {
  href: string;
  name: string;
  className: string;
  children: React.ReactNode;
}) {
  const [ref, clipped] = useClipped<HTMLAnchorElement>(children);
  return (
    <ClipTooltip text={name} clipped={clipped}>
      <Link ref={ref} className={`cf-resource-link ${className}`} href={href}>
        {children}
      </Link>
    </ClipTooltip>
  );
}

/**
 * The dialog-target twin of `MonoLink`: a mono identity cell whose detail
 * surface is a DIALOG rather than a route, so it fires a handler instead of
 * navigating. Same relationship `ValueLinkButton` has to `ValueLink` in the
 * value tier — a flavor and a key pair have no detail route anywhere in the
 * product, and their detail surface is a shared ViewDialog.
 *
 * It stays MONO, unlike `ValueLinkButton`: the value-tier control is Sans
 * because a detail page's value SLOT is proportional, and a table column is
 * the other tier — a flavor id beside a mono Boot disk reads as machine
 * material, and SubResourceTable gives an identity column mono whether or not
 * it is clickable. It stays Regular-weight for the same reason `MonoLink`
 * does: `--fw-link` belongs to a row IDENTITY link only, and this is a VALUE
 * inside a cell.
 *
 * Unlinked is NOT this component's job — pass plain text (or `MonoLink` with no
 * href) when the target does not resolve, so nothing ever opens an empty dialog.
 */
export function MonoLinkButton({
  onClick,
  label,
  children,
}: {
  onClick: () => void;
  /** The FULL value, for the clip tooltip when `children` is not a plain
   *  string. The button's content is otherwise its own accessible name. */
  label?: string;
  children: React.ReactNode;
}) {
  const [ref, clipped] = useClipped<HTMLButtonElement>(children);
  const full = typeof children === "string" ? children : (label ?? "");
  return (
    <ClipTooltip text={full} clipped={clipped}>
      <button
        ref={ref}
        type="button"
        className={`cf-resource-link ${styles.monoLink} ${styles.monoLinkButton}`}
        onClick={onClick}
      >
        {children}
      </button>
    </ClipTooltip>
  );
}

export function MonoLink({
  href,
  title,
  children,
  copyable,
  copyLabel,
}: {
  href?: string;
  /**
   * Accepted from callers that pass an `Open <resource> <value>` phrase, but
   * not written to the DOM: a native `title` would fire on every row whether
   * or not the value is clipped, repeating text already on screen, and the
   * keyboard could never reach it. Used only as the clip-tooltip text when
   * `children` is not a plain string.
   */
  title?: string;
  children: React.ReactNode;
  /** Append the copy affordance — a linked address (e.g. a floating IP; a
   *  list-only route is a linkable cross-link target) still carries copy on
   *  every screen; link and copy button coexist. */
  copyable?: boolean;
  copyLabel?: string;
}) {
  // Same shape as ResourceLink: linked → the shared link treatment; unlinked →
  // plain mono text, never link-styled. Neither carries a native `title` — a
  // value that fits needs no tooltip, and one that does not gets the shared
  // clip tooltip, which the keyboard can reach.
  const full = typeof children === "string" ? children : (title ?? "");
  const content = !href ? (
    <span className={styles.monoPlain}>{children}</span>
  ) : (
    <LinkedName className={styles.monoLink} href={href} name={full}>
      {children}
    </LinkedName>
  );
  if (!copyable) return content;
  return (
    <span className={valueCellStyles.copyRow}>
      {content}
      <CopyButton text={String(children)} label={copyLabel} />
    </span>
  );
}
