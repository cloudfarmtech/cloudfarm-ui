"use client";

import * as React from "react";

import { ViewDialog, type ViewDialogRow } from "@/components/patterns/ViewDialog";

import { ramGiB, fmtInt, CAT, type FlavorCategory } from "./flavor-cells";
import { specSort, specKeyLabels, canLaunchFlavor } from "./_lib/flavor-format";
import { FlavorIcon, FlGlyph, FL_PATH, Glyph } from "@/components/icons";
import { ZERO_DISK, type FlavorRow } from "./flavor-config";
import styles from "./flavor.module.css";

interface ViewFlavorDialogProps {
  open: boolean;
  onClose: () => void;
  flavor: FlavorRow | null;
  /** When true the family taxonomy is absent — the Category row is omitted. */
  taxonomyAbsent?: boolean;
  /** Navigate to the create flow with this flavor preselected. */
  onLaunch: (flavor: FlavorRow) => void;
}

// Extra-specs ordering (`specSort`) lives in the pure ./_lib/flavor-format module
// so it is unit-testable without React. Long keys AND values wrap with break-all
// (never hidden).

// The "detail" surface — there is no detail route for flavors. Read-only, no edit
// affordance (flavors are operator-managed; members can only Launch).
export function ViewFlavorDialog({
  open,
  onClose,
  flavor,
  taxonomyAbsent = false,
  onLaunch,
}: ViewFlavorDialogProps) {
  const r = flavor;

  // Every extra spec is its own row, last in the Details disclosure: one row
  // per key beats a nested `key = value` list nobody can scan, and the dict is
  // unbounded, so it sits after the fixed fields. Ordering is `specSort`
  // — namespaces A-Z, then keys A-Z.
  //
  // The key becomes a field LABEL like every other row's: namespace dropped,
  // underscores spaced, the shared row-label treatment doing the casing. The
  // exact API key is never lost — it rides along as the row's title.
  const specs = r && !r.specsUnavailable ? (r.specs ?? {}) : {};
  const specKeys = Object.keys(specs).sort(specSort);
  const specLabels = specKeyLabels(specKeys);
  // With specs present these stay unset — the spec rows ARE the answer.
  let specsFallback: React.ReactNode | undefined;
  if (r?.specsUnavailable) {
    specsFallback = (
      <span className={styles.specsUnavail}>
        <span className={styles.specsUnavailIcon}>
          <FlGlyph d={FL_PATH.info} size={14} sw={1.7} />
        </span>
        Extra specs aren’t available.
      </span>
    );
  } else if (r && !specKeys.length) {
    // An empty group inside a dialog is one muted line, never MissDash: a
    // dash answers "no value", not "nothing here yet".
    specsFallback = <span className={styles.noSpecs}>No extra specs</span>;
  }

  // Zone 3 (the Details disclosure) holds what a reader consults rather than
  // scans. The body answers "what will this flavor give my instance" — cores,
  // memory, root disk, category, who may use it. Everything else waits behind
  // the disclosure: the secondary disks, the prose, the identifier, and the
  // machine-facing fields.
  const technical: ViewDialogRow[] = r
    ? [
        { label: "Ephemeral", value: r.ephemeral, type: "size", from: "GiB" },
        { label: "Swap", value: `${fmtInt(r.swap)} MiB`, type: "mono" },
        { label: "Description", value: r.description },
        { label: "ID", value: r.id, type: "id" },
        // `rxtx_factor` belongs here for the same reason: machine-facing, read
        // only when there is a reason to. It weights receive/transmit on the
        // ports Nova creates, and only when the network backend implements the
        // QoS extension.
        { label: "RXTX factor", value: r.rxtx, type: "numeric" },
        // The two honest fallbacks sit where the specs themselves would be —
        // "there are none" and "we could not read them" answer a question the
        // reader asks in this zone, and stranding them in the body would leave
        // the only mention of extra specs outside the disclosure holding them.
        ...(specsFallback ? [{ label: "Extra specs", value: specsFallback }] : []),
        ...specKeys.map(
          (k): ViewDialogRow => ({
            label: (
              <span className={styles.specLabel} title={k}>
                {specLabels[k]}
              </span>
            ),
            value: specs[k],
            type: "mono",
          }),
        ),
      ]
    : [];

  const rows: ViewDialogRow[] = r
    ? [
        { label: "vCPUs", value: r.vcpus, type: "numeric" },
        { label: "RAM", value: ramGiB(r.ram), type: "mono" },
        // A zero root disk is not "no disk": Nova sizes the root to the image,
        // and this console boots every instance from a volume, so the boot
        // volume chosen at create time is what decides. `0 GiB` reads as a
        // broken flavor; the meaning is the honest value
        // (`docs/UI-CONVENTIONS.md`, "Status, chips and values": a scalar takes
        // the dash unless absence carries a domain meaning).
        r.disk === 0
          ? { label: "Root Disk", value: <span className={styles.mutedVal}>{ZERO_DISK}</span> }
          : { label: "Root Disk", value: r.disk, type: "size" as const, from: "GiB" as const },
        // Category reads as the plain word too — same reasoning as Access: in
        // the dialog it is a property, and the marker treatment stays where it
        // earns its scan value, in the list column.
        ...(!taxonomyAbsent
          ? [
              {
                label: "Category",
                value:
                  r.category && CAT[r.category as FlavorCategory] ? (
                    CAT[r.category as FlavorCategory].label
                  ) : (
                    <span className={styles.mutedVal}>Other — no matching family</span>
                  ),
              },
            ]
          : []),
        // Access reads as the plain word, not a chip: inside the dialog it is
        // one more property of the flavor, and the list column already carries
        // the marker treatment where a chip earns its scan value.
        {
          label: "Access",
          value: r.isPublic,
          type: "boolean",
          labels: { on: "Public", off: "Private" },
        },
        // Disabled and Description are stated for EVERY flavor, not only when
        // they carry news: a reader comparing this dialog against
        // `openstack flavor show` should find every field the API returns, and
        // a silently absent row cannot be told from a field that does not exist.
        {
          label: "Disabled",
          value: r.disabled ? (
            <span className={styles.disabledVal}>
              <span className={styles.disabledValIcon}>
                {/* A circle reports a resource's STATE; this is a warning
                    qualifier on an action (Launch), so it draws the
                    triangle, not `alertState`'s circle. */}
                <Glyph name="alert" size={15} strokeWidth={1.8} />
              </span>
              Yes. New instances can’t use this flavor.
            </span>
          ) : (
            "No"
          ),
        },
      ]
    : [];

  return (
    // The standard read-tier size, like every other View dialog. Extra-spec
    // keys read as short field labels — `cpu policy`, not `hw:cpu_policy` — so
    // the standard width carries the body comfortably.
    <ViewDialog
      open={open}
      onOpenChange={(o) => { if (!o) onClose(); }}
      resourceType="flavors"
      subject={r ? (r.name || r.id) : undefined}
      // The header's concept glyph — the same flavor mark the sidebar and the
      // list header carry, so the dialog is recognisably the same resource.
      icon={<FlavorIcon size={20} strokeWidth={1.6} aria-hidden="true" />}
      size="standard"
      rows={rows}
      technical={technical.length ? technical : undefined}
      // Launch is what this dialog most wants you to do next, so it is the
      // primary footer action (outline Close beside it), not a left-hand
      // utility. Same label as the row kebab: one action, one name.
      primary={
        r && canLaunchFlavor(r)
          ? {
              label: "Launch instance with this flavor",
              onClick: () => onLaunch(r),
              icon: <FlGlyph d={FL_PATH.rocket} size={15} sw={1.7} />,
            }
          : undefined
      }
      // For a disabled flavor Launch is withdrawn, not merely absent, so the
      // footer explains it rather than leaving the secondary slot silently
      // empty. The body's own "Disabled" row (above) states the fact; this
      // states its consequence for THIS dialog's own action.
      note={r && !canLaunchFlavor(r) ? "Launch is unavailable because this flavor is disabled." : undefined}
      noteTone={r && !canLaunchFlavor(r) ? "unavailable" : "info"}
    />
  );
}
