"use client";

/**
 * certificate-list-controller.tsx — the stateful half of `/certificates`: the
 * row menu, the selection bar and the delete confirm. `CertificatesListView`
 * owns the live query and the dialog state; this builds the render-ready
 * config from them, following `key-manager-list-controller.tsx`'s shape.
 *
 * NO EDIT, and none withheld: a stored certificate is immutable. Replacing one is a
 * listener-field act, not a row act.
 *
 * "COMPLETE SIGNING" opens `NewCertificateDialog` in `mode="complete"` for the
 * pending row — the row kebab's half of the two-act flow the list header's
 * "New certificate" CTA (`CertificatesListView.tsx`) starts the other half of,
 * whenever the operator chose a certificate authority there. The self-signed
 * choice never produces a `pending` row, so it never reaches this menu item.
 *
 * DELETE IS GATED for one target and for many (`gate` prop), because Barbican
 * registers no consumer record for a secret and the confirm cannot be
 * pre-flighted at all (`use-certificate-actions.ts`'s header). The gate is the
 * whole mitigation.
 */

import type * as React from "react";

import { Button } from "@/components/ui/button";
import { Dropdown, type DropdownItemSpec } from "@/components/ui/dropdown";
import { SgGlyph, SG_PATH, EyeIcon, Glyph } from "@/components/icons";
import { ConfirmDialog, type ConfirmTarget } from "@/components/patterns/ConfirmDialog";
import { ReasonTooltip } from "@/components/patterns/reason-tooltip";
import { VERBS } from "@/lib/notifications";

import type { ListController } from "./_lib/list-adapter";
import { certificateRowLabel } from "./certificate-cells";
import type { CertificateListRow } from "@/hooks/use-certificate-list";
import {
  DELETE_CONSEQUENCE,
  DELETE_PENDING_CONSEQUENCE,
  type CertificateDeleteTarget,
} from "@/hooks/use-certificate-actions";
import styles from "../resource-list.module.css";

export interface CertificateControllerArgs {
  byId: Record<string, CertificateListRow>;
  del: ConfirmTarget[] | null;
  setDel: (t: ConfirmTarget[] | null) => void;
  onView: (row: CertificateListRow) => void;
  /** Live delete fan-out (Barbican DELETE /v1/secrets/{id}). Never throws —
   *  reports outcomes via the tracked Sonner store. */
  removeCertificates: (targets: CertificateDeleteTarget[]) => Promise<void>;
  /** Opens `NewCertificateDialog` in `mode="complete"` for a `pending` row. */
  onCompleteSigning: (row: CertificateListRow) => void;
}

export function buildCertificateListController(
  args: CertificateControllerArgs,
): ListController<CertificateListRow> {
  const { byId, del, setDel, onView, removeCertificates, onCompleteSigning } = args;

  // Stashed by `renderSelectionBar` (DataTable hands it the live `clear`
  // callback); read by the confirm handler so a bulk delete clears the
  // generic's selection set immediately.
  let clearFn: () => void = () => {};

  function renderRowActions(r: CertificateListRow): React.ReactNode {
    const items: DropdownItemSpec[] = [
      { label: "View details", icon: <EyeIcon size={16} strokeWidth={1.7} />, onClick: () => onView(r) },
    ];
    if (r.kind === "pending") {
      items.push({
        label: "Complete signing",
        // `scroll` is the CSR document mark.
        icon: <Glyph name="scroll" size={16} strokeWidth={1.7} />,
        onClick: () => onCompleteSigning(r),
      });
    }
    items.push({ divider: true });
    items.push({
      label: "Delete",
      icon: <SgGlyph d={SG_PATH.trash} size={16} sw={1.7} />,
      danger: true,
      // A pending signing request is the one row shape that is genuinely not
      // selectable in the picker, but it is still a real, deletable record
      // here — it holds a private key nobody should be left unable to remove. `deleteTargets` is
      // what makes that true rather than merely intended: it tags the row's kind so the container
      // uuid reaches the containers collection, and the request's two member secrets go with it.
      onClick: () => setDel([{ id: r.id, name: certificateRowLabel(r) }]),
    });
    return <Dropdown align="right" width={220} items={items} />;
  }

  function renderSelectionBar(
    selected: Set<string | number>,
    clear: () => void,
  ): React.ReactNode {
    clearFn = clear;
    const targets = Array.from(selected)
      .map((id) => byId[id as string])
      .filter(Boolean);
    const m = targets.length;
    const disabled = m === 0;
    return (
      <div className={styles.selBar}>
        <span className={styles.selCount}>{m} selected</span>
        <span className={styles.divider} />
        <ReasonTooltip reason={disabled ? "Select a certificate to delete" : `Delete ${m}`}>
          <Button
            variant="danger"
            size="sm"
            disabled={disabled}
            iconLeft={<SgGlyph d={SG_PATH.trash} size={15} sw={1.7} />}
            onClick={
              disabled
                ? undefined
                : () => setDel(targets.map((t) => ({ id: t.id, name: certificateRowLabel(t) })))
            }
          >
            Delete
          </Button>
        </ReasonTooltip>
        <span className={styles.selSpacer} />
        <Button variant="ghost" size="sm" onClick={() => clear()}>
          Clear
        </Button>
      </div>
    );
  }

  /**
   * WHICH COLLECTION a selected row's id belongs to. A pending signing
   * request's id is a container uuid, not a secret's — handing it to the
   * secrets collection would strand a private key with no way out of the
   * console. `byId` is the row the id came
   * from, so the answer is read from the live row rather than carried on
   * `ConfirmTarget`, which is copy-only by design.
   */
  function deleteTargets(ts: ConfirmTarget[]): CertificateDeleteTarget[] {
    return ts.map((t) => ({
      id: t.id,
      label: t.name,
      kind: byId[t.id]?.kind === "pending" ? ("pending" as const) : ("certificate" as const),
    }));
  }

  function renderDialogs(): React.ReactNode {
    // One pending request is a different act from deleting a certificate: no
    // listener can be pointing at it, and what actually goes is its stored
    // private key. A mixed or bulk selection keeps the certificate copy, so
    // the "stops serving TLS" warning is never dropped from a set that
    // contains a real certificate.
    const onlyPending = del != null && del.length === 1 && byId[del[0].id]?.kind === "pending";
    return (
      <ConfirmDialog
        open={del != null}
        onOpenChange={(o) => {
          if (!o) setDel(null);
        }}
        tone="destructive"
        verb={VERBS.delete}
        resourceType={onlyPending ? "signing request" : "certificates"}
        targets={del ?? []}
        // Single delete types the certificate's common name (or its stored
        // name when it has none to parse); bulk types DELETE.
        gate
        consequence={onlyPending ? DELETE_PENDING_CONSEQUENCE : DELETE_CONSEQUENCE}
        consequenceTone="warning"
        onConfirm={() => {
          if (!del) return;
          clearFn();
          void removeCertificates(deleteTargets(del));
        }}
      />
    );
  }

  return { renderRowActions, renderSelectionBar, renderDialogs };
}
