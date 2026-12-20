"use client";

import * as React from "react";

import { Button } from "@/components/ui/button";
import { Glyph } from "@/components/icons";
import { IconButton } from "@/components/ui/icon-button";
import { ReasonTooltip } from "@/components/patterns/reason-tooltip";

import styles from "./FormDialog.module.css";

/** Repeatable field rows with add / remove — allocation pools, host routes. */
export function RepeatRows({
  items,
  columns = 2,
  shares,
  align = "center",
  addLabel = "Add row",
  addAffordance = "link",
  addDisabled,
  addDisabledReason,
  onAdd,
  onRemove,
  disabled,
}: {
  items: { key: string | number; cells: React.ReactNode }[];
  columns?: number;
  /**
   * One proportion per column, defaulting to equal. Equal halves are right
   * when both cells hold the same KIND of value — two addresses, two ports —
   * and wrong when they do not: a short typed word beside a card carrying its
   * own sub-line clips the card, and the sub-line is what the row is read for.
   * A shorter array than `columns` pads with 1.
   */
  shares?: number[];
  /**
   * Cross-axis alignment of a row's cells. `center` is right when every cell
   * is one control of the same height (two addresses, two ports). `start`
   * is for a row whose cells GROW unequally — a one-line input beside a card
   * that gains lines as it fills — where centring floats the short cell into
   * the middle of the tall one.
   * @default "center"
   */
  align?: "center" | "start";
  addLabel?: string;
  /**
   * `plus-row` puts a bare "+" in a row of its own at the end of the list,
   * right-aligned over the remove column, with `addLabel` as its accessible
   * name and tooltip. It is the same control `KeyValueSection`'s
   * section-level Add ships, so the console has ONE "one more row" affordance
   * rather than two. `link` is the default.
   */
  addAffordance?: "link" | "plus-row";
  /**
   * Holds the ADD affordance alone — a cap on how many rows there may be.
   * Distinct from `disabled`, which locks the whole control while a request is
   * in flight: a capped list must still let a row be REMOVED, or the cap is a
   * dead end with the dialog's close button as its only exit.
   */
  addDisabled?: boolean;
  /** Why add is held, on the control itself. A cap the operator meets needs
   *  its reason where they meet it, not on a blocked submit. */
  addDisabledReason?: string;
  onAdd?: () => void;
  onRemove?: (key: string | number) => void;
  disabled?: boolean;
}) {
  const template = Array.from(
    { length: columns },
    (_, i) => `minmax(0, ${shares?.[i] ?? 1}fr)`,
  ).join(" ");

  const addOff = !!disabled || !!addDisabled;
  // A disabled <button> fires no pointer events, so the reason has to be
  // carried by a wrapper — the same shape `KeyValueSection`'s gated Add uses.
  const withReason = (node: React.ReactElement) =>
    addDisabled && addDisabledReason && !disabled ? (
      <ReasonTooltip reason={addDisabledReason}>{node}</ReasonTooltip>
    ) : (
      node
    );

  const add = withReason(
    addAffordance === "plus-row" ? (
      <IconButton size="sm" variant="ghost" disabled={addOff} label={addLabel} onClick={onAdd}>
        <Glyph name="plus" size={16} strokeWidth={1.8} />
      </IconButton>
    ) : (
      <Button
        type="button"
        variant="link"
        size="sm"
        disabled={addOff}
        className={styles.addRow}
        iconLeft={<Glyph name="plus" size={13} strokeWidth={2} />}
        onClick={onAdd}
      >
        {addLabel}
      </Button>
    ),
  );

  return (
    <div className={styles.repeat}>
      {items.map((row, i) => (
        <div
          key={row.key}
          className={styles.repeatRow}
          style={{ gridTemplateColumns: `${template} auto`, alignItems: align }}
        >
          {row.cells}
          <button
            type="button"
            className={styles.iconBtn}
            aria-label={`Remove row ${i + 1}`}
            disabled={disabled}
            onClick={() => onRemove?.(row.key)}
          >
            <Glyph name="close" size={15} strokeWidth={1.9} />
          </button>
        </div>
      ))}
      {addAffordance === "plus-row" ? (
        // Right-aligned over the remove column, so the "+" sits under the
        // column whose glyph it answers.
        <div className={styles.addPlusRow}>{add}</div>
      ) : (
        add
      )}
    </div>
  );
}
