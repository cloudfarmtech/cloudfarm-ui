/**
 * server-detail-dialog-types.ts — shared dialog/confirm types for the Server
 * detail screen.
 *
 * Lives apart from ServerDetailClient.tsx so downstream modules (ActionBar,
 * NetworksSection/VolumesSection/SnapshotsSection, ConfirmDialog, and the main
 * screen) can import these without depending on the client file.
 */

import { type PickerOption } from "@/hooks/use-server-pickers";
import type { ConfirmTarget } from "@/components/patterns/ConfirmDialog";
import type { HintTone } from "@/components/patterns/hint-tone";

/**
 * The confirm flows the Instance detail screen owns. Each maps to a verb +
 * resource type in `CONFIRM_KINDS` (server-detail-dialogs.tsx) — the title, the
 * lede, the commit label and the type-to-confirm string are all GENERATED from
 * that pair plus `targets`, so a call site never writes one.
 */
type ConfirmKind =
  | "rebuild"
  // The interrupting lifecycle actions. Each name is EXACTLY its
  // `LifecycleAction` key (`reboot`, not `softReboot`), because the confirm
  // handler passes the kind straight to `onAction` — `onAction` is typed
  // `(name: string) => void`, so a mismatch is a silent runtime no-op, not a
  // type error.
  | "stop"
  | "reboot"
  | "hardReboot"
  | "pause"
  | "suspend"
  | "shelve"
  | "delete"
  | "detachfip"
  | "detachiface"
  | "detachvol"
  | "delsnap";

interface ConfirmConfig {
  kind: ConfirmKind;
  /** What the action runs on — names the lede and derives the gate string. */
  targets: ConfirmTarget[];
  /** One consequence clause under the lede. Never a restatement of the lede. */
  consequence?: string;
  consequenceTone?: HintTone;
  // The raw service id of the row being detached / deleted, carried from the
  // section row so the confirm handler can fire the mutation. Exactly one is
  // set per detach/delete confirm; none for rebuild / delete / the lifecycle
  // kinds.
  volumeId?: string;
  portId?: string;
  fipId?: string;
  imageId?: string;
}

type DialogValues = Record<
  string,
  string | string[] | string[][] | Record<string, boolean>
>;

/** A select option that carries a distinct value + display label. */
interface DlgOption {
  value: string;
  label: string;
}
type SelectOptions = string[] | DlgOption[];

interface DialogField {
  key: string;
  label?: string;
  type:
    | "text"
    | "password"
    | "select"
    | "flavor"
    | "segment"
    | "sgtransfer"
    | "textarea";
  required?: boolean;
  hint?: string;
  /**
   * select/segment options. Segment uses [value, label] tuples. Select accepts
   * plain strings, {value,label} objects, OR a function of the current values
   * (so a select can depend on a sibling field — e.g. subnet ← network).
   */
  options?:
    | string[]
    | Array<[string, string]>
    | DlgOption[]
    | ((values: DialogValues) => SelectOptions);
  /**
   * Show the warning/leak hint beneath this select when a non-default option is
   * chosen (attach-by-subnet creates a port first, which can leak on failure).
   */
  leakHint?: boolean;
  /** sgtransfer rows: [name, summary]. */
  groups?: Array<[string, string]>;
  /** Show the field only when this predicate holds (conditional fields). */
  when?: (values: DialogValues) => boolean;
  /**
   * Opt-in ONLY (default false / unset): for destructive or allocating
   * actions where auto-picking the first live option can silently trigger
   * the wrong thing (rebuild from an arbitrary image, attach to an arbitrary
   * network, allocate from the wrong external pool), suppress the
   * auto-select-first-option fallback entirely — the field renders with NO
   * value chosen (a `placeholder` option, if given) and the dialog's submit
   * stays disabled until the operator makes an explicit valid choice. Every
   * other select field keeps the existing auto-select-first-option default.
   */
  noDefault?: boolean;
  /**
   * Placeholder option (value "") rendered first when `noDefault` is set —
   * selected by default until the operator picks a real option; stays in the
   * list afterwards as an explicit "unselect" choice, mirroring the
   * `<option value="">Select a…</option>` convention in
   * `routers-detail-dialogs.tsx`.
   */
  placeholder?: string;
  /**
   * Picker data read from the backend (value/label pairs) — when present the
   * field renders these instead of the static `options`, and `liveState` drives
   * the inline loading / empty / error treatment (CONTRIBUTING.md, "Required
   * states"). Absent for fields with no picker (plain text/password).
   */
  liveOptions?: PickerOption[];
  liveState?: { isLoading: boolean; isError: boolean; isEmpty: boolean };
  /**
   * Replaces the generic "Options failed to load, close and retry" block
   * reason when THIS field's picker is errored. For a field whose live state
   * folds in a read the field is not named after — the floating-IP dialog's
   * target port, which cannot be trusted without the Networks section's answer
   * about which addresses are already taken — the generic wording blames the
   * wrong read. One clause, no trailing full stop, no service name
   * (docs/UI-CONVENTIONS.md).
   */
  errorReason?: string;
}

interface DialogConfig {
  kind: string;
  /** Muted info note, rendered above the fields (the dialog's `note` slot). */
  note?: string;
  initial: DialogValues;
  fields: DialogField[];
}

export type {
  ConfirmKind,
  ConfirmConfig,
  DialogValues,
  DlgOption,
  SelectOptions,
  DialogField,
  DialogConfig,
};
