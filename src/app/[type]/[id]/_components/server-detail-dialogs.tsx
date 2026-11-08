"use client";

/**
 * server-detail-dialogs.tsx — dialog engine for the Server detail screen.
 *
 * Two roots live here. `ServerConfirm` is the screen's confirm surface (Rebuild
 * is a destructive `FormDialog` with a `ChoiceList` image field + `gateTarget`;
 * every other kind is the canonical `ConfirmDialog`). `ParamDialog` — the
 * advanced-action parameter engine (dialogFor → ParamDialog → buildControl) —
 * composes `FormDialog` at `wide`: the config-driven shape (a screen supplies a
 * field list, not 10 bespoke components), while the chrome, title, submit label
 * and per-field gating come from the canonical pattern.
 */

import * as React from "react";

import { type PickerResult } from "@/hooks/use-server-pickers";
import type {
  ConfirmConfig,
  ConfirmKind,
  DialogValues,
  DlgOption,
  SelectOptions,
  DialogField,
  DialogConfig,
} from "./server-detail-dialog-types";
import type { FieldError } from "../_lib/dialog-logic";
import { ConfirmDialog, type ConfirmDialogProps } from "@/components/patterns/ConfirmDialog";
import {
  ChoiceList,
  FormDialog,
  PickerState,
  type FormDialogField,
  type FormDialogGroup,
} from "@/components/patterns/FormDialog";
import type { DialogRoleSize } from "@/components/patterns/DialogShell";
import { focusAsDialog } from "@/components/patterns/dialog-focus";
import { VERBS, type Verb } from "@/lib/notifications";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Select } from "@/components/ui/select";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { TransferList } from "@/components/ui/transfer-list";
import { cn } from "@/lib/utils";
import { Glyph, type GlyphName } from "@/components/icons";
import styles from "../resource-detail.module.css";

/* ----------------------------- parameter dialogs -------------------------- */

/**
 * Build the parameter-dialog config for an advanced action: field labels,
 * hints, options and segment toggles. Title / submit label are NOT part of this
 * config — `ParamDialog` generates both from `kind` via `PARAM_DIALOG_COPY`
 * (a screen never hand-writes a dialog's title).
 */
