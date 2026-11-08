"use client";

import * as React from "react";

import { Input } from "@/components/ui/input";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { Select } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toast";
import { ConfirmDialog, type ConfirmFact, type ConfirmTarget } from "@/components/patterns/ConfirmDialog";
import {
  FormDialog,
  NumberStepper,
  type FormDialogField,
  type FormDialogGroup,
} from "@/components/patterns/FormDialog";
import { SecretReveal } from "@/components/patterns/SecretReveal";
import { opTitle, propertyTitle, VERBS, type Verb } from "@/lib/notifications";
import { canIncremental } from "@/lib/openstack/backup-incremental";

import {
  buildVolumeMenu,
  eligible,
  ERROR_STATUSES,
  isError,
  isProgress,
  latestAvailableSnapshot,
  menuReason,
  PROGRESS_STATUSES,
  reason,
  VolumeGlyph,
  type VolumeActionKey,
  type VolumeFacts,
} from "./_lib/volume-action-gating";

/**
 * Shared Volume action model — the single source of truth for the grouped flat
 * action menu (section headers + dividers, no nested flyouts) AND its dialogs,
 * so the list row-menu and the detail action bar stay identical. No API is
 * called here — submit is delegated to the `onSubmit` prop (the live
 * Cinder/Nova mutation), and the config's `toast` is the one-shot success toast
 * for an action the global operation notifications do not track.
 *
 * The pure gating/menu model (VolumeFacts, eligible, reason, menuReason,
 * buildVolumeMenu + the glyph/label/icon leaves they depend on) lives in
 * `./_lib/volume-action-gating` and is re-exported below so importers see one
 * surface.
 */

export {
  buildVolumeMenu,
  eligible,
  ERROR_STATUSES,
  isError,
  isProgress,
  latestAvailableSnapshot,
  menuReason,
  PROGRESS_STATUSES,
  reason,
  VolumeGlyph,
};
export type { VolumeActionKey, VolumeFacts };

export const VTYPES = [
  "SSD · general",
  "SSD · high-IOPS",
  "NVMe · high-IOPS",
  "HDD · capacity",
  "Encrypted-LUKS · SSD",
];

export const INSTANCE_OPTIONS = [
  { value: "a3f9c21e-7b04", label: "web-prod-01 · fra1-a · ACTIVE" },
  { value: "0b513e8a-9c21", label: "db-primary · fra1-a · ACTIVE" },
  { value: "e2b61c77-0a3d", label: "staging-app · fra1-b · ACTIVE" },
];

/* ----------------------------- dialog configs ----------------------------- */

type FieldType = "text" | "textarea" | "number" | "select" | "checkbox" | "segment";

interface DialogField {
  key: string;
  label: string;
  type: FieldType;
  required?: boolean;
  options?: Array<string | { value: string; label: string }> | Array<[string, string]>;
  when?: (vals: DialogValues) => boolean;
  hint?: string;
  placeholder?: string;
  mono?: boolean;
}

/** A dialog value — one scalar per field key. */
type DialogValue = string | number | boolean;
type DialogValues = Record<string, DialogValue>;

export interface VolumeDialogConfig {
  key: VolumeActionKey;
  kind: "form" | "confirm" | "transfer";
  /** The volume's own name — the only thing a `ConfirmDialog` target/gate needs;
   *  the title/submit label are generated, not carried here. */
  name: string;
  /** Static pair, or a function of the SUBMITTED values for an action whose
   *  confirmation depends on what was typed — Edit renames the volume, so a
   *  pair frozen at dialog-open time would report the pre-edit name back. */
  toast?: [string, string] | ((vals: DialogValues) => [string, string]);
  /** Overrides the generic `${title} failed` rejection-toast title with the
   *  verb-first grammar (opTitle/propertyTitle) — set alongside `toast` for
   *  actions routed through it. */
  errorTitle?: string;
  note?: string;
  /** `confirm` kind only — becomes the generated `ConfirmDialog`'s `consequence`. */
  body?: string;
  /** `confirm` kind only — fact pairs shown under `body`. Used by the
   *  property-changing confirms, whose generated title names the RESOURCE
   *  ("Change Volume") and so cannot name the property: the pair spells out
   *  which property moves and from what to what. */
  facts?: ConfirmFact[];
  cascade?: boolean;
  /** True when `cascade` must be checked before submit can proceed. */
  cascadeRequired?: boolean;
  /** Inline explanation shown under the cascade checkbox while it's required
   *  and unchecked — follows the same "Cinder will reject this: …" template as
   *  the force-checkbox errors on the sibling backup/snapshot dialogs. */
  cascadeReason?: string;
  requireType?: string;
  minSize?: number;
  initial?: DialogValues;
  fields?: DialogField[];
  valid?: (vals: DialogValues) => boolean;
  fieldError?: (key: string, vals: DialogValues) => string | null;
}

