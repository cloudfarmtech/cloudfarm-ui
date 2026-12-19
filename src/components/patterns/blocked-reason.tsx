"use client";

// useBlockedReason — the one carrier for "why is this action held", at the
// dialog and page-form tier.
//
// A native `title=` is mouse-hover-only: the control it explains carries the
// native `disabled`, so tabbing never reaches it, and several screen readers
// drop `title` entirely. `docs/UI-CONVENTIONS.md` § Tooltip rules that an
// explanation is "never the sole carrier" of information — a hover bubble is a
// convenience on top of something reachable, not the thing itself.
//
// The reason is an always-mounted polite live region in the footer, linked to
// the CTA with `aria-describedby`. It is one shared implementation so that
// every dialog and page form that holds a control gives it the same
// accessible shape.
//
// It deliberately does NOT own WHEN to show the reason: a create form must not
// open stating a rule (FormDialog gates on `touched`), while a confirm dialog
// opens already blocked by a static fact and should say so immediately. The
// caller passes the string it has already decided to show.
import * as React from "react";

import { Glyph } from "@/components/icons";

import styles from "./blocked-reason.module.css";
import { hintToneIcon } from "./hint-tone";

export interface BlockedReason {
  /** The always-mounted live region. Goes in `DialogShell`'s `footerLead`, or
   *  immediately above a raw dialog's / a page form's action row. */
  region: React.ReactElement;
  /** Put this on the held control. `undefined` while there is no reason, so a
   *  control with nothing to explain gets no extra attribute. */
  describedBy: string | undefined;
}

export function useBlockedReason(
  /** The reason to PUT ON SCREEN, already gated by the caller. Falsy renders
   *  the region empty — mounted, but with nothing in it. */
  shownReason?: React.ReactNode,
  /** Which edge the message sits against. `end` matches a right-aligned action
   *  row (every dialog); `start` matches a left-aligned one (settings forms). */
  align: "start" | "end" = "end",
): BlockedReason {
  const id = React.useId();
  return {
    // ALWAYS MOUNTED, never conditional: a live region has to exist before its
    // content changes to be announced reliably. Empty it is a 0px flex row
    // whose message carries its own margin, so a surface with no reason keeps
    // a pixel-identical footer.
    //
    // `aria-live="polite"`, not `role="alert"`: the reason changes WHILE the
    // user is filling the form, and an assertive region would cut across
    // whatever is being read at the time.
    region: (
      <div
        className={align === "start" ? styles.regionStart : styles.region}
        aria-live="polite"
        aria-atomic="true"
      >
        {shownReason ? (
          <span id={id} className={styles.reason}>
            <span className={styles.reasonIcon}>
              <Glyph name={hintToneIcon("warning")} size={13} strokeWidth={1.9} />
            </span>
            {shownReason}
          </span>
        ) : null}
      </div>
    ),
    describedBy: shownReason ? id : undefined,
  };
}