export function dialogFor(kind: string, instanceName: string): DialogConfig | null {
  const today = new Date().toISOString().slice(0, 10);
  switch (kind) {
    case "snapshot":
      return {
        kind,
        initial: { name: `${instanceName}-${today}` },
        fields: [
          {
            key: "name",
            label: "Image name",
            type: "text",
            required: true,
          },
        ],
      };
    case "resize":
      return {
        kind,
        note: "Resize reboots the instance into the new flavor, then waits for your decision. Confirm the resize to keep it, or revert to the previous flavor.",
        // No preselect — render with nothing chosen and keep Resize disabled
        // until the operator picks a target (noDefault + placeholder,
        // gated by ParamDialog.needsExplicitChoice). The current flavor is
        // excluded and undersized-disk flavors disabled by toResizeFlavorOptions.
        initial: {},
        fields: [
          {
            key: "flavor",
            label: "Target flavor",
            type: "flavor",
            required: true,
            noDefault: true,
            placeholder: "Select a flavor…",
          },
        ],
      };
    case "rescue":
      return {
        kind,
        note: "Boots into a rescue image so you can repair the root disk. Use Unrescue to exit.",
        initial: {},
        fields: [
          {
            key: "image",
            label: "Rescue image",
            type: "select",
            required: true,
            // Rescue is never defaulted: sending no image makes Nova fall back
            // to the cloud default, which it refuses on a boot-from-volume
            // server — and every instance this product creates is one. Choosing
            // the rescue image is the operator's job. No static options: the
            // live Glance list is the only truthful source.
            noDefault: true,
            placeholder: "Select a rescue image…",
            options: [],
          },
        ],
      };
    case "attach-interface":
      return {
        kind,
        // The port attaches to Neutron immediately, but cloud-init/netplan only
        // describe the boot-time interface — a hot-plugged NIC stays DOWN with
        // no address inside the guest until it is told about it. This is
        // standard guest-OS behaviour, not something this attach call can fix.
        note: "The interface attaches immediately; the guest configures it on its next boot or when told to.",
        // Subnet defaults to the "Any subnet" sentinel (plain one-call attach);
        // `net` / `port` are filled from live pickers (hydratedDialog).
        initial: { mode: "network", subnet: "Any subnet" },
        fields: [
          {
            key: "mode",
            label: "Attach by",
            type: "segment",
            options: [
              ["network", "Network"],
              ["port", "Existing port"],
            ],
          },
          {
            key: "net",
            label: "Network",
            type: "select",
            options: [],
            required: true,
            // Never silently attach to whatever network happens to load
            // first — the operator must choose one explicitly.
            noDefault: true,
            placeholder: "Select a network…",
            when: (v) => v.mode === "network",
          },
          {
            // Subnet options + the >1-subnet `when` are injected live in
            // hydratedDialog (GET /subnets?network_id). A specific subnet
            // (≠ "Any subnet") routes the attach through a create-port-then-
            // attach flow — ParamDialog surfaces the leak warning as the
            // dialog's own conditional `note` when it does.
            key: "subnet",
            label: "Subnet",
            type: "select",
            when: (v) => v.mode === "network",
            leakHint: true,
          },
          {
            key: "fixedIp",
            label: "Fixed IP (optional)",
            type: "text",
            when: (v) => v.mode === "network",
          },
          {
            key: "port",
            label: "Port",
            type: "select",
            options: [],
            when: (v) => v.mode === "port",
          },
        ],
      };
    case "attach-detach-volume":
      return {
        kind,
        initial: { vol: "data-02 (100 GB)" },
        fields: [
          {
            key: "vol",
            label: "Volume",
            type: "select",
            options: ["data-02 (100 GB)", "backup-scratch (250 GB)"],
            required: true,
          },
        ],
      };
    case "attach-detach-floating-ip":
      return {
        kind,
        // A "Source" segment switches between associating an already-free FIP
        // and allocating a fresh one from an external network. The target port
        // is shown in both modes and defaults to the primary fixed-IP port.
        note: "Allocates or associates a floating IP and binds it to the selected port. The target defaults to this instance’s primary fixed-IP port.",
        // `fip` / `extNet` / `extSubnet` / `port` are all filled from live
        // pickers (hydratedDialog); extSubnet defaults to the "Any subnet"
        // sentinel (Neutron picks a free address).
        initial: { fipMode: "existing", extSubnet: "Any subnet" },
        fields: [
          {
            key: "fipMode",
            label: "Source",
            type: "segment",
            options: [
              ["existing", "Use a free floating IP"],
              ["allocate", "Allocate from external network"],
            ],
          },
          {
            key: "fip",
            label: "Floating IP",
            type: "select",
            options: [],
            required: true,
            when: (v) => v.fipMode === "existing",
          },
          {
            key: "extNet",
            label: "External network",
            type: "select",
            options: [],
            required: true,
            // Never silently allocate from whatever external network happens
            // to load first — the operator must choose one explicitly.
            noDefault: true,
            placeholder: "Select an external network…",
            when: (v) => v.fipMode === "allocate",
          },
          {
            key: "extSubnet",
            label: "External subnet (optional)",
            type: "select",
            options: [],
            when: (v) => v.fipMode === "allocate",
          },
          {
            key: "port",
            label: "Target port",
            type: "select",
            options: [],
            required: true,
            // This field's live state folds in the NETWORKS section's read as
            // well as the port list's own (`serverPortsPForDialog`,
            // ServerDetailClient): without the Networks answer, the "already
            // carries a floating IP" filter cannot tell a free fixed IP from a
            // taken one, so an unfiltered port list would offer a target
            // Neutron 409s on. Either read failing blocks the same way, so the
            // reason names the fact neither can be established rather than
            // blaming the port list for the other one's failure.
            errorReason: "Couldn’t check which addresses are free, close and retry",
          },
        ],
      };
    case "manage-security-groups":
      return {
        kind,
        initial: {
          groups: {
            "web-tier": true,
            "ssh-restricted": true,
            default: true,
            "db-access": false,
            monitoring: false,
          },
        },
        fields: [
          {
            key: "groups",
            label: "Security groups",
            type: "sgtransfer",
            groups: [
              ["web-tier", "80, 443 ingress"],
              ["ssh-restricted", "22 from bastion"],
              ["default", "intra-VPC"],
              ["db-access", "5432 from app tier"],
              ["monitoring", "9100 from metrics"],
            ],
          },
        ],
      };
    default:
      return null;
  }
}

/* ------------------------------ confirm dialog ---------------------------- */

/**
 * Rebuild image compatibility (pure). An image is compatible when its Glance `min_disk` fits on the
 * instance's boot volume; the trailing data hint states the minimum ("min disk N GB") or, when it
 * doesn't fit, the shortfall ("needs N GB"). `bootVolGb <= 0` means the boot volume size is unknown
 * (e.g. a boot-from-image instance with no Cinder boot volume) — the check can't be performed, so
 * nothing is gated and every image stays selectable.
 */
