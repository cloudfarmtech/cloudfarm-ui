"use client";

// DialogShell — the chrome EVERY CloudFarm dialog shares. Screens never mount
// it directly: they mount ConfirmDialog, FormDialog or ViewDialog, which mount
// the shell. It owns the scrim, the panel, the three bands, the size scale,
// focus and the in-flight lock, so a chrome decision is made once and every
// dialog inherits it.
//
// The chrome is decided here, once, for all three roles: header and footer
// separated by a hairline with no fill; the bands stay pinned and only the
// body scrolls; below --dialog-narrow the panel goes full-bleed and the footer
// actions stack. Size is a property of a ROLE, not a screen choice:
// compact 440 (confirm) · narrow 480 (form, a single short column) ·
// standard 520 (confirm with a pre-flight, or a form of one short field) ·
// wide 660 (view, and the form default). The scale is CLOSED at those four,
// and a name outside the scale is an authoring error, not a request for a new
// width.
import * as React from "react";

import { Glyph } from "@/components/icons";
import { cn } from "@/lib/utils";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { MidClip } from "./ValueCell";
import { focusAsDialog } from "./dialog-focus";

import styles from "./DialogShell.module.css";

/**
 * How many trailing characters survive the clip. Longer than `MidClip`'s own
 * UUID-tuned default of 6, because what disambiguates two resource NAMES is a
 * word-shaped suffix ("-staging", "-replica") rather than a hex fragment.
 */
const MID_CLIP_TAIL = 8;

/**
 * Whether `MidClip` will actually SPLIT this title, mirroring its own floor: at
 * or under `tail + 4` it renders one un-split span, because there is nothing
 * left to keep on the right. Only a split title takes the hover `title` and the
 * pinned `aria-label` — a heading short enough that no panel can truncate it
 * gains no tooltip repeating what is already fully visible, and needs no
 * author-supplied name to protect a boundary that does not exist.
 */
function willSplit(text: string): boolean {
  return text.length > MID_CLIP_TAIL + 4;
}

/**
 * The header title, one line, truncated in the MIDDLE when it is long —
 * shared by ConfirmDialog, FormDialog and ViewDialog, since all three reach the
 * header only through this shell.
 *
 * The clip is in the MIDDLE rather than a plain trailing ellipsis: what
 * disambiguates two long resource names is the SUFFIX, and a trailing ellipsis
 * eats exactly the part that tells them apart.
 *
 * Truncation is pure CSS (`MidClip`, the same primitive `ValueCell` uses for a
 * clipped identifier row): no measurement, no resize listener, nothing that
 * differs between the server and the first client render. Two consequences are
 * deliberate and load-bearing:
 *
 *  - the ellipsis is drawn by `text-overflow`, so it never enters the DOM: the
 *    heading's text content is still, exactly, the whole title;
 *  - the full text is also on `title`, so a truncated header reads on hover.
 *
 * The clipped heading takes an explicit `aria-label` of the same full title.
 * That is NOT belt-and-braces — name-from-contents is computed per DOM node and
 * each node's text is TRIMMED before the pieces are joined, so a title split
 * across a space ("…for object| storage") announces as "objectstorage", and
 * whether an engine re-inserts the space depends on the computed display of the
 * two halves. Naming the heading outright makes the announced title independent
 * of where the split happens to land. It is the same string as the visible
 * text, so it introduces no name/content mismatch.
 *
 * There is deliberately no character-count threshold. Length is a poor proxy
 * for width — in a `compact` (440) header carrying an icon and a `kind`
 * eyebrow, a 29-character title already wraps to two lines — so any
 * threshold picked to keep short titles' DOM simple leaves a band that still
 * wraps, which is the one thing this must not do. Every string title takes the
 * same path; `MidClip` renders anything too short to be worth splitting as a
 * single un-split span anyway, and a title that fits shows no ellipsis at all.
 *
 * A non-string title (a ReactNode a screen composed itself) is passed straight
 * through: there is no text to split, and it is not this shell's to reshape.
 */
