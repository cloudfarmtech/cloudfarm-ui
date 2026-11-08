"use client";

import * as React from "react";

import { InlineSkeleton } from "@/components/patterns/InlineSkeleton";
import { Button } from "@/components/ui/button";
import { Glyph } from "@/components/icons";
import type { PickerState } from "./create-stubs";
import styles from "./servers-create.module.css";

/**
 * PickerSurface — wraps a picker (image / flavor / network / …) and renders the
 * three required data states around it: loading (skeleton), empty (no options),
 * error (retry). The caller maps its query status onto `state`.
 *
 * The loading branch reserves the box the READY branch will take, so a plain
 * Select (Availability zone, Image, Flavor, Boot volume type, Server group) does
 * not wait as a stack of two fields and then arrive as one. The shape is
 * declared by the caller (`shape`), the count follows from it, and the bars are
 * sized from the resolved content's own tokens rather than a hand-picked height.
 * This is the create-screen half of the rule that retires `skeletonCols` on the
 * detail tier — see `section-state-skeleton-cols-retired.test.ts`.
 *
 * It also FORWARDS the validation wiring, because it sits between `FormField`
 * and the real control: `FormField` clones `aria-invalid`/`aria-describedby`
 * onto its direct child, and a child that destructures a fixed prop list drops
 * them silently. That applies to every `FormField > PickerSurface >
 * Select|Combobox` on the create screens.
 */
/**
 * What the ready branch will draw, and so what the loading branch must reserve.
 * `control` is one form field — the majority of call sites and the only safe
 * default: a picker that says nothing about its shape is a Select.
 */
export type PickerShape = "control" | "cards" | "panel";

const SKELETON_CLASS: Record<PickerShape, string> = {
  control: styles.pickerSkeleton,
  cards: styles.pickerSkeletonCard,
  panel: styles.pickerSkeletonPanel,
};

export function PickerSurface({
  state,
  shape = "control",
  rows = shape === "cards" ? 2 : 1,
  emptyMessage = "Nothing to choose from yet.",
  emptyAction,
  onRetry,
  children,
  "aria-invalid": ariaInvalid,
  "aria-describedby": ariaDescribedBy,
}: {
  state: PickerState;
  /**
   * The shape the ready branch resolves to. Sizes the loading placeholder and
   * sets its default count: `control` and `panel` are one thing, `cards` is a
   * list whose length nobody can know while it is still loading. @default "control"
   */
  shape?: PickerShape;
  /**
   * Placeholder bars while loading. Only a `cards` list has a reason to move
   * off its default — one control is one bar, and passing 2 for a single
   * Select would reserve a phantom second field.
   */
  rows?: number;
  emptyMessage?: string;
  /**
   * Optional remedy control beside the empty message, for an empty state the
   * operator can actually act on ("…attach it to a router" → Go to Routers).
   * Mirrors the error branch's Retry placement, so a picker with a way out
   * doesn't hand-roll a fourth copy of this markup.
   */
  emptyAction?: React.ReactNode;
  onRetry?: () => void;
  children: React.ReactNode;
  /** Cloned on by `FormField`; forwarded to `children`. See the note above. */
  "aria-invalid"?: boolean | "true" | "false";
  /** Cloned on by `FormField`; forwarded to `children`. See the note above. */
  "aria-describedby"?: string;
}) {
  if (state === "loading") {
    return (
      <div className={styles.pickerStates} aria-busy="true">
        {Array.from({ length: rows }).map((_, i) => (
          <InlineSkeleton key={i} className={SKELETON_CLASS[shape]} />
        ))}
      </div>
    );
  }
  if (state === "error") {
    return (
      <div className={styles.pickerState}>
        <p className={styles.pickerStateText}>
          Couldn’t load these options.
        </p>
        <Button
          variant="secondary"
          size="sm"
          onClick={onRetry}
          iconLeft={<Glyph name="refresh" size={16} />}
        >
          Retry
        </Button>
      </div>
    );
  }
  if (state === "empty") {
    return (
      <div className={styles.pickerState}>
        <p className={styles.pickerStateText}>{emptyMessage}</p>
        {emptyAction}
      </div>
    );
  }
  // Ready — the only branch that has a control to carry the wiring. The other
  // three render a skeleton, a message or a Retry, and there is nothing to mark.
  if (
    (ariaInvalid !== undefined || ariaDescribedBy !== undefined) &&
    React.isValidElement(children)
  ) {
    const childProps = children.props as {
      "aria-describedby"?: string;
      "aria-invalid"?: boolean | "true" | "false";
    };
    // Merge rather than overwrite: a control may already describe itself.
    const describedBy = Array.from(
      new Set(
        [...(childProps["aria-describedby"]?.split(/\s+/) ?? []), ...(ariaDescribedBy?.split(/\s+/) ?? [])].filter(
          Boolean,
        ),
      ),
    ).join(" ");
    return React.cloneElement(children, {
      ...(describedBy ? { "aria-describedby": describedBy } : {}),
      ...(childProps["aria-invalid"] === undefined && ariaInvalid !== undefined
        ? { "aria-invalid": ariaInvalid }
        : {}),
    } as React.HTMLAttributes<HTMLElement>);
  }
  return <>{children}</>;
}