export function imageRebuildCompat(
  minDisk: number,
  bootVolGb: number,
): { compatible: boolean; hint: string } {
  const compatible = bootVolGb <= 0 || minDisk <= bootVolGb;
  const hint = compatible ? `min disk ${minDisk} GB` : `needs ${minDisk} GB`;
  return { compatible, hint };
}

/**
 * The instance's ROOT boot volume (boot index 0 / the `role: "boot"` row), for the Rebuild
 * compatibility check. Attached DATA volumes never satisfy an image's `min_disk`, so only the boot
 * device is considered. The row's `size` is a display string ("80 GB"); its leading integer is the
 * GiB. Returns null when there is no boot volume or the size can't be parsed — the caller then
 * treats compatibility as unknown (nothing gated).
 */
export function bootVolumeInfo(
  volumes: ReadonlyArray<{ size: string; device: string; role: string }>,
): { gb: number; device: string } | null {
  const boot = volumes.find((v) => v.role === "boot");
  if (!boot) return null;
  const gb = parseInt(boot.size, 10);
  if (!Number.isFinite(gb) || gb <= 0) return null;
  return { gb, device: boot.device };
}

/**
 * The lexicon for the screen's confirm flows: kind → the verb + resource type
 * every generated string is derived from. A call site passes `kind` + `targets`
 * and never a title, a commit label or a gate string.
 *
 * `gate` marks the flows that ask the operator to type the instance's own name
 * before the commit enables — the two that destroy the instance's root disk.
 */
const CONFIRM_KINDS = {
  // Rebuild is gated too, but NOT through this row: a request carrying a value
  // the operator chose (the image) is a FORM, whatever else it is doing — so it
  // renders as a destructive FormDialog whose `gateTarget` carries the gate, and
  // the branch below returns before `gate` is read.
  rebuild: { verb: VERBS.rebuild, resourceType: "servers", gate: true, tone: "destructive" },
  // The six interrupting lifecycle actions take the ACTION tone: the alert
  // glyph in the warning colour, a primary (not danger) commit, and no trash
  // glyph — a trash can has no business on "Stop". Not `destructive`, because
  // none of them destroys anything; not `neutral` either, because that draws
  // the INFO circle and these are cautions, not notices. None is gated: all
  // six are reversible.
  stop: { verb: VERBS.stop, resourceType: "servers", gate: false, tone: "action", icon: "stop" },
  reboot: { verb: VERBS.reboot, resourceType: "servers", gate: false, tone: "action", icon: "reboot" },
  hardReboot: { verb: VERBS.hardReboot, resourceType: "servers", gate: false, tone: "action", icon: "reboot" },
  pause: { verb: VERBS.pause, resourceType: "servers", gate: false, tone: "action", icon: "pause" },
  suspend: { verb: VERBS.suspend, resourceType: "servers", gate: false, tone: "action", icon: "moon" },
  shelve: { verb: VERBS.shelve, resourceType: "servers", gate: false, tone: "action", icon: "shelve" },
  delete: { verb: VERBS.delete, resourceType: "servers", gate: true, tone: "destructive" },
  // Nested on the instance's own detail page, so this is a sub-resource slot (sentence case
  // "Disassociate floating IP"), same treatment as `detachvol` below; the top-level /floating-ips
  // list reads Title Case from its own screen.
  detachfip: { verb: VERBS.disassociate, resourceType: "attached-floating-ip", gate: false, tone: "destructive" },
  detachiface: { verb: VERBS.detach, resourceType: "interface", gate: false, tone: "destructive" },
  // A volume/instance-snapshot shown NESTED on the instance's own detail page
  // is a sub-resource slot: the confirm reads sentence case here
  // ("Detach volume" / "Delete instance snapshot"), even though the SAME
  // resource is Title Case from its own top-level list ("Delete Volume" from
  // /volumes). See the SUB_TYPE_LABELS comment in copy.ts.
  detachvol: { verb: VERBS.detach, resourceType: "attached-volume", gate: false, tone: "destructive" },
  delsnap: { verb: VERBS.delete, resourceType: "instance-snapshot", gate: false, tone: "destructive" },
} as const satisfies Record<
  ConfirmKind,
  {
    verb: Verb;
    resourceType: string;
    gate: boolean;
    tone: ConfirmDialogProps["tone"];
    /** The `action` tone's leading commit glyph — the SAME mark the trigger
     *  draws, so the menu row and the button it opens read as one control. */
    icon?: GlyphName;
  }
>;

