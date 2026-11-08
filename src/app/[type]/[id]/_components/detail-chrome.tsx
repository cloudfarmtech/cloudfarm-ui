"use client";

import * as React from "react";

import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from "@/components/ui/accordion";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

import { Glyph } from "@/components/icons";
import styles from "../resource-detail.module.css";

/**
 * The one back link every detail page opens with.
 *
 * Leading arrow 16px at stroke 1.6 · `--text-muted` · gap 8 · block-level. The
 * arrow is kept because on `loading`, `not-found` and `load-error` this link is
 * the ONLY wayfinding element on the screen.
 *
 * Rendered here rather than inline per screen so the detail pages cannot drift
 * apart; `.backButton` owns the box, this owns the contents.
 */
export function DetailBackLink({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button type="button" className={styles.backButton} onClick={onClick}>
      <Glyph name="arrowLeft" size={16} strokeWidth={1.6} />
      {label}
    </button>
  );
}

/** Skeleton loading state for a resource-detail page. `leafAs` controls the element
 *  used for spec-row and section-line LEAF nodes only (header-row leaves — icon/title/
 *  status — are always `<span>`). Defaults to `"div"`. The shared
 *  `.skLabel/.skValue/.skSecTitle/.skLineFull/.skLineWide/.skLineNarrow` classes set
 *  width/height but not `display`, so a `span` leaf (an inline element) renders as a
 *  collapsed, invisible bar while a `div` renders a properly sized one. No caller
 *  should pass `leafAs="span"` for a spec-row or section-line leaf. */