function today(): string {
  return new Date().toISOString().slice(0, 10);
}

/**
 * Live option overrides for the picker-bearing dialogs. The caller passes real
 * instances (attach) and volume types (retype) so the dialogs write real ids
 * instead of the placeholder lists. Omitted → placeholders.
 */
export interface DialogLiveOptions {
  /** Attach target instances: {value: serverId, label}. */
  instances?: Array<{ value: string; label: string }>;
  /** Retype target volume-type names. */
  volumeTypes?: string[];
}

/** Build the dialog config for an action. */
export function dialogConfig(
  key: VolumeActionKey,
  v: VolumeFacts,
  live?: DialogLiveOptions,
): VolumeDialogConfig | null {
  const nm = v.name;
  switch (key) {
    case "edit":
      return {
        key, name: nm, kind: "form",
        // Reads the SUBMITTED name: after a rename the confirmation has to name
        // what the volume is now, not what it was when the dialog opened.
        toast: (vals) => {
          const next = String(vals.name ?? "").trim() || nm;
          return [
            opTitle("success", { verb: VERBS.edit, type: "volumes", name: next }),
            next === nm
              ? `${next} — name & description saved.`
              : `${nm} is now ${next} — name & description saved.`,
          ];
        },
        errorTitle: opTitle("error", { verb: VERBS.edit, type: "volumes", name: nm }),
        initial: { name: nm, desc: v.desc ?? "" },
        fields: [
          { key: "name", label: "Name", type: "text", required: true },
          { key: "desc", label: "Description", type: "textarea" },
        ],
      };
    case "snapshot":
      return {
        key, name: nm, kind: "form",
        toast: ["Snapshot requested", "Creating a copy-on-write snapshot (202)."],
        note: "Creates the volume almost instantly. It initially shares unchanged data with the source and uses more storage as its contents change.",
        initial: { name: `${nm}-snap-${today()}`, desc: "", force: v.attached },
        fields: [
          { key: "name", label: "Snapshot name", type: "text", required: true },
          { key: "desc", label: "Description", type: "text" },
          ...(v.attached
            ? [{ key: "force", label: "Force (volume is in use)", type: "checkbox" as const, hint: "Snapshots an attached volume. Flush writes first for a consistent image." }]
            : []),
        ],
        // Force is pre-checked when attached, but if the user manually unchecks
        // it, block submit rather than letting Cinder 400.
        valid: (vals) => !v.attached || !!vals.force,
        fieldError: (fk, vals) =>
          fk === "force" && v.attached && !vals.force ? `${nm} is in use. Select Force to snapshot it while attached.` : null,
      };
    case "backup": {
      // Incremental gate. Cinder auto-bases a new incremental on
      // THIS volume's latest `available` backup (chosen by the server, NOT a
      // user-picked parent — `POST /backups` accepts no parent id) and rejects
      // (async 400 → a stuck `Error` backup) one taken after the volume grew past
      // that base's size. So there is no "Full backup" selector; the base is
      // implicit. `backupBase` carries {hasBase, baseSize}: omitted → block
      // Incremental (safe default — no proof of a valid base). Full is always
      // allowed. Shared gate: src/lib/openstack/backup-incremental.
      const base = v.backupBase ?? { hasBase: false };
      const incAllowed = canIncremental(base, v.size);
      const isInc = (vals: DialogValues) => vals.backupType === "Incremental";
      const incReason = !base.hasBase
        ? `Cinder will reject an incremental backup: ${nm} has no prior full backup. Take a full backup first.`
        : `Cinder will reject an incremental backup: ${nm} has grown since its last backup (${base.baseSize} GiB → ${v.size} GiB). Take a new full backup first.`;
      return {
        key, name: nm, kind: "form",
        toast: ["Backup requested", `Backing up ${nm} (202).`],
        note: "A full or incremental copy stored in the backup service, independent of the volume.",
        initial: { name: `${nm}-backup-${today()}`, desc: "", backupType: "Full", force: v.attached },
        fields: [
          { key: "name", label: "Backup name", type: "text", required: true },
          { key: "desc", label: "Description", type: "text" },
          { key: "backupType", label: "Type", type: "select", options: ["Full", "Incremental"], required: true },
          ...(v.attached ? [{ key: "force", label: "Force (volume is in use)", type: "checkbox" as const }] : []),
        ],
        // Block submit when Incremental is chosen but disallowed (grown / no base)
        // so an invalid incremental can never fire → no persistent `Error` backup.
        // Also block submit when the volume is in-use and Force has been
        // manually unchecked — Cinder requires force=true to back up an
        // attached volume and 400s otherwise.
        valid: (vals) => (!isInc(vals) || incAllowed) && (!v.attached || !!vals.force),
        fieldError: (fk, vals) => {
          if (fk === "force" && v.attached && !vals.force) return `${nm} is in use. Select Force to snapshot it while attached.`;
          if (fk === "backupType" && isInc(vals) && !incAllowed) return incReason;
          return null;
        },
      };
    }
    case "image":
      return {
        key, name: nm, kind: "form",
        toast: ["Image requested", `Uploading ${nm} to an image (202).`],
        note: "Uploads this volume’s contents to an image you can boot new instances from.",
        initial: { imageName: `${nm}-image`, disk: "qcow2", container: "bare", force: v.attached },
        fields: [
          { key: "imageName", label: "Image name", type: "text", required: true },
          { key: "disk", label: "Disk format", type: "select", options: ["qcow2", "raw", "vmdk"] },
          { key: "container", label: "Container format", type: "select", options: ["bare", "ovf"] },
          ...(v.attached ? [{ key: "force", label: "Force (volume is in use)", type: "checkbox" as const }] : []),
        ],
      };
    case "revert":
      return {
        key, name: nm, kind: "confirm",
        toast: ["Revert requested", `${nm} — reverting to its most recent snapshot (202).`],
        // Cinder always reverts to the LATEST snapshot, so there is nothing to
        // choose — but a destructive restore must still say WHICH point in time
        // it is restoring, which "its most recent snapshot" alone does not say.
        facts: v.latestSnapshotName
          ? [
              { label: "Restore point", value: v.latestSnapshotName },
              ...(v.latestSnapshotCreated
                ? [{ label: "Taken", value: v.latestSnapshotCreated }]
                : []),
            ]
          : undefined,
        body: v.latestSnapshotName
          ? `Restores ${nm} to “${v.latestSnapshotName}”. Any data written since that snapshot is permanently lost. The volume must be detached.`
          : "Reverts to its most recent snapshot. Any data written since then is permanently lost. The volume must be detached.",
      };
    case "attach": {
      const instances = live?.instances && live.instances.length > 0 ? live.instances : INSTANCE_OPTIONS;
      return {
        key, name: nm, kind: "form",
        note: "Attaches this volume to the selected instance.",
        toast: ["Attach requested", `${nm} — attaching to the selected instance.`],
        // No preselected instance. Defaulting to `instances[0]` would let a
        // confirm that touched nothing attach the volume to whichever instance
        // happens to sort first — the choice must be made, not inherited.
        initial: { instance: "", device: "" },
        fields: [
          { key: "instance", label: "Instance", type: "select", options: instances, required: true, placeholder: "Select an instance" },
          { key: "device", label: "Device path (optional)", type: "text", placeholder: "/dev/vdb", mono: true },
        ],
      };
    }
    case "detach": {
      const atts = v.attachments ?? [];
      const who = atts[0] ? `${atts[0].serverName} (${atts[0].device})` : "its instance";
      return {
        key, name: nm, kind: "confirm",
        toast: ["Detach requested", `${nm} — detaching.`],
        body: `Detaches from ${who}. Flush in-flight writes first. The volume is kept and returns to Available.`,
      };
    }
    case "extend":
      // No preset grow: a default such as `size: v.size + 50` would let an
      // inattentive confirm over-allocate 50 GiB of quota/capacity. `minSize`
      // clamps the NumberStepper's starting value to the CURRENT size (not
      // actionable — `valid` below still demands strictly greater), never a
      // preset grow.
      return {
        key, name: nm, kind: "form",
        toast: ["Extend requested", `${nm} — extending (online resize, 202).`],
        note: "Grow only: size can increase but never shrink. An attached volume can be extended while it stays in use.",
        minSize: v.size, initial: { size: v.size },
        fields: [{ key: "size", label: "New size (GiB)", type: "number", required: true }],
        // No `fieldError` here: the NumberStepper clamps to `min` (the current
        // size) on commit, so the only reachable "invalid" value is the
        // untouched floor itself — an ever-present error text under a field
        // the operator hasn't touched is naggy before input. `valid`
        // (submit-disabled) + the grow-only `note` above carry the constraint
        // instead.
        valid: (vals) => Number(vals.size) > v.size,
      };
    case "retype": {
      const vtypes = live?.volumeTypes && live.volumeTypes.length > 0 ? live.volumeTypes : VTYPES;
      // The dialog opens on the volume's CURRENT type, not a fixed position in
      // the type list — otherwise the field would misreport the current type AND
      // a confirm that touched nothing would retype the volume.
      // `current` is "" when the caller carries no type data, which disables the
      // same-type guard below rather than guessing.
      const current = v.volumeType && vtypes.includes(v.volumeType) ? v.volumeType : "";
      return {
        key, name: nm, kind: "form",
        toast: ["Retype requested", `${nm} — changing volume type (202).`],
        // Both rollback gates, stated up front. Cinder skips the copy silently
        // in either case and still answers 202, so the operator is told before
        // submitting rather than after the result comes back unchanged.
        note:
          (current ? `Currently ${current}. ` : "") +
          "Moving to a type on different storage has to copy the data. Cinder skips that copy — leaving the type unchanged — if Migration policy is Never, or if the volume has snapshots.",
        initial: { vtype: current || vtypes[0] || "", policy: "on-demand" },
        fields: [
          { key: "vtype", label: "New volume type", type: "select", options: vtypes, required: true },
          { key: "policy", label: "Migration policy", type: "segment", options: [["never", "Never"], ["on-demand", "On demand"]] },
        ],
        // Submitting the type the volume already has is a no-op Cinder still
        // runs; block it rather than spend a retype on it.
        valid: (vals) => !!vals.vtype && (!current || vals.vtype !== current),
        fieldError: (fk, vals) =>
          fk === "vtype" && current && vals.vtype === current
            ? `${nm} is already ${current}. Choose a different type.`
            : null,
      };
    }
    case "bootable":
      return {
        key, name: nm, kind: "confirm",
        toast: [propertyTitle("success", { verb: VERBS.change, property: "Bootable", type: "volumes", name: nm }), `${nm} — bootable is now ${v.bootable ? "Disabled" : "Enabled"}.`],
        errorTitle: propertyTitle("error", { verb: VERBS.change, property: "Bootable", type: "volumes", name: nm }),
        // The generated title names the resource ("Change Volume"), so the
        // property being changed — and its before → after — lives here.
        facts: [{ label: "Bootable", value: v.bootable ? "Enabled → Disabled" : "Disabled → Enabled" }],
        body: v.bootable
          ? "Clears the bootable flag, so the volume can no longer launch an instance directly. The volume must be detached and Available."
          : "Marks the volume bootable so it can launch an instance directly. The volume must be detached and Available.",
      };
    case "transfer":
      return {
        key, name: nm, kind: "transfer",
        initial: { name: `${nm}-transfer` },
        fields: [{ key: "name", label: "Transfer name", type: "text", required: true }],
      };
    case "delete":
      // No static `toast` here: the single-volume delete is tracked end-to-end
      // by the global operation-notification system (useDeleteVolume →
      // useTrackedMutation + pollUntilReady), which owns the pending → success |
      // error toast. A static "Delete requested" one-shot would double up.
      return {
        // The VOLUME is a top-level resource in this slot, so `confirmTitle`
        // generates it Title Case — "Delete Volume". This is NOT in tension with
        // the sentence-case row deletes on volumes-detail: those name a SNAPSHOT
        // or a BACKUP sitting in a sub-resource slot. The volume itself is
        // top-level from every screen, including its own detail page — casing
        // follows the slot, not the screen.
        key, name: nm, kind: "confirm",
        requireType: nm, cascade: v.hasSnapshots, cascadeRequired: v.hasSnapshots,
        cascadeReason: `${nm} has dependent snapshots. Select the checkbox above to delete them too, or delete them individually first.`,
        // A volume with dependent snapshots must either cascade or be blocked;
        // leaving the cascade box unchecked and submitting guarantees a Cinder
        // 400.
        valid: (vals) => !v.hasSnapshots || !!vals.__cascade,
        body: `Permanently delete ${nm} and the data on it. This action cannot be undone.`,
      };
    case "resetstatus":
      return {
        key, name: nm, kind: "form",
        toast: [propertyTitle("success", { verb: VERBS.reset, property: "Status", type: "volumes", name: nm }), `${nm} — status reset (admin).`],
        errorTitle: propertyTitle("error", { verb: VERBS.reset, property: "Status", type: "volumes", name: nm }),
        note: "Forces the status field without performing the underlying operation. Use only to clear a stuck state.",
        initial: { status: "available" },
        fields: [{ key: "status", label: "New status", type: "select", options: ["available", "in-use", "error", "maintenance"] }],
      };
    case "migrate":
      return {
        key, name: nm, kind: "form",
        toast: ["Migrate requested", `${nm} — migration started (admin).`],
        initial: { host: "cinder-rbd@ceph#fra1-b" },
        fields: [{ key: "host", label: "Destination host", type: "select", options: ["cinder-rbd@ceph#fra1-a", "cinder-rbd@ceph#fra1-b", "cinder-rbd@ceph#fra1-c"] }],
      };
    case "forcedelete":
      return {
        key, name: nm, kind: "confirm", requireType: nm,
        toast: ["Force delete requested", `${nm} — force-deleted (admin).`],
        body: "Force-deletes regardless of state, including while attached or in error. Bypasses normal safety checks. This action cannot be undone.",
      };
    default:
      return null;
  }
}