function HeaderTitle({ title }: { title: React.ReactNode }) {
  const text = typeof title === "string" ? title : null;
  if (text == null) return <DialogTitle className={styles.title}>{title}</DialogTitle>;
  const split = willSplit(text);
  return (
    <DialogTitle
      className={cn(styles.title, split && styles.titleClipped)}
      title={split ? text : undefined}
      aria-label={split ? text : undefined}
    >
      <MidClip text={text} tail={MID_CLIP_TAIL} />
    </DialogTitle>
  );
}

/** The whole size scale. Four steps, closed. */
export type DialogRoleSize = "compact" | "narrow" | "standard" | "wide";

const SIZE_CLASS: Record<DialogRoleSize, string> = {
  compact: styles.compact,
  narrow: styles.narrow,
  standard: styles.standard,
  wide: styles.wide,
};

/** Marks the dismiss action, so focus can fall back to it when a body has no control. */
export const DISMISS_ATTR = { "data-dialog-dismiss": "" } as const;

const FOCUSABLE =
  'button:not([disabled]), [href], input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

/**
 * The ONE in-flight indicator — it sits in the submit/confirm button's
 * icon slot so the button does not resize as it enters the pending state, and
 * the label never changes.
 */
export function DialogSpinner({ size = 14 }: { size?: number }) {
  return <span aria-hidden="true" className={styles.spinner} style={{ width: size, height: size }} />;
}

export interface DialogShellProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Always generated from a verb + resource — never hand-written per screen.
   *  A long STRING title never wraps: it stays on one line and clips in the
   *  MIDDLE (see `HeaderTitle`), keeping the disambiguating tail of a resource
   *  name visible. The full text stays the accessible name and the hover title. */
  title: React.ReactNode;
  /** The resource's own name, under the generated title. Set it on any
   *  dialog opened from a table row: "View Flavor" does not say which flavor. */
  subject?: React.ReactNode;
  /** What KIND of thing this dialog is about ("Key pair", "Volume
   *  backup"), on the same line as the title, after it, behind a small
   *  separator dot. Sentence case, muted, no tracking — a human noun, not a
   *  field label. Optional; unset by default so an existing dialog with no
   *  `kind` renders unchanged. */
  kind?: React.ReactNode;
  /** Optional concept glyph beside the title — a substitutable slot, not tied
   *  to any one resource. Unset by default; every existing dialog renders
   *  unchanged. */
  icon?: React.ReactNode;
  size?: DialogRoleSize;
  /** Request in flight: the X, Esc and the scrim stop dismissing, aria-busy is set. */
  pending?: boolean;
  /** `false` locks every close affordance (the one-time-secret interlock). */
  dismissible?: boolean;
  /** Footer-left slot — filled by the role components only; a screen has no footer slot. */
  secondary?: React.ReactNode;
  /** Footer LEAD row — a full-width band row ABOVE the action row, inside the
   *  same footer band. Filled by the role components only (today: FormDialog's
   *  always-mounted blocked-submit reason region). The footer is the shell's to
   *  lay out — a role must not wrap its own actions to get a second row, or the
   *  narrow-viewport stacking contract below would have to be restated per
   *  role. Absent by default: with no lead the footer renders exactly the row
   *  it always did, at the same height. */
  footerLead?: React.ReactNode;
  /** Footer-right cluster — filled by the role components only. */
  actions?: React.ReactNode;
  /** When provided, body+footer are wrapped in <form onSubmit> (FormDialog). */
  onSubmit?: (e: React.FormEvent) => void;
  /** Restores focus to the invoking trigger when the dialog closes (a11y). */
  onCloseAutoFocus?: (event: Event) => void;
  children?: React.ReactNode;
}

