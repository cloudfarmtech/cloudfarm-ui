"use client";

/**
 * CreateShell — the shared full-page create-flow chrome behind every
 * `/[type]/new` screen (accordion layout).
 *
 * The shell owns: the header (back link + title + optional subtitle), the
 * section region (per-section collapsible cards, always mounted, visually
 * collapsed via a CSS grid-rows transition), the sticky scroll-spy rail
 * (the shared `Stepper`, vertical, driven by `useCreateScrollSpy`), and the
 * sticky footer (Cancel + optional footprint slot + ctaReason + primary CTA).
 * Per-resource field content is the `sections` array only — this component
 * never renders resource-specific fields.
 *
 * `ctaDisabled`/`ctaReason`/the rail's error dot are all derived internally
 * from `sections[].error` — callers set `error` per section, not a top-level
 * flag, so there is one source of truth for "what's wrong and where."
 */

import * as React from "react";
import Link from "next/link";

import { Button } from "@/components/ui/button";
import { Stepper } from "@/components/ui/stepper";
import { Glyph } from "@/components/icons";
import { useCreateScrollSpy } from "@/hooks/use-create-scroll-spy";

import styles from "./CreateShell.module.css";

export interface CreateSection {
  id: string;
  label: string;
  subtitle?: React.ReactNode;
  /** Optional leading glyph in the section header (from `@/components/icons`).
   *  Opt-in per screen; most screens pass none. */
  icon?: React.ReactNode;
  /** Dynamic description shown under this section's rail step (e.g. the provider
   *  or protocol summary). Falls back to "optional" when `optional` is set. */
  railDescription?: string;
  /** Default false = always rendered open with no collapse affordance.
   *  true = user-collapsible, respects the `open` map. */
  collapsible?: boolean;
  /** Feeds the rail step's "optional" description text. Does NOT render anything in the section
   *  header by itself — pass `subtitle: "optional"` too if the header should say so (the two are
   *  set independently). */
  optional?: boolean;
  /** When set, this section shows an error state: red border, alert icon in the header, and the rail
   *  gets an error dot. The FIRST section (in array order) with `error` set supplies `ctaReason`. */
  error?: string;
  body: React.ReactNode;
}

export interface CreateShellProps {
  /**
   * The footer's blocking-reason line, when the page tracks per-FIELD validity
   * and can count better than the shell can. Omit to use the shell's own
   * per-section aggregate. Display only — the CTA's disabled state still comes
   * from `sections[].error`.
   */
  ctaReason?: string;
  backHref: string;
  backLabel: string;
  title: string;
  /** Rendered under the title — pass a static per-resource string, e.g.
   *  "Provision block storage for your instances."; the caller supplies the copy. */
  subtitle?: React.ReactNode;
  sections: CreateSection[];
  /** Per-section open/closed — omit an id to default it open. Only read for sections with
   *  `collapsible: true`; non-collapsible sections always render their body. */
  open: Record<string, boolean>;
  onOpenChange: (id: string, open: boolean) => void;
  /** Optional footer metrics slot (e.g. a vCPU/Memory/Disk grid) — an arbitrary ReactNode, the
   *  shell only positions it, never computes it. */
  footprint?: React.ReactNode;
  /** Optional page-level banner rendered at the top of the section column, above the first section
   *  card (e.g. a provider note). Opt-in per screen. */
  banner?: React.ReactNode;
  ctaLabel: string;
  onSubmit: () => void;
}