export function DetailSkeleton({
  specRows = 8,
  columns = 4,
  sections = 3,
  withNarrowLine = true,
  noTrailingSectionMargin = false,
  leafAs = "div",
  leadingCard,
  tableSection,
}: {
  specRows?: number;
  /** Overview grid column count — mirrors `.overviewGrid`'s `--overview-cols`
   *  (default 3 there vs. this skeleton's own default 4); the shared
   *  `.skelSpecCard` CSS is not parametrized to track it. */
  columns?: number;
  sections?: number;
  withNarrowLine?: boolean;
  /** Omits `.skelSectionCard`'s margin-bottom on the last card. The security
   *  groups detail page is the one loading skeleton that does this; every other
   *  consumer keeps the margin, so this defaults to `false`. */
  noTrailingSectionMargin?: boolean;
  leafAs?: "div" | "span";
  /** A small titled card BEFORE the main spec card — the routers detail page
   *  draws a one-row "Gateway" card above its 9-row Overview card, a shape the
   *  main `specRows`/`columns` grid can't also express (one grid, one row
   *  count). `columns` defaults to the main grid's own `columns`. */
  leadingCard?: { rows: number; columns?: number };
  /** A titled card of table-like ROWS (leading icon + a short label bar + a
   *  trailing value bar) instead of the generic title/lines section shape —
   *  the load balancers detail page draws its Listeners loading section this
   *  way, not as prose lines. Renders after `sections`; it is always last. */
  tableSection?: { rows: number };
}) {
  const Leaf = leafAs;
  return (
    <div>
      <div className={styles.skelHeaderRow}>
        <span className={cn(styles.skel, styles.skIconBox)} />
        <span className={cn(styles.skel, styles.skTitle)} />
        <span className={cn(styles.skel, styles.skStatus)} />
      </div>
      {leadingCard ? (
        <div className={styles.skelSectionCard}>
          <Leaf className={cn(styles.skel, styles.skSecTitle)} />
          <div
            className={styles.skelSpecCard}
            style={{ gridTemplateColumns: `repeat(${leadingCard.columns ?? columns}, 1fr)`, margin: 0, border: "none", padding: 0 }}
          >
            {Array.from({ length: leadingCard.rows }).map((_, i) => (
              <div key={i}>
                <Leaf className={cn(styles.skel, styles.skLabel)} />
                <Leaf className={cn(styles.skel, styles.skValue)} />
              </div>
            ))}
          </div>
        </div>
      ) : null}
      <div className={styles.skelSpecCard} style={{ gridTemplateColumns: `repeat(${columns}, 1fr)` }}>
        {Array.from({ length: specRows }).map((_, i) => (
          <div key={i}>
            <Leaf className={cn(styles.skel, styles.skLabel)} />
            <Leaf className={cn(styles.skel, styles.skValue)} />
          </div>
        ))}
      </div>
      {Array.from({ length: sections }).map((_, i) => (
        <div
          key={i}
          className={cn(
            styles.skelSectionCard,
            noTrailingSectionMargin && !tableSection && i === sections - 1 && styles["skelSectionCard--noTrailingMargin"],
          )}
        >
          <Leaf className={cn(styles.skel, styles.skSecTitle)} />
          <Leaf className={cn(styles.skel, styles.skLineFull)} />
          {/* `.skLineWide` always carries a trailing `margin-bottom` for the
           *  narrow line that normally follows it. When `withNarrowLine` is
           *  false this IS the last line, and that margin becomes unwanted
           *  trailing space — inflating every section card's height by 8px. */}
          <Leaf
            className={cn(styles.skel, styles.skLineWide)}
            style={withNarrowLine ? undefined : { marginBottom: 0 }}
          />
          {withNarrowLine ? <Leaf className={cn(styles.skel, styles.skLineNarrow)} /> : null}
        </div>
      ))}
      {tableSection ? (
        <div className={cn(styles.skelSectionCard, noTrailingSectionMargin && styles["skelSectionCard--noTrailingMargin"])}>
          <Leaf className={cn(styles.skel, styles.skSecTitle)} />
          {Array.from({ length: tableSection.rows }).map((_, i) => (
            <div key={i} style={{ display: "flex", alignItems: "center", gap: 14, marginTop: 12 }}>
              <Leaf className={styles.skel} style={{ width: 20, height: 20, flexShrink: 0 }} />
              <Leaf className={styles.skel} style={{ width: "30%", height: 13 }} />
              <div style={{ flex: 1 }} />
              <Leaf className={styles.skel} style={{ width: 150, height: 16 }} />
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}

export function DetailNotFound({
  title,
  body,
  backLabel,
  onBack,
}: {
  title: string;
  body: string;
  backLabel: string;
  onBack: () => void;
}) {
  return (
    <div className={styles.notFound}>
      <span className={styles.notFoundIcon}><Glyph name="question" size={44} strokeWidth={1.4} /></span>
      <h2 className={styles.notFoundTitle}>{title}</h2>
      <p className={styles.notFoundText}>{body}</p>
      <div className={styles.notFoundActions}>
        <Button variant="primary" size="lg" onClick={onBack}>{backLabel}</Button>
      </div>
    </div>
  );
}

/**
 * Blocked — a detail route reached before a precondition the operator controls
 * is met (a bookmarked bucket opened before any object-storage access key
 * exists).
 *
 * NON-RETRYABLE: the read was never issued, so retrying it changes nothing.
 *
 * Unlike the list surface's blocked state, this one still NAMES the resource it
 * could not load — arriving here from a bookmark, the name is the only context
 * the operator has, and it is the one thing the list's version of this gate
 * cannot say.
 *
 * `action` (the control that satisfies the precondition) is the primary, and
 * the way back demotes itself to `outline` beside it.
 */
export function DetailBlocked({
  title,
  body,
  backLabel,
  action,
  onBack,
}: {
  title: string;
  body: string;
  backLabel: string;
  action: React.ReactNode;
  onBack: () => void;
}) {
  return (
    <div className={styles.notFound}>
      <span className={styles.notFoundIcon}><Glyph name="key" size={40} strokeWidth={1.5} /></span>
      <h2 className={styles.notFoundTitle}>{title}</h2>
      <p className={styles.notFoundText}>{body}</p>
      <div className={cn(styles.notFoundActions, "flex items-center justify-center gap-[var(--space-3)]")}>
        {action}
        <Button variant="outline" size="lg" onClick={onBack}>{backLabel}</Button>
      </div>
    </div>
  );
}

/** The ONE page-error surface for a failed PRIMARY detail read, shared by the
 *  detail pages (a primary-read failure renders a full-page error and never
 *  fabricated identity chrome over a non-existent object).
 *
 *  `detail` is the optional curated fault line: a neutral shell plus a MUTED
 *  fault sentence, no danger color, since a recoverable transient read
 *  shouldn't over-signal. The sentence must already be curated by the owning
 *  hook (see `curateImageFault`): never a proxy/endpoint path, a raw HTTP status
 *  or a stack trace. Blank/absent → the line is omitted entirely. */
export function DetailLoadError({
  title,
  body,
  backLabel,
  detail,
  onRetry,
  onBack,
}: {
  title: string;
  body: string;
  backLabel: string;
  detail?: string;
  onRetry: () => void;
  onBack: () => void;
}) {
  return (
    <div className={styles.notFound}>
      {/* 40/1.5, not the not-found tone's 44/1.4: DetailStateCard sizes its mark
          per tone, and a 4px-taller glyph pushes every row below it out of
          alignment. */}
      <span className={styles.notFoundIcon}><Glyph name="alertState" size={40} strokeWidth={1.5} /></span>
      <h2 className={styles.notFoundTitle}>{title}</h2>
      <p className={styles.notFoundText}>{body}</p>
      {detail?.trim() ? <div className={styles.loadErrorDetail}>{detail}</div> : null}
      <div className={cn(styles.notFoundActions, "flex items-center justify-center gap-[var(--space-3)]")}>
        <Button variant="primary" size="lg" onClick={onRetry} iconLeft={<Glyph name="refresh" size={16} strokeWidth={1.7} />}>Retry</Button>
        <Button variant="outline" size="lg" onClick={onBack}>{backLabel}</Button>
      </div>
    </div>
  );
}

/** One collapsible section of a detail page. */
export interface DetailSection {
  /** Stable key; also the `#section-<id>` anchor a deep link scrolls to. */
  id: string;
  label: string;
  /** The section's own glyph, sized 18 at stroke 1.6 by every adopter. */
  icon: React.ReactNode;
  /** Right-aligned summary that fades out when the section opens ("", a count). */
  meta?: React.ReactNode;
  body: React.ReactNode;
}

/**
 * The accordion every detail page is made of — every screen renders the same
 * markup, down to the `#section-<id>` anchor and the icon span. Same argument
 * as `DetailBackLink` above: it lives here so they cannot drift.
 *
 * Which sections are open stays the caller's state — a screen restores them from
 * the URL and writes back on change.
 */
export function DetailSections({
  sections,
  open,
  onOpenChange,
}: {
  sections: DetailSection[];
  open: string[];
  onOpenChange: (value: string[]) => void;
}) {
  return (
    <Accordion type="multiple" value={open} onValueChange={onOpenChange}>
      {sections.map((section) => (
        <AccordionItem key={section.id} value={section.id} id={`section-${section.id}`}>
          <AccordionTrigger meta={section.meta}>
            <span className={styles.sectionIcon}>{section.icon}</span>
            <span>{section.label}</span>
          </AccordionTrigger>
          <AccordionContent>{section.body}</AccordionContent>
        </AccordionItem>
      ))}
    </Accordion>
  );
}
