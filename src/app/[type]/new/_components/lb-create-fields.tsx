/**
 * lb-create-fields.tsx — small presentational field components for the
 * Load Balancer create screen.
 *
 * Each component takes its data via props only (no closed-over screen state).
 */

import { Glyph } from "@/components/icons";
import { SegmentedControl } from "@/components/ui/segmented-control";

import type { GroupId, IncludeState } from "./_lib/lb-create-model";
import styles from "./servers-create.module.css";
import lb from "./load-balancers-create.module.css";

const NOTE_TONE = {
  info: { box: lb.noteInfo, icon: lb.noteIconInfo, body: lb.noteBodyInfo },
  muted: { box: lb.noteMuted, icon: lb.noteIconMuted, body: lb.noteBodyMuted },
  warning: { box: lb.noteWarning, icon: lb.noteIconWarning, body: lb.noteBodyInfo },
} as const;

export function InfoNote({
  children,
  tone,
}: {
  children: React.ReactNode;
  tone?: "muted" | "info" | "warning";
}) {
  const t = NOTE_TONE[tone ?? "info"];
  return (
    <div className={`${lb.note} ${t.box}`}>
      <span className={`${lb.noteIcon} ${t.icon}`}>
        <Glyph name={tone === "warning" ? "alert" : "info"} size={16} strokeWidth={1.7} />
      </span>
      <div className={`${lb.noteBody} ${t.body}`}>{children}</div>
    </div>
  );
}

export function SkipNote({ what }: { what: string }) {
  return (
    <InfoNote tone="muted">
      Skipped: {what} You can add it from the load balancer page after it is created.
    </InfoNote>
  );
}

export function IncludeToggle({
  label,
  value,
  onChange,
}: {
  label: string;
  value: IncludeState;
  onChange: (v: IncludeState) => void;
}) {
  return (
    <div style={{ marginBottom: 20 }}>
      <SegmentedControl
        value={value}
        onChange={(v) => onChange(v as IncludeState)}
        options={[
          { value: "add", label: `Add ${label}` },
          { value: "skip", label: "Skip for now" },
        ]}
      />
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