export function DialogShell({
  open,
  onOpenChange,
  title,
  subject,
  kind,
  icon,
  size = "standard",
  pending = false,
  dismissible = true,
  secondary,
  footerLead,
  actions,
  onSubmit,
  onCloseAutoFocus,
  children,
}: DialogShellProps) {
  const bodyRef = React.useRef<HTMLDivElement>(null);
  const locked = pending || !dismissible;

  const dismiss = () => {
    if (!locked) onOpenChange(false);
  };

  // Focus lands on the first control in the BODY — the first field of a form,
  // the gate input of a confirm — never on a destructive action (Radix's own
  // default would take the header X, which is first in the DOM). With no body
  // control it falls back to the dismiss action — but only while it is
  // actually focusable: a locked/pending dialog disables it, and `.focus()`
  // on a disabled element is a silent no-op, so no focus ring would show.
  // With NO focusable target at all, focus falls to the panel itself —
  // Radix's own Content root carries `tabIndex={-1}` for exactly this case —
  // so a pending dialog still has a keyboard-focus anchor instead of none.
  const handleOpenAutoFocus = (event: Event) => {
    const panel = event.currentTarget as HTMLElement | null;
    const target =
      bodyRef.current?.querySelector<HTMLElement>(FOCUSABLE) ??
      panel?.querySelector<HTMLElement>("[data-dialog-dismiss]:not([disabled])") ??
      panel;
    if (!target) return;
    event.preventDefault();
    // The dialog's OWN opening focus, not the operator's — `focusAsDialog`
    // marks the dispatch so a `ChoiceList`/`Combobox` landed on here keeps its
    // panel closed instead of painting it over the rest of the dialog. Every
    // later focus — a real Tab, a re-focus after the operator interacts
    // elsewhere — carries no marker and opens as always.
    focusAsDialog(target);
  };

  const keepOpen = (event: { preventDefault: () => void }) => {
    if (locked) event.preventDefault();
  };

  const body = (
    <div ref={bodyRef} className={styles.body}>
      {children}
    </div>
  );

  const footer = (secondary ?? footerLead ?? actions) ? (
    <div data-slot="dialog-footer" className={styles.footer}>
      {footerLead}
      <div className={cn(styles.footerRow, secondary && styles.footerSplit)}>
        {secondary ? <div className={styles.secondary}>{secondary}</div> : null}
        <div className={styles.actions}>{actions}</div>
      </div>
    </div>
  ) : null;

  return (
    <Dialog open={open} onOpenChange={(next) => (next ? onOpenChange(true) : dismiss())}>
      <DialogContent
        showClose={false}
        aria-busy={pending || undefined}
        className={cn(styles.panel, SIZE_CLASS[size])}
        overlayClassName={styles.overlay}
        onCloseAutoFocus={onCloseAutoFocus}
        onOpenAutoFocus={handleOpenAutoFocus}
        onEscapeKeyDown={keepOpen}
        onPointerDownOutside={keepOpen}
        onInteractOutside={keepOpen}
      >
        <div className={styles.header}>
          <div className={styles.headingGroup}>
            {icon != null ? <span aria-hidden="true" className={styles.icon}>{icon}</span> : null}
            <div className={styles.heading}>
              <div className={styles.titleRow}>
                <HeaderTitle title={title} />
                {kind != null && kind !== "" ? (
                  <>
                    <span aria-hidden="true" className={styles.kindDot} />
                    <span className={styles.kind}>{kind}</span>
                  </>
                ) : null}
              </div>
              {subject != null ? <p className={styles.subject}>{subject}</p> : null}
            </div>
          </div>
          <button
            type="button"
            aria-label="Close"
            className={styles.close}
            disabled={locked}
            onClick={dismiss}
          >
            <Glyph name="close" size={18} strokeWidth={1.8} />
          </button>
        </div>

        {onSubmit ? (
          <form onSubmit={onSubmit} className={styles.form}>
            {body}
            {footer}
          </form>
        ) : (
          <>
            {body}
            {footer}
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