/**
 * ServerConfirm — the Instance detail screen's confirm surface. One config-driven
 * entry point over TWO canonical roles:
 *
 *   Rebuild            → `FormDialog` (a `ChoiceList` image field + `gateTarget`)
 *   every other kind   → `ConfirmDialog` (`gate` where the kind demands it)
 */
export function ServerConfirm({
  config,
  rebuildImages,
  bootVolGb = 0,
  rootDevice = "/dev/vda",
  onClose,
  onConfirm,
  onCloseAutoFocus,
}: {
  config: ConfirmConfig | null;
  /** Live image picker for the Rebuild form (ChoiceList options + states). */
  rebuildImages: PickerResult;
  /**
   * The instance's ROOT boot-volume size (GiB) — the basis for the Rebuild
   * image-compatibility check. 0 = unknown (check disabled).
   */
  bootVolGb?: number;
  /** The root device name (e.g. "/dev/vda"), named in an image's closed reason. */
  rootDevice?: string;
  onClose: () => void;
  onConfirm: (config: ConfirmConfig, extra?: { rebuildImageRef?: string }) => void;
  /** Restores focus to the invoking trigger when the dialog closes (a11y). */
  onCloseAutoFocus?: (event: Event) => void;
}) {
  // Reset per-target via a `key` on this component in the parent (no reset
  // effect) so opening a different confirm starts clean.
  const [rebuildImage, setRebuildImage] = React.useState("");

  // Rebuild replaces the whole root disk, so the image is never defaulted: the
  // effective value is the operator's own COMPATIBLE choice, or nothing, and
  // the submit gate below refuses an empty one. Auto-selecting the first
  // compatible image would be dimensionally valid but semantically wrong: the
  // catalogue's first compatible image can be a rescue ISO (`min_disk 0`).
  const imgOpts = rebuildImages.options;
  const chosen = imgOpts.find((o) => o.value === rebuildImage);
  const chosenCompatible =
    chosen != null && imageRebuildCompat(chosen.minDisk ?? 0, bootVolGb).compatible;
  const effectiveImage = chosen && chosenCompatible ? rebuildImage : "";

  if (config?.kind === "rebuild") {
    const pickerState = rebuildImages.isLoading
      ? "loading"
      : rebuildImages.isError
        ? "error"
        : imgOpts.length === 0
          ? "empty"
          : "ready";
    return (
      <FormDialog
        open
        onOpenChange={(open) => {
          if (!open) onClose();
        }}
        onSubmit={() => onConfirm(config, { rebuildImageRef: effectiveImage })}
        verb={VERBS.rebuild}
        resourceType="servers"
        size="standard"
        groups={[
          {
            columns: 1,
            fields: [
              {
                id: "rebuild-image",
                // No `hint`: the dialog note below states the effect.
                label: "Rebuild from image",
                required: true,
                control: (
                  <ChoiceList
                    id="rebuild-image"
                    state={pickerState}
                    value={effectiveImage}
                    onChange={setRebuildImage}
                    options={imgOpts.map((img) => {
                      // An image whose Glance `min_disk` exceeds the boot volume
                      // stays LISTED and unselectable with its reason shown; it is
                      // never filtered out of the set.
                      const { compatible, hint } = imageRebuildCompat(
                        img.minDisk ?? 0,
                        bootVolGb,
                      );
                      return {
                        value: img.value,
                        title: img.label,
                        description: hint,
                        disabled: !compatible,
                        disabledReason: `Needs a boot volume of at least ${img.minDisk ?? 0} GB, but ${rootDevice} is ${bootVolGb} GB`,
                      };
                    })}
                  />
                ),
              },
            ],
          },
        ]}
        note="Everything on the root disk is replaced. Attached volumes are untouched."
        noteTone="warning"
        submit={{
          tone: "destructive",
          disabled: pickerState !== "ready" || effectiveImage === "",
        }}
        gateTarget={config.targets[0]}
        onCloseAutoFocus={onCloseAutoFocus}
      />
    );
  }

  const spec = config ? CONFIRM_KINDS[config.kind] : null;
  return (
    <ConfirmDialog
      open={config !== null}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      tone={spec?.tone ?? "destructive"}
      confirmIcon={
        spec && "icon" in spec && spec.icon ? (
          <Glyph name={spec.icon} size={14} strokeWidth={1.8} />
        ) : undefined
      }
      verb={spec?.verb ?? VERBS.delete}
      resourceType={spec?.resourceType ?? "servers"}
      targets={config?.targets ?? []}
      gate={spec?.gate}
      consequence={config?.consequence}
      consequenceTone={config?.consequenceTone}
      onConfirm={() => {
        if (config) onConfirm(config);
      }}
      onCloseAutoFocus={onCloseAutoFocus}
    />
  );
}