/* ----------------------------- dialog renderer ----------------------------- */

/** The config's success toast, resolved against the values actually submitted. */
export function resolveToast(
  cfg: VolumeDialogConfig,
  vals: DialogValues,
): [string, string] | undefined {
  return typeof cfg.toast === "function" ? cfg.toast(vals) : cfg.toast;
}

export function primaryDisabled(cfg: VolumeDialogConfig, vals: DialogValues): boolean {
  if (cfg.kind === "transfer") return !String(vals.name ?? "").trim();
  if (cfg.requireType && String(vals.__confirmText ?? "").trim() !== cfg.requireType) return true;
  if (cfg.valid && !cfg.valid(vals)) return true;
  if (cfg.fields) {
    for (const f of cfg.fields) {
      if (f.when && !f.when(vals)) continue;
      if (f.required && !String(vals[f.key] == null ? "" : vals[f.key]).trim()) return true;
    }
  }
  return false;
}

/** kind → the verb + resource type FormDialog/ConfirmDialog generate the title
 *  and submit/confirm label from — a screen never hand-writes either. */
const VOLUME_FORM_COPY: Record<string, { verb: Verb; resourceType: string }> = {
  edit: { verb: VERBS.edit, resourceType: "volume" },
  snapshot: { verb: VERBS.create, resourceType: "volume-snapshot" },
  backup: { verb: VERBS.create, resourceType: "volume-backup" },
  image: { verb: VERBS.create, resourceType: "images" },
  attach: { verb: VERBS.attach, resourceType: "volume" },
  extend: { verb: VERBS.extend, resourceType: "volume" },
  retype: { verb: VERBS.change, resourceType: "volume type" },
  resetstatus: { verb: VERBS.reset, resourceType: "volume-status" },
  migrate: { verb: VERBS.migrate, resourceType: "volume" },
};