function SectionCard({
  section,
  isOpen,
  onToggle,
}: {
  section: CreateSection;
  isOpen: boolean;
  onToggle: () => void;
}) {
  const collapsible = !!section.collapsible;
  const hasError = !!section.error;

  // The header row itself is a mouse-convenience click target only (not
  // exposed as a `button` — the rail already has one real button per section
  // by this same label; a second same-named button here would be a
  // duplicate/redundant control for screen-reader and role-query users). The
  // chevron is the one real, keyboard-reachable toggle — its accessible name
  // stays generic ("Collapse section"/"Expand section") rather than repeating
  // the section label, which is already announced by the heading beside it.
  const header = (
    <div className={styles.sectionHeader} onClick={collapsible ? onToggle : undefined}>
      {section.icon ? <span className={styles.sectionIcon}>{section.icon}</span> : null}
      <span className={styles.sectionLabel}>{section.label}</span>
      {section.subtitle ? <span className={styles.sectionSubtitle}>{section.subtitle}</span> : null}
      <span className={styles.headerSpacer} />
      {hasError ? (
        <span className={styles.errorIcon}>
          <Glyph name="alert" size={17} strokeWidth={1.8} />
        </span>
      ) : null}
      {collapsible ? (
        <button
          type="button"
          className={isOpen ? styles.chevronOpen : styles.chevron}
          aria-label={isOpen ? "Collapse section" : "Expand section"}
          onClick={(e) => {
            e.stopPropagation();
            onToggle();
          }}
        >
          <Glyph name="chevronDown" size={18} strokeWidth={2} />
        </button>
      ) : null}
    </div>
  );

  return (
    <section
      id={"grp-" + section.id}
      className={hasError ? styles.sectionCardError : styles.sectionCard}
    >
      {header}
      {collapsible ? (
        <div className={isOpen ? styles.bodyWrapOpen : styles.bodyWrap}>
          <div className={styles.bodyClip}>
            <div className={styles.body}>{section.body}</div>
          </div>
        </div>
      ) : (
        <div className={styles.body}>{section.body}</div>
      )}
    </section>
  );
}