/* ----------------------------- parameter dialog --------------------------- */

/**
 * kind → the verb + resource type ParamDialog's title and submit label are
 * generated from; a screen never hand-writes either. `desc`/`meta`
 * (the Overview inline-edit dialogs, built directly in ServerDetailClient
 * rather than `dialogFor`) share this lexicon too, since they render through
 * the same `ParamDialog` root.
 */
const PARAM_DIALOG_COPY: Record<string, { verb: Verb; resourceType: string }> = {
  // The toast for this action already reads "Snapshot is being created of …"
  // (VERBS.create + resourceType "instance-snapshots", PARAM_TRACK.snapshot) —
  // the dialog shares that exact noun, so title and toast read as one thread.
  // This is a Nova createImage → a Glance image, never a volume snapshot.
  snapshot: { verb: VERBS.create, resourceType: "instance-snapshots" },
  resize: { verb: VERBS.resize, resourceType: "servers" },
  rescue: { verb: VERBS.rescue, resourceType: "servers" },
  "attach-interface": { verb: VERBS.attach, resourceType: "interface" },
  "attach-detach-volume": { verb: VERBS.attach, resourceType: "volume" },
  "attach-detach-floating-ip": { verb: VERBS.assign, resourceType: "floating-ips" },
  // The toast for this action already reads "Updated Security Groups on
  // Instance …" (VERBS.update, use-server-param-actions.ts PARAM_TRACK) — the
  // dialog shares that verb rather than coining a "manage" one.
  "manage-security-groups": { verb: VERBS.update, resourceType: "security groups" },
  desc: { verb: VERBS.edit, resourceType: "description" },
};

/**
 * Per-kind panel width. `wide` (660) is the form default. Assign floating IP (a segment plus
 * dependent network / subnet / port pickers) and Manage security groups (a transfer list) still
 * need more than a single narrow column, so they take `standard` (520) rather than `narrow`. Edit
 * description (a textarea) is `standard` for the same reason. Rebuild (a live image picker plus the
 * gate) is set directly on its own `FormDialog` above, not through this map. Everything else here
 * is a single short column — one or two text, password or select fields — and takes `narrow` (480),
 * where the width does not out-measure the fields inside it.
 *
 * Absent = the form default. A kind is listed only to make it narrower.
 */
export const PARAM_DIALOG_SIZE: Record<string, DialogRoleSize | undefined> = {
  snapshot: "narrow",
  resize: "narrow",
  rescue: "narrow",
  "attach-interface": "narrow",
  "attach-detach-volume": "narrow",
  "attach-detach-floating-ip": "standard",
  "manage-security-groups": "wide",
  desc: "standard",
};

/** Build the control for one field — everything except the label/hint/error
 *  chrome, which `FormDialog`'s own `Field` renders. `resize` (ChoiceList) and
 *  `manage-security-groups` (SgTransfer) are whole-dialog special cases handled
 *  directly in `ParamDialog`, so neither reaches this generic mapping. */