const VOLUME_CONFIRM_COPY: Record<string, { verb: Verb; tone: "destructive" | "neutral" }> = {
  // revert (destroys data written since the snapshot) and the two deletes are
  // destructive; detach and bootable are neutral.
  revert: { verb: VERBS.revert, tone: "destructive" },
  detach: { verb: VERBS.detach, tone: "neutral" },
  bootable: { verb: VERBS.change, tone: "neutral" },
  delete: { verb: VERBS.delete, tone: "destructive" },
  forcedelete: { verb: VERBS.forceDelete, tone: "destructive" },
};

/** Build one field's control — everything except the label/hint/error chrome,
 *  which `FormDialog`'s own `Field` renders. */
function buildVolumeControl(
  cfg: VolumeDialogConfig,
  field: DialogField,
  vals: DialogValues,
  setVal: (k: string, v: DialogValue) => void,
): React.ReactNode {
  const id = `vdlg-${field.key}`;
  if (field.type === "segment") {
    const opts = (field.options as Array<[string, string]>) ?? [];
    return (
      <SegmentedControl
        value={String(vals[field.key] ?? opts[0]?.[0] ?? "")}
        onChange={(val) => setVal(field.key, val)}
        options={opts.map(([value, label]) => ({ value, label }))}
        aria-label={field.label}
      />
    );
  }
  if (field.type === "select") {
    const raw = (field.options ?? []) as Array<string | { value: string; label: string }>;
    const opts = raw.map((o) => (typeof o === "string" ? { value: o, label: o } : o));
    const cur = String(vals[field.key] ?? opts[0]?.value ?? "");
    // A field that starts with no selection (attach's Instance) needs a real
    // empty option to sit on. Without one the browser displays the first
    // instance while the value is still "", so the dialog would show a target
    // the operator never picked — and `required` would block a submit that
    // looks complete.
    const showPlaceholder = cur === "" && !!field.placeholder;
    return (
      <Select id={id} value={cur} onChange={(e) => setVal(field.key, e.target.value)}>
        {showPlaceholder ? (
          <option value="" disabled>{field.placeholder}</option>
        ) : null}
        {opts.map((o) => (
          <option key={o.value} value={o.value}>{o.label}</option>
        ))}
      </Select>
    );
  }
  if (field.type === "checkbox") {
    // Mirrors CreateSnapshotDialog's own in-use Force toggle: a plain Switch in
    // a conditionally-present field, its hint carrying the crash-consistency
    // warning — not a bespoke clickable "card".
    return <Switch checked={!!vals[field.key]} aria-label={field.label} onChange={(v) => setVal(field.key, v)} />;
  }
  if (field.type === "textarea") {
    return <Textarea id={id} rows={3} value={String(vals[field.key] ?? "")} onChange={(e) => setVal(field.key, e.target.value)} />;
  }
  if (field.type === "number") {
    // Extend is grow-only with no preset default, so the stepper's floor IS the
    // current size and its starting value is not itself a valid (actionable)
    // submission.
    const min = cfg.minSize ?? 0;
    return (
      <NumberStepper
        id={id}
        value={Number(vals[field.key] ?? min)}
        min={min}
        // 1 GiB, the stepper's own default. A step of 10 would grow the volume by
        // 10 GiB on a single press of Increase — irreversible, quota-consuming,
        // and never labelled. PageUp/PageDown still jumps 10x for large grows.
        step={1}
        unit="GiB"
        onChange={(n) => setVal(field.key, n)}
      />
    );
  }
  return (
    <Input
      id={id}
      value={String(vals[field.key] ?? "")}
      placeholder={field.placeholder}
      mono={field.mono}
      onChange={(e) => setVal(field.key, e.target.value)}
    />
  );
}