export function CreateShell({
  ctaReason: ctaReasonOverride,
  backHref,
  backLabel,
  title,
  subtitle,
  sections,
  open,
  onOpenChange,
  footprint,
  banner,
  ctaLabel,
  onSubmit,
}: CreateShellProps) {
  const sectionIds = React.useMemo(() => sections.map((s) => s.id), [sections]);
  const { active, goTo } = useCreateScrollSpy(sectionIds);

  // The footer is the tier's ONE aggregate: it states how many sections are
  // invalid, never just the first of several — the messages live on the
  // fields/sections themselves. Counts sections (not literal form fields):
  // CreateShell only ever receives per-section validity via `sections[].error`,
  // and the shared component deliberately does not track individual field
  // validity.
  const erroredSections = sections.filter((s) => s.error);
  // A page that tracks per-FIELD validity supplies its own aggregate — the
  // shell's own count is per section, which is the right granularity for what
  // it knows and the wrong one for a page that knows more. Display only: what
  // disables the CTA still comes from the sections.
  const ctaReason =
    ctaReasonOverride ??
    (erroredSections.length > 1
      ? `${erroredSections.length} fields need attention`
      : erroredSections[0]?.error);
  const ctaDisabled = erroredSections.length > 0;

  // ---- the blocking reason must reach assistive technology ------------------
  // Three separate concerns:
  //
  // 1. LIVE REGION. A reason line mounted only when a reason exists would
  //    announce nothing when it appeared or changed. The region wrapper is
  //    ALWAYS in the DOM (an empty flex row is 0px tall, so the footer height
  //    is unchanged) and only its contents swap — a live region has to exist
  //    before its content changes to be reliable.
  //    `polite`, not `role="alert"`: the reason also changes while the user is
  //    fixing fields ("2 fields need attention" → the single message), and an
  //    assertive region would cut across whatever is being read, plus
  //    double-announce against the focus move below.
  //
  // 2. LINKED TO THE CTA. `title` is not a reliable accessible description
  //    (unreachable by keyboard, dropped by several screen readers). The
  //    button carries a real `aria-describedby` pointing at the message;
  //    `title` stays purely as the mouse-hover affordance.
  //
  // 3. FOCUS. The CTA is enabled-with-reason until the first blocked submit
  //    (every consumer uses that click-to-reveal sequence), so the user clicks
  //    it, the click sets the sections' errors, and the browser then blurs the
  //    button it just disabled — dumping focus on <body>, five screens below
  //    where they were. We keep the native `disabled` (the blocked state is
  //    terminal, so a still-focusable `aria-disabled` CTA would have nothing
  //    left to do on re-activation, i.e. a dead button) and instead send the
  //    explanation TO the user: focus moves to the reason line, which is the
  //    standard error-summary treatment.
  //    Guarded three ways so focus is never stolen: only after a real submit
  //    click, only when that submit was actually rejected (`ctaDisabled` —
  //    a caller-supplied `ctaReason` can be present while the CTA is live), and
  //    only while focus still sits where the browser left it.
  const reasonId = React.useId();
  const reasonRef = React.useRef<HTMLDivElement>(null);
  const ctaRef = React.useRef<HTMLButtonElement>(null);
  const submitAttempted = React.useRef(false);

  const handleSubmit = () => {
    submitAttempted.current = true;
    onSubmit();
  };

  React.useEffect(() => {
    if (!submitAttempted.current) return;
    if (!ctaDisabled || !ctaReason) return;
    submitAttempted.current = false;
    const active = document.activeElement;
    // Browsers blur an element the moment it becomes `disabled` (active ===
    // <body>); jsdom leaves it focused (active === the button). Anything else
    // means the user has already moved on — leave their focus alone.
    if (active !== document.body && active !== ctaRef.current) return;
    reasonRef.current?.focus();
  }, [ctaReason, ctaDisabled]);

  const steps = React.useMemo(
    () =>
      sections.map((s) => ({
        id: s.id,
        label: s.label,
        description: s.railDescription ?? (s.optional ? "optional" : undefined),
        status: s.error ? ("warning" as const) : undefined,
      })),
    [sections],
  );
  const railCurrent = Math.max(0, sectionIds.indexOf(active));

  const handleRailClick = (i: number) => {
    const section = sections[i];
    if (!section) return;
    if (section.collapsible) onOpenChange(section.id, true);
    goTo(section.id);
  };

  return (
    <>
      <div className={styles.page}>
        <Link href={backHref} className={styles.backLink}>
          <Glyph name="arrowLeft" size={16} strokeWidth={1.6} />
          {backLabel}
        </Link>
        <h1 className={styles.title}>{title}</h1>
        {subtitle ? <p className={styles.subtitle}>{subtitle}</p> : null}

        <div className={styles.layout}>
          <div className={styles.col}>
            {banner}
            {sections.map((section) => (
              <SectionCard
                key={section.id}
                section={section}
                isOpen={section.collapsible ? !!open[section.id] : true}
                onToggle={() => onOpenChange(section.id, !open[section.id])}
              />
            ))}
          </div>

          <nav className={styles.rail} aria-label="Form sections">
            <Stepper steps={steps} current={railCurrent} orientation="vertical" onStepClick={handleRailClick} />
          </nav>
        </div>
      </div>

      <div className={styles.footer}>
        <div className={styles.ctaReasonRegion} aria-live="polite" aria-atomic="true">
          {ctaReason ? (
            <div id={reasonId} ref={reasonRef} tabIndex={-1} className={styles.ctaReason}>
              <Glyph name="alert" size={14} strokeWidth={1.7} />
              {ctaReason}
            </div>
          ) : null}
        </div>
        <div className={styles.footerRow}>
          <Link href={backHref} className={styles.cancelLink}>
            Cancel
          </Link>
          <span className={styles.footerEnd}>
            {footprint ? <span className={styles.footprint}>{footprint}</span> : null}
            {footprint ? <span className={styles.divider} /> : null}
            <Button
              ref={ctaRef}
              variant="primary"
              size="lg"
              disabled={ctaDisabled}
              title={ctaReason || undefined}
              aria-describedby={ctaReason ? reasonId : undefined}
              onClick={ctaDisabled ? undefined : handleSubmit}
            >
              {ctaLabel}
            </Button>
          </span>
        </div>
      </div>
    </>
  );
}