function buildControl(
  field: DialogField,
  values: DialogValues,
  setValue: (key: string, value: DialogValues[string]) => void,
  error?: string,
): React.ReactNode {
  const id = `dlg-${field.key}`;
  const strVal = (values[field.key] as string) ?? "";
  // The field's own `error` renders with `role="alert"` and, when set, an id
  // of `${id}-error` (FormDialog's `Field`) — FormDialog cannot clone that
  // link onto a call-site-supplied control, so it is wired here, the same way
  // every other `keepOpenOnSubmit` consumer wires it onto its own <Input>/
  // <Select>/<Textarea>.
  const errorId = error ? `${id}-error` : undefined;

  if (field.liveOptions) {
    // Live picker field (select / floating-IP / network / port). A picker
    // that isn't ready swaps the control for `PickerState` instead of
    // rendering a disabled placeholder option.
    const opts = field.liveOptions;
    const st = field.liveState;
    if (st?.isLoading) return <PickerState state="loading" />;
    if (st?.isError) return <PickerState state="error" />;
    if (opts.length === 0) return <PickerState state="empty" />;
    const inList = opts.some((o) => o.value === strVal);
    // noDefault fields (Attach-interface → network, Assign/Allocate
    // floating-IP → external network): never fall back to the first
    // option — render with nothing chosen until the operator picks one.
    const effective = inList ? strVal : field.noDefault ? "" : opts[0].value;
    return (
      <Select
        id={id}
        value={effective}
        aria-invalid={!!error}
        aria-describedby={errorId}
        onChange={(e) => setValue(field.key, e.target.value)}
      >
        {field.noDefault && (
          <option value="">{field.placeholder}</option>
        )}
        {opts.map((o) => (
          <option key={o.value} value={o.value} disabled={o.disabled}>
            {o.label}
          </option>
        ))}
      </Select>
    );
  }
  if (field.type === "segment") {
    const opts = (field.options as Array<[string, string]>) ?? [];
    return (
      <SegmentedControl
        value={strVal}
        onChange={(v) => setValue(field.key, v)}
        options={opts.map(([value, label]) => ({ value, label }))}
        aria-label={field.label}
      />
    );
  }
  if (field.type === "select") {
    // Options may be a static list, {value,label} objects, or a function of the
    // current values (e.g. subnet ← chosen network). Normalize to value/label.
    const raw =
      typeof field.options === "function"
        ? field.options(values)
        : ((field.options as SelectOptions) ?? []);
    const opts = (raw as Array<string | DlgOption>).map((o) =>
      typeof o === "string" ? { value: o, label: o } : o,
    );
    const effective = strVal || opts[0]?.value || "";
    return (
      <Select
        id={id}
        value={effective}
        aria-invalid={!!error}
        aria-describedby={errorId}
        onChange={(e) => setValue(field.key, e.target.value)}
      >
        {opts.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </Select>
    );
  }
  if (field.type === "textarea") {
    return (
      <Textarea
        id={id}
        rows={4}
        value={strVal}
        aria-invalid={!!error}
        aria-describedby={errorId}
        onChange={(e) => setValue(field.key, e.target.value)}
      />
    );
  }
  return (
    <Input
      id={id}
      type={field.type === "password" ? "password" : "text"}
      value={strVal}
      aria-invalid={!!error}
      aria-describedby={errorId}
      onChange={(e) => setValue(field.key, e.target.value)}
    />
  );
}

/** Map one `DialogField` to a `FormDialogField` — `hidden` carries the `when`
 *  predicate (a field the current choice doesn't apply to is not rendered).
 *  `errors` is `ParamDialog`'s field-error map, keyed by `DialogField.key` — a client
 *  rule break `handleDialogSubmit` addressed to this field lands on it here. */
function toFormField(
  field: DialogField,
  values: DialogValues,
  setValue: (key: string, value: DialogValues[string]) => void,
  errors: Record<string, string>,
): FormDialogField {
  const error = errors[field.key];
  return {
    id: `dlg-${field.key}`,
    label: field.label,
    required: field.required,
    hidden: field.when ? !field.when(values) : false,
    hint: field.hint,
    error,
    control: buildControl(field, values, setValue, error),
  };
}

function SgTransfer({
  groups,
  value,
  onChange,
  state,
}: {
  groups: Array<[string, string]>;
  value: Record<string, boolean>;
  onChange: (next: Record<string, boolean>) => void;
  state?: { isLoading: boolean; isError: boolean; isEmpty: boolean };
}) {
  // Loading / error states for the live security-group list, shown in the
  // dialog body's info-note slot rather than the transfer columns.
  if (state?.isLoading) {
    return (
      <div className={cn(styles.dlgNote, styles.sgtInfo)}>
        <span className={styles.dlgNoteIcon}>
          <Glyph name="info" size={15} strokeWidth={1.7} />
        </span>
        <span>Loading security groups…</span>
      </div>
    );
  }
  if (state?.isError) {
    return (
      <div className={cn(styles.dlgNote, styles.sgtInfo)}>
        <span className={styles.dlgNoteIcon}>
          <Glyph name="alertState" size={15} strokeWidth={1.8} />
        </span>
        <span>Could not load security groups. Close and retry.</span>
      </div>
    );
  }

  // TransferList: a [name, summary] tuple per group maps to value/description.
  // No `helper` prop is passed — the transfer renders without any helper line.
  return (
    <TransferList
      options={groups}
      value={value}
      onChange={onChange}
      icon={<Glyph name="shield" size={16} strokeWidth={1.7} />}
      attachedLabel="Attached to this instance"
      availableEmpty="All groups attached"
      attachedEmpty="No groups — add at least one"
      minHeight={220}
    />
  );
}

export function ParamDialog({
  config,
  onClose,
  onSubmit,
  onValuesChange,
  onCloseAutoFocus,
}: {
  config: DialogConfig | null;
  instanceName: string;
  onClose: () => void;
  /**
   * Dispatches the live mutation for a valid submit. A client-side rule break
   * (a required field left empty, a description over the length cap) is not
   * dispatched: it comes back as a `FieldError` instead, and this dialog
   * stays open with it addressed to the owning field (never a toast, never a
   * discarded input) rather than closing optimistically.
   */
  onSubmit: (config: DialogConfig, values: DialogValues) => FieldError | void;
  /**
   * Read-only echo of the current field values to the parent, so dependent
   * pickers (subnet ← network) can key on the live selection. Fired on mount and
   * on every change; ParamDialog remains the canonical owner of the state.
   */
  onValuesChange?: (values: DialogValues) => void;
  /** Restores focus to the invoking trigger when the dialog closes (a11y). */
  onCloseAutoFocus?: (event: Event) => void;
}) {
  // Initial values seeded once per-target; the parent passes a `key` so opening
  // a different action remounts this with fresh state (no reset effect).
  const [values, setValues] = React.useState<DialogValues>(() =>
    config ? { ...config.initial } : {},
  );
  // At most one client-side rule fails per submit, so this ever holds one
  // entry, keyed by the `DialogField.key` it is addressed to. A fresh mount
  // (the parent's `key={dialogKey}` on opening a different action) starts it
  // empty; editing the owning field clears its own entry (below), same as
  // ImportKeyPairDialog's `clearField`.
  const [fieldErrors, setFieldErrors] = React.useState<Record<string, string>>({});

  React.useEffect(() => {
    onValuesChange?.(values);
  }, [values, onValuesChange]);

  const setValue = (key: string, value: DialogValues[string]) => {
    setValues((cur) => ({ ...cur, [key]: value }));
    setFieldErrors((cur) => {
      if (!(key in cur)) return cur;
      const { [key]: _cleared, ...rest } = cur;
      return rest;
    });
  };

  // Accessibility — a rejected submit leaves focus on the Save button (native
  // click, never blurred: unlike CreateShell's CTA this one is not disabled up
  // front). Send it to the field that owns the new error, the same
  // error-summary treatment CreateShell gives its own blocked-submit reason,
  // so a sighted keyboard user lands where the message is instead of having to
  // go find it. `role="alert"` on the message itself (FormDialog's `Field`)
  // covers the screen-reader announcement independently of where focus goes.
  //
  // Sent as the DIALOG (`focusAsDialog`), not as the operator: for a `flavor`
  // field that id belongs to a `ChoiceList`'s `Combobox` input, whose plain
  // `.focus()` opens the option panel straight over the error message that
  // moving focus here is meant to reveal.
  React.useEffect(() => {
    const key = Object.keys(fieldErrors)[0];
    if (!key) return;
    focusAsDialog(document.getElementById(`dlg-${key}`));
  }, [fieldErrors]);

  // Block submit while a VISIBLE live picker is loading / errored / (required &)
  // empty — so the operator can't fire a parameterized action with no valid
  // selection. Only fields actually shown (passing their `when`) are considered.
  const blockReason = React.useMemo<string | null>(() => {
    if (!config) return null;
    for (const field of config.fields) {
      if (field.when && !field.when(values)) continue;
      const st = field.liveState;
      if (!st) continue;
      if (st.isLoading) return "Loading options…";
      if (st.isError) return field.errorReason ?? "Options failed to load, close and retry";
      if (st.isEmpty && field.required) return "Nothing available to select";
    }
    return null;
  }, [config, values]);

  // Separate gate for noDefault fields: no options-availability message to
  // show (options ARE available — the operator just hasn't chosen one yet),
  // so this stays a silent disable rather than inventing new tooltip copy.
  const needsExplicitChoice = React.useMemo(() => {
    if (!config) return false;
    for (const field of config.fields) {
      if (!field.noDefault) continue;
      if (field.when && !field.when(values)) continue;
      const opts = field.liveOptions ?? [];
      const strVal = (values[field.key] as string) ?? "";
      if (!opts.some((o) => o.value === strVal)) return true;
    }
    return false;
  }, [config, values]);

  // A blank required text field blocks submit: an empty or whitespace-only
  // image name would otherwise reach `fail("Enter an image name.")`, which closes
  // the dialog and toasts a client-side rule as a mutation failure. Unlike
  // `noDefault` above, an empty `<Input>` has no in-control placeholder copy to
  // explain itself, so this surfaces a reason (FormDialog's
  // `submit.disabledReason`, revealed once the operator has touched the form).
  // Any required text/password/textarea field inherits the same block and the
  // same "<label> is required" message (docs/UI-CONVENTIONS.md, "Field
  // validation": one clause, no trailing full stop).
  const requiredTextReason = React.useMemo<string | null>(() => {
    if (!config) return null;
    for (const field of config.fields) {
      if (field.when && !field.when(values)) continue;
      if (field.noDefault || field.liveOptions) continue;
      if (
        field.required &&
        (field.type === "text" || field.type === "password" || field.type === "textarea") &&
        ((values[field.key] as string) ?? "").trim() === ""
      ) {
        return `${field.label ?? "This field"} is required`;
      }
    }
    return null;
  }, [config, values]);

  // The attach-interface subnet field's leak warning is the dialog's own
  // conditional `note`, keyed off whichever field carries `leakHint` (today,
  // only "subnet") rather than a per-field box under one specific control.
  const leakField = config?.fields.find((f) => f.leakHint);
  const leakVal = leakField ? ((values[leakField.key] as string) ?? "") : "";
  const showLeakWarning = !!leakField && leakVal !== "" && leakVal !== "Any subnet";
  const note = showLeakWarning
    ? "A port is created on this subnet first, then attached. If the attach fails after the port is created, the port is left unattached. Remove it from Ports to avoid a leak."
    : config?.note;

  const copy = config ? PARAM_DIALOG_COPY[config.kind] : undefined;

  let groups: FormDialogGroup[] = [];
  if (config?.kind === "resize") {
    // The resize target is a LIVE set with per-option
    // compatibility reasons (toResizeFlavorOptions), so it is a `ChoiceList`
    // rather than a plain `<select>`, mirroring Rebuild's image picker.
    const field = config.fields[0];
    const opts = field.liveOptions ?? [];
    const st = field.liveState;
    const pickerState: "loading" | "error" | "empty" | "ready" = st?.isLoading
      ? "loading"
      : st?.isError
        ? "error"
        : opts.length === 0
          ? "empty"
          : "ready";
    const flavorError = fieldErrors.flavor;
    groups = [
      {
        columns: 1,
        fields: [
          {
            id: "dlg-flavor",
            label: field.label,
            required: field.required,
            error: flavorError,
            control: (
              <ChoiceList
                id="dlg-flavor"
                state={pickerState}
                value={(values.flavor as string) ?? ""}
                onChange={(v) => setValue("flavor", v)}
                placeholder={field.placeholder}
                aria-invalid={!!flavorError}
                aria-describedby={flavorError ? "dlg-flavor-error" : undefined}
                options={opts.map((o) => ({
                  value: o.value,
                  title: o.label,
                  disabled: o.disabled,
                  disabledReason: o.disabledReason,
                }))}
              />
            ),
          },
        ],
      },
    ];
  } else if (config?.kind === "manage-security-groups") {
    const field = config.fields[0];
    groups = [
      {
        columns: 1,
        fields: [
          {
            id: "dlg-groups",
            label: field.label,
            control: (
              <SgTransfer
                groups={field.groups ?? []}
                value={(values.groups as Record<string, boolean>) ?? {}}
                onChange={(next) => setValue("groups", next)}
                state={field.liveState}
              />
            ),
          },
        ],
      },
    ];
  } else if (config) {
    groups = [
      {
        // Single column: a field's hint length varies a lot by kind (none /
        // one line / two lines, e.g. the rescue image vs. the leak-warned
        // subnet), so a multi-column grid would land sibling controls at
        // different heights.
        columns: 1,
        fields: config.fields.map((f) => toFormField(f, values, setValue, fieldErrors)),
      },
    ];
  }

  return (
    <FormDialog
      open={config !== null}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      onSubmit={() => {
        if (!config) return;
        const err = onSubmit(config, values);
        if (err) {
          setFieldErrors({ [err.field]: err.message });
          return;
        }
        // Dispatched (or a legitimate no-op, e.g. Manage security groups with
        // nothing changed) — the parent closes the dialog, same as every
        // other `keepOpenOnSubmit` consumer.
        setFieldErrors({});
        onClose();
      }}
      // A client-side rule break must stay in the dialog with the
      // user's input intact, never close-then-toast. The parent (above)
      // closes explicitly on a valid submit.
      keepOpenOnSubmit
      verb={copy?.verb ?? VERBS.edit}
      resourceType={copy?.resourceType ?? ""}
      groups={groups}
      note={note}
      noteTone={showLeakWarning ? "warning" : "info"}
      size={config ? PARAM_DIALOG_SIZE[config.kind] : undefined}
      submit={{
        disabled: blockReason !== null || needsExplicitChoice || requiredTextReason !== null,
        disabledReason: blockReason ?? requiredTextReason ?? undefined,
      }}
      onCloseAutoFocus={onCloseAutoFocus}
    />
  );
}