function buildVolumeFormField(
  cfg: VolumeDialogConfig,
  field: DialogField,
  vals: DialogValues,
  setVal: (k: string, v: DialogValue) => void,
): FormDialogField {
  return {
    id: `vdlg-${field.key}`,
    label: field.label,
    required: field.required,
    hidden: field.when ? !field.when(vals) : false,
    hint: field.hint,
    error: cfg.fieldError?.(field.key, vals) ?? undefined,
    control: buildVolumeControl(cfg, field, vals, setVal),
  };
}

function buildVolumeFormGroups(
  cfg: VolumeDialogConfig,
  vals: DialogValues,
  setVal: (k: string, v: DialogValue) => void,
): FormDialogGroup[] {
  return [
    {
      // Single column throughout — field hints vary in length per kind (none /
      // one line), so a multi-column grid would land sibling controls at
      // different heights.
      columns: 1,
      fields: (cfg.fields ?? []).map((f) => buildVolumeFormField(cfg, f, vals, setVal)),
    },
  ];
}

/** `form`-kind configs (edit/snapshot/backup/image/attach/extend/retype/
 *  resetstatus/migrate) — a `FormDialog` at `standard`/`narrow` (see `size`
 *  below). Inline `error` + `pending` carry the failure path; a tracked key's
 *  `onSubmit` resolves near-instantly (the toast owns the real async result), so
 *  this reads as an optimistic close for those and a real wait for the two
 *  untracked kinds (edit, resetstatus). */
