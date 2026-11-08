"use client";

// DialogSection — one titled sub-list inside a dialog body, and the SINGLE
// treatment for a group of related records in a dialog. ConfirmDialog's
// pre-flight blockers and ViewDialog's grouped read-only members are the same
// component, so "three backing snapshots, one missing" can be said in either.
import * as React from "react";

import { Button } from "@/components/ui/button";
import { Glyph } from "@/components/icons";
import { cn } from "@/lib/utils";

import { ValueCell, ValueLink, type ValueType } from "./ValueCell";
import type { HintTone } from "./hint-tone";
import styles from "./DialogSection.module.css";

export interface DialogSectionItem {
  /** The record's identifier — muted when `missing`. */
  name: string;
  /**
   * The record's concept glyph — always muted, 16/1.6, never
   * status-coloured: state belongs to the section, `note`'s tone, or a status
   * chip, never to this icon. Reuse the resource's one registered entity
   * glyph; never coin a new one for a dialog row.
   */
  icon?: React.ReactNode;
  /** A route to the record's own page — renders `name` as a `ValueLink` with
   *  the cross-link mark beside it, instead of plain text. */
  href?: string;
  /** Accessible link title when `href` is set ("Open volume snapshot x"). */
  title?: string;
  /** Mono sub-line: address, id, spec. */
  sub?: string;
  /** Right-aligned secondary text — size, status, state. */
  meta?: React.ReactNode;
  /** One extra line under the record: an explanation, or why it is missing. */
  note?: React.ReactNode;
  /** `note`'s severity. Text-only at every tone — never an icon.
   *  @default "info" */
  noteTone?: HintTone;
  /** Greys the name — the record is referenced but no longer exists. */
  missing?: boolean;
  /**
   * A remediation or a navigation for this record.
   *
   * `icon` makes the action ICON-ONLY, with `label` becoming its accessible
   * name. That exists for an action that repeats on every
   * row — a column of labelled buttons weighs more than the record names beside
   * it. Without `icon` the action keeps its label and the fixed forward
   * chevron, which stays the default.
   */
  action?: { label: string; onClick?: () => void; icon?: React.ReactNode };
  /** Shown in the action slot instead when no navigation target exists for this record. */
  actionFallback?: React.ReactNode;
}

export interface DialogIdentityProps {
  /** The concept's canonical glyph — always muted, 16/1.6, never
   *  status-coloured. */
  icon?: React.ReactNode;
  name: React.ReactNode;
  /** Present → `name` renders through `ValueLink` with the cross-link mark
   *  beside it, the same treatment a resource gets on a list or detail page. */
  href?: string;
  title?: string;
  /** Greys the name — the record is referenced but no longer exists. */
  muted?: boolean;
  /** Renders `name` through `ValueCell` (e.g. `type="ip"`) instead of plain
   *  text — the `ReadOnlyGroup` subject. Mutually exclusive with `href`. */
  type?: ValueType;
}

/**
 * DialogIdentity — the ONE treatment for naming another resource inside
 * a dialog: its concept glyph, then the name, then — only when the name is a
 * link — the cross-link mark. Mounted by `DialogSection`'s rows and by
 * `FormDialog`'s readonly-group subject line, so a dialog row reads like the
 * list and detail pages the same resource appears on.
 */
export function DialogIdentity({ icon, name, href, title, muted, type }: DialogIdentityProps) {
  return (
    <span className={styles.identity}>
      {icon ? (
        <span aria-hidden="true" className={styles.identityIcon}>
          {icon}
        </span>
      ) : null}
      {href ? (
        <span className={styles.identityLinked}>
          <ValueLink href={href} title={title}>
            {name}
          </ValueLink>
          <span aria-hidden="true" className={styles.identityCrossLink}>
            <Glyph name="ext" size={13} strokeWidth={1.7} />
          </span>
        </span>
      ) : type ? (
        <span className={styles.identityName}>
          <ValueCell type={type} value={name} title={title} />
        </span>
      ) : (
        <span title={title} className={cn(styles.rowName, muted && styles.rowNameMissing)}>
          {name}
        </span>
      )}
    </span>
  );
}

export interface DialogSectionProps {
  /** What the group is — "Floating IPs", "Members", "Backing snapshots". */
  title: React.ReactNode;
  /** The concept's canonical glyph. No glyph when omitted. */
  icon?: React.ReactNode;
  /** Count/state text on the right — "3 instances", "1 attached", "not set". */
  count?: React.ReactNode;
  /** `blocked`/`neutral` render muted; `clear` turns the whole heading success green. */
  state?: "blocked" | "clear" | "neutral";
  items?: DialogSectionItem[];
  /** Shown instead of rows when `items` is empty. */
  emptyText?: React.ReactNode;
  /** Disables every row action (the dialog is in flight). */
  disabled?: boolean;
}

const ICON_CLASS = {
  blocked: styles.iconBlocked,
  clear: styles.iconClear,
  neutral: styles.iconNeutral,
} as const;

export function DialogSection({
  title,
  icon,
  count,
  state = "neutral",
  items,
  emptyText,
  disabled,
}: DialogSectionProps) {
  const clear = state === "clear";
  return (
    <div className={styles.section}>
      <div className={styles.head}>
        {icon ? (
          <span aria-hidden="true" className={cn(styles.icon, ICON_CLASS[state])}>
            {icon}
          </span>
        ) : null}
        <span className={cn(styles.title, clear && styles.titleClear)}>{title}</span>
        {count != null ? (
          <span className={cn(styles.count, clear && styles.countClear)}>{count}</span>
        ) : null}
      </div>

      {items?.length
        ? items.map((item, i) => (
            // Names are not unique (Nova allows duplicate instance names), so the
            // row identity is positional.
            <div className={styles.row} key={i}>
              <div className={styles.rowMain}>
                <DialogIdentity
                  icon={item.icon}
                  name={item.name}
                  href={item.href}
                  title={item.title}
                  muted={item.missing}
                />
                {item.sub || item.note ? (
                  <div className={item.icon ? styles.rowSubIndent : undefined}>
                    {item.sub ? <div className={styles.rowSub}>{item.sub}</div> : null}
                    {item.note ? (
                      <div
                        className={cn(
                          styles.rowNote,
                          item.noteTone === "warning" && styles.rowNoteWarning,
                          item.noteTone === "error" && styles.rowNoteError,
                        )}
                      >
                        {item.note}
                      </div>
                    ) : null}
                  </div>
                ) : null}
              </div>
              {item.meta != null ? <div className={styles.rowMeta}>{item.meta}</div> : null}
              {item.action ? (
                item.action.icon ? (
                  // Icon-only: the label becomes the accessible name. No
                  // chevron — that marks a navigation, and this repeats on
                  // every row as an operation on it.
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    disabled={disabled}
                    aria-label={item.action.label}
                    title={item.action.label}
                    onClick={item.action.onClick}
                  >
                    {item.action.icon}
                  </Button>
                ) : (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    disabled={disabled}
                    iconRight={<Glyph name="arrowRight" size={13} strokeWidth={1.8} />}
                    onClick={item.action.onClick}
                  >
                    {item.action.label}
                  </Button>
                )
              ) : item.actionFallback ? (
                <span className={styles.rowActionFallback}>{item.actionFallback}</span>
              ) : null}
            </div>
          ))
        : null}

      {!items?.length && emptyText ? (
        <p className={cn(styles.empty, clear && styles.emptyClear)}>{emptyText}</p>
      ) : null}
    </div>
  );
}
