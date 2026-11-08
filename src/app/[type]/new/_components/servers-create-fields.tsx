"use client";

/**
 * servers-create-fields.tsx — pure, prop-only leaf helpers for the Instance
 * (Nova server) create screen.
 *
 * Each export takes everything via props/args and closes over no
 * ServersCreateClient state.
 */

import { Checkbox } from "@/components/ui/checkbox";

import { Glyph } from "@/components/icons";
import { type PickerState } from "./create-stubs";
import type { GroupId } from "./ServersCreateClient";
import styles from "./servers-create.module.css";

/** Megabytes → whole gigabytes for display (Nova flavor RAM / Glance min_ram). */
export function mbToGb(mb: number): number {
  return Math.round(mb / 1024);
}

/** Map a live TanStack query status + result count onto a PickerState. */
export function qState(
  q: { isError: boolean; isPending: boolean },
  count: number,
): PickerState {
  if (q.isError) return "error";
  if (q.isPending) return "loading";
  if (count === 0) return "empty";
  return "ready";
}

export function CheckRow({
  checked,
  onToggle,
  label,
  disabled,
}: {
  checked: boolean;
  onToggle: () => void;
  label: string;
  disabled?: boolean;
}) {
  return (
    <label className={`${styles.checkRow} ${disabled ? styles.checkRowDisabled : ""}`}>
      <Checkbox
        checked={checked}
        onCheckedChange={disabled ? undefined : onToggle}
        disabled={disabled}
        aria-label={label}
      />
      <span className={styles.checkRowLabel}>{label}</span>
    </label>
  );
}

export function DestructiveRow({
  label,
  on,
  toggle,
}: {
  label: string;
  on: boolean;
  toggle: () => void;
}) {
  return (
    <div className={`${styles.destructive} ${on ? styles.destructiveOn : ""}`}>
      <div className={styles.destructiveHit} onClick={toggle}>
        <span className={styles.checkboxSlot}>
          <Checkbox checked={on} aria-label={label} />
        </span>
        <span style={{ flex: 1 }}>
          <span className={styles.destructiveHead}>
            <span className={`${styles.destructiveIcon} ${on ? styles.destructiveIconOn : ""}`}>
              <Glyph name="alert" size={16} strokeWidth={1.8} />
            </span>
            <span className={`${styles.destructiveTitle} ${on ? styles.destructiveTitleOn : ""}`}>
              {label}
            </span>
          </span>
          {on ? (
            <span className={`${styles.destructiveBody} ${styles.destructiveBodyOn}`}>
              Data loss: the volume and everything on it is destroyed with the instance.
            </span>
          ) : null}
        </span>
      </div>
    </div>
  );
}

export function ReviewRow({
  label,
  value,
  danger,
  grp,
  goTo,
  noTop,
}: {
  label: string;
  /** A ReactNode, not a string: the Tags row prints CHIPS. Joining a tag set
   *  with ", " re-encodes what the editor just decoded, and a tag may contain
   *  a space. */
  value: React.ReactNode;
  danger?: boolean;
  grp: GroupId;
  goTo: (id: GroupId) => void;
  noTop?: boolean;
}) {
  return (
    <div className={`${styles.reviewRow} ${noTop ? styles.reviewRowNoTop : ""}`}>
      <span className={styles.reviewKey}>{label}</span>
      <span className={`${styles.reviewVal} ${danger ? styles.reviewValDanger : ""}`}>{value}</span>
      <button type="button" className={styles.editBtn} onClick={() => goTo(grp)}>
        Edit
      </button>
    </div>
  );
}