function VolumeFormBody({
  config,
  onClose,
  onSubmit,
}: {
  config: VolumeDialogConfig;
  onClose: () => void;
  onSubmit?: VolumeActionSubmit;
}) {
  const [vals, setVals] = React.useState<DialogValues>(() => ({ ...(config.initial ?? {}) }));
  const [pending, setPending] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const setVal = (k: string, v: DialogValue) => setVals((cur) => ({ ...cur, [k]: v }));

  const copy = VOLUME_FORM_COPY[config.key];
  // extend's ONE NumberStepper field reads oddly stretched across the full
  // 660px form width. It is the tightest single-column form in the product —
  // one short control — so it takes `narrow` (480). Every other `form`-kind
  // config here (edit/snapshot/backup/image/attach/retype/resetstatus/migrate)
  // is a single short column that does not need the full 660px form default
  // either, so it takes `standard` (520).
  const size = config.key === "extend" ? "narrow" : "standard";

  return (
    <FormDialog
      open
      onOpenChange={(o) => { if (!o) onClose(); }}
      verb={copy?.verb ?? VERBS.edit}
      resourceType={copy?.resourceType ?? "volume"}
      groups={buildVolumeFormGroups(config, vals, setVal)}
      note={config.note}
      error={error}
      pending={pending}
      size={size}
      keepOpenOnSubmit
      submit={{ disabled: primaryDisabled(config, vals) }}
      onSubmit={async () => {
        if (!onSubmit) { onClose(); return; }
        setPending(true);
        setError(null);
        try {
          const res = await onSubmit(config.key, { ...vals });
          const t = resolveToast(config, vals);
          if (t && !res?.tracked) toast.success(t[0], t[1]);
          onClose();
        } catch (e) {
          setError(e instanceof Error ? e.message : "The request was rejected.");
        } finally {
          setPending(false);
        }
      }}
    />
  );
}

/** `confirm`-kind configs (revert/detach/bootable/delete/forcedelete) — the
 *  canonical `ConfirmDialog`. Closes immediately on confirm and the toast owns
 *  loading, success and failure; the tracked keys' toast owns the real result,
 *  and the one untracked key (bootable) gets a plain success/error toast on the
 *  same close-now model. */
function VolumeConfirmBody({
  config,
  onClose,
  onSubmit,
}: {
  config: VolumeDialogConfig;
  onClose: () => void;
  onSubmit?: VolumeActionSubmit;
}) {
  const [cascade, setCascade] = React.useState(false);
  const copy = VOLUME_CONFIRM_COPY[config.key];
  const targets: ConfirmTarget[] = [{ id: config.key, name: config.name }];
  const hasCascade = !!config.cascade;

  return (
    <ConfirmDialog
      open
      onOpenChange={(o) => { if (!o) onClose(); }}
      tone={copy?.tone ?? "destructive"}
      verb={copy?.verb ?? VERBS.delete}
      resourceType="volume"
      targets={targets}
      consequence={config.body}
      facts={config.facts}
      gate={!!config.requireType}
      option={
        hasCascade
          ? { label: "Also delete dependent snapshots", checked: cascade, onChange: setCascade }
          : undefined
      }
      confirmDisabled={hasCascade && !!config.cascadeRequired && !cascade}
      confirmDisabledReason={hasCascade ? config.cascadeReason : undefined}
      onConfirm={() => {
        if (!onSubmit) return;
        const vals: DialogValues = hasCascade ? { __cascade: cascade } : {};
        void onSubmit(config.key, vals)
          .then((res) => {
            const t = resolveToast(config, vals);
            if (t && !res?.tracked) toast.success(t[0], t[1]);
          })
          .catch((e) => {
            toast.error(
              config.errorTitle ?? `${copy?.verb.past ?? "Update"} failed`,
              e instanceof Error ? e.message : "The request was rejected.",
            );
          });
      }}
    />
  );
}

/** `transfer` kind — the two-phase secret reveal: a `FormDialog` with `pending`
 *  for phase one (the auth key only exists in the response), then `SecretReveal`
 *  for phase two — every close affordance stays inert until the operator
 *  acknowledges the key is saved. */
function VolumeTransferBody({
  config,
  onClose,
  onSubmit,
}: {
  config: VolumeDialogConfig;
  onClose: () => void;
  onSubmit?: VolumeActionSubmit;
}) {
  const [name, setName] = React.useState(String(config.initial?.name ?? ""));
  const [pending, setPending] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [created, setCreated] = React.useState<{ id: string; key: string } | null>(null);

  if (created) {
    return (
      <SecretReveal
        open
        onClose={onClose}
        title="Volume transfer created"
        icon={<VolumeGlyph icon="transfer" size={22} />}
        meta={[
          { label: "Volume", value: config.name },
          { label: "Transfer name", value: name.trim() || "—" },
          // "ID", not "Transfer ID" — the dialog title already says "Volume
          // transfer" (the short label DetailHeader uses). Re-fetchable via
          // GET /volume-transfers/{id}, so it's a copyable mono meta row,
          // never inside the one-time secret block with the auth key.
          { label: "ID", value: created.id, mono: true, copyable: true },
        ]}
        secret={created.key}
        secretLabel="Auth key"
        warning="This is the only time the auth key is shown. Send it and the transfer ID to the receiving project now. Without the key the transfer can’t be accepted, and the only recovery is to delete it and create a new one."
        acknowledgeLabel="I’ve sent the transfer ID and auth key to the receiving project."
        doneLabel="Done"
      />
    );
  }

  return (
    <FormDialog
      open
      onOpenChange={(o) => { if (!o) onClose(); }}
      verb={VERBS.create}
      resourceType="volume-transfers"
      size="standard"
      note="Creates a one-time transfer request. The volume must be detached; it shows as Awaiting transfer until accepted."
      groups={[
        {
          columns: 1,
          fields: [
            {
              id: "vdlg-transfer-name",
              label: "Transfer name",
              required: true,
              control: (
                <Input id="vdlg-transfer-name" value={name} onChange={(e) => setName(e.target.value)} />
              ),
            },
          ],
        },
      ]}
      error={error}
      pending={pending}
      keepOpenOnSubmit
      submit={{ disabled: !name.trim() }}
      onSubmit={async () => {
        if (!onSubmit) { onClose(); return; }
        setPending(true);
        setError(null);
        try {
          const res = await onSubmit(config.key, { name });
          setCreated({ id: res?.transferId ?? "", key: res?.authKey ?? "" });
        } catch (e) {
          setError(e instanceof Error ? e.message : "The request was rejected.");
        } finally {
          setPending(false);
        }
      }}
    />
  );
}

/**
 * Submit callback. Returns the real one-time id + auth key for a transfer.
 * `tracked: true` means the global operation toast owns the result — the
 * dialog skips its own one-shot success toast.
 */
type VolumeActionSubmit = (
  key: VolumeActionKey,
  vals: DialogValues,
) => Promise<{ transferId?: string; authKey?: string; tracked?: boolean } | void>;

/**
 * Shared action-dialog entry point. `config` null = closed. Dispatches to the
 * canonical role for the config's kind — `ConfirmDialog` / `FormDialog` /
 * `FormDialog` → `SecretReveal` — never its own chrome. Keyed on the
 * config's identity so a NEW open (even of the same kind) always starts from
 * fresh local state — this component instance otherwise persists across
 * close/reopen (returning `null` does not unmount it).
 */
export function VolumeActionDialog({
  config,
  onClose,
  onSubmit,
}: {
  config: VolumeDialogConfig | null;
  onClose: () => void;
  onSubmit?: VolumeActionSubmit;
}) {
  if (!config) return null;
  const dialogKey = `${config.key}:${JSON.stringify(config.initial ?? {})}`;
  if (config.kind === "confirm") {
    return <VolumeConfirmBody key={dialogKey} config={config} onClose={onClose} onSubmit={onSubmit} />;
  }
  if (config.kind === "transfer") {
    return <VolumeTransferBody key={dialogKey} config={config} onClose={onClose} onSubmit={onSubmit} />;
  }
  return <VolumeFormBody key={dialogKey} config={config} onClose={onClose} onSubmit={onSubmit} />;
}
