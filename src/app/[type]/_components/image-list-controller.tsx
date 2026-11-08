"use client";

/**
 * useImagesListController — the Images selection-bar / row-menu / delete-dialog
 * state machine. Owns the bulk delete confirm (the canonical `ConfirmDialog`,
 * gated + naming every skipped image) and its action-tone sibling — the
 * unprotect-first remedy — plus the per-row ⋯ menu (View / Edit /
 * Protect·Unprotect / admin Deactivate·Reactivate / Delete), and the selection
 * bar's partial-delete badge. Live writes (protect/deactivate/delete) run
 * through `useImageActions` directly — each already carries its own
 * tracked-toast lifecycle.
 *
 * `admin` is threaded in as a second argument (not through `ListControllerDeps`,
 * which is intentionally VM-shaped/generic) by the caller (`ImageListView`),
 * which also builds the Owner-column variant of the config from the same flag —
 * see `image-config.tsx`'s `buildImagesConfig`.
 *
 * Imports the shared `resource-list.module.css` so the selection bar uses the
 * same chrome classes as every other list.
 */

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import type * as React from "react";

import { Button } from "@/components/ui/button";
import { Dropdown, type DropdownItemSpec } from "@/components/ui/dropdown";
import { ConfirmDialog, type ConfirmSkipped } from "@/components/patterns/ConfirmDialog";
import { EligibilityCount } from "@/components/patterns/EligibilityCount";
import { ReasonTooltip } from "@/components/patterns/reason-tooltip";

import type { ListController, ListControllerDeps } from "./_lib/list-adapter";
import { type ImageRow, imageStatusLabel, isTransientImageStatus } from "./image-config";
import {
  imageBlockedByProtectionOnly,
  imageDeleteEligible,
  imageEditGate,
} from "./_lib/image-edit-gate";
import { useImageActions } from "@/hooks/use-image-actions";
import { IGlyph, IMG_PATH } from "@/components/icons";
import {
  LOCK_REASON_SHORT,
  VERBS,
  nothingDeletableTitle,
  nothingDeletableReason,
} from "@/lib/notifications/copy";
import { toast } from "@/components/ui/toast";
import styles from "../resource-list.module.css";

const isTransient = (r: ImageRow): boolean => isTransientImageStatus(r.status);

type ActionKey = "edit" | "protect" | "deactivate" | "reactivate" | "delete";

function eligible(key: ActionKey, r: ImageRow, admin: boolean): boolean {
  if (isTransient(r)) return false;
  switch (key) {
    case "edit":
      return r.status !== "killed";
    case "protect":
      return true;
    case "deactivate":
      return admin && r.status === "active";
    case "reactivate":
      return admin && r.status === "deactivated";
    case "delete":
      return !r.protected;
    default:
      return false;
  }
}

function skipReason(key: ActionKey, r: ImageRow): string {
  if (isTransient(r)) return imageStatusLabel(r.status).toLowerCase();
  if (key === "delete" && r.protected) return "protected, unprotect first";
  if (key === "edit" && r.status === "killed") return "import failed";
  if (key === "deactivate" && r.status !== "active") return "not active";
  if (key === "reactivate" && r.status !== "deactivated") return "not deactivated";
  return imageStatusLabel(r.status).toLowerCase();
}

interface BulkDeleteState {
  /** Everything the user selected — what `runUnprotectAll` still iterates. */
  targets: ImageRow[];
  /** EVERY target held back, each with its own reason: `protected`, ownership,
   *  or the transient status itself. The confirm counts the runnable remainder
   *  as `targets - skipped`, so this must be the exact complement of
   *  `deletable` — a silently-skipped row would inflate the confirm's count. */
  skipped: ConfirmSkipped[];
  deletable: ImageRow[];
}

export function useImagesListController(
  deps: ListControllerDeps<ImageRow>,
  admin: boolean,
): ListController<ImageRow> {
  const { byId, session: gateSession } = deps;
  const router = useRouter();
  const { protect, deactivate, runDelete } = useImageActions();

  // The one delete-eligibility answer, bound to this session's gate facts and
  // used by the row menu's `delete` item, the selection bar and `openDelete` —
  // so an ownership-locked row the menu blocks can never slip through the bulk
  // fan-out and earn a 403 from Glance.
  const deleteEligible = (r: ImageRow): boolean => imageDeleteEligible(r, gateSession);

  const [bulkDelete, setBulkDelete] = useState<BulkDeleteState | null>(null);

  // Stashes the generic's `clear` callback so the delete-confirm/unprotect-all
  // flows can clear the checkbox selection regardless of whether they were
  // triggered from the selection bar (bulk) or a single row's ⋯ menu.
  const clearRef = useRef<() => void>(() => {});

  function runProtect(r: ImageRow) {
    void protect(r, !r.protected).catch(() => {});
  }

  function runDeactivateToggle(r: ImageRow) {
    void deactivate(r, r.status === "active").catch(() => {});
  }

  function openDelete(targets: ImageRow[]) {
    const deletable = targets.filter(deleteEligible);
    // Every ineligible target, named. The confirm derives its count as
    // `targets - skipped`, so an unnamed exclusion (a transient image, say)
    // would over-count what runs — `skipReason` returns its status label as the
    // clause.
    const skipped: ConfirmSkipped[] = targets
      .filter((r) => !deleteEligible(r))
      .map((r) => {
        const ownership = imageEditGate(r, gateSession);
        return {
          name: r.name,
          reason: ownership.editable
            ? skipReason("delete", r)
            : LOCK_REASON_SHORT[ownership.lockReason ?? "not-owned"],
        };
      });
    setBulkDelete({ targets, skipped, deletable });
  }

  function confirmDelete() {
    if (!bulkDelete) return;
    const { deletable, targets } = bulkDelete;
    setBulkDelete(null);
    clearRef.current();
    if (deletable.length === 0) {
      toast.error(
        nothingDeletableTitle(targets.length, "images"),
        nothingDeletableReason("images"),
      );
      return;
    }
    void runDelete(deletable).catch(() => {});
  }

  function runUnprotectAll() {
    if (!bulkDelete) return;
    const targets = bulkDelete.targets;
    setBulkDelete(null);
    for (const r of targets) runProtect({ ...r, protected: true });
  }

  function renderSelectionBar(
    selected: Set<string | number>,
    clear: () => void,
  ): React.ReactNode {
    clearRef.current = clear;
    const targets = Array.from(selected)
      .map((id) => byId[id as string])
      .filter(Boolean);
    const m = targets.length;
    const elig = targets.filter(deleteEligible).length;
    const disabled = elig === 0;
    const reasonText =
      elig === 0
        ? "None of your selected images can be deleted right now"
        : elig < m
          ? `Deletes ${elig} of ${m}. Protected and locked images are skipped.`
          : `Delete all ${m}`;
    // The confirm dialog's own titled box (opened next) is the ONE disclosure of
    // what will be skipped and why; the selection bar carries no explanatory
    // caption under the badge.
    return (
      <div className={styles.selBar}>
        <span className={styles.selCount}>{m} selected</span>
        <span className={styles.divider} />
        <ReasonTooltip reason={reasonText}>
          <Button
            variant="danger"
            size="sm"
            disabled={disabled}
            iconLeft={<IGlyph d={IMG_PATH.trash} size={15} />}
            onClick={disabled ? undefined : () => openDelete(targets)}
          >
            Delete <EligibilityCount eligible={elig} selected={m} />
          </Button>
        </ReasonTooltip>
        <span className={styles.selSpacer} />
        <Button variant="ghost" size="sm" onClick={() => clear()}>
          Clear
        </Button>
      </div>
    );
  }

  function renderRowActions(r: ImageRow): React.ReactNode {
    const ownership = imageEditGate(r, gateSession);
    const mi = (
      key: ActionKey,
      label: string,
      icon: React.ReactNode,
      onClick: () => void,
      danger?: boolean,
    ): DropdownItemSpec => {
      const ownershipRelevant = key === "edit" || key === "protect" || key === "delete";
      // Delete routes through the shared predicate the bulk path uses, so the
      // two can never disagree about who may destroy an image.
      //
      // The ONE exception is protection: a row the operator owns and that is
      // only held back by `protected` keeps its Delete clickable, because
      // `openDelete` lands on the blocked confirm whose primary is the remedy —
      // Unprotect — the same answer the detail screen already gives. Nothing is
      // deleted on that path: `confirmDelete` never runs for a blocked confirm,
      // and the bulk fan-out still filters on `deleteEligible`.
      const protectedOnly = key === "delete" && imageBlockedByProtectionOnly(r, gateSession);
      const ok =
        key === "delete"
          ? deleteEligible(r) || protectedOnly
          : eligible(key, r, admin) && (!ownershipRelevant || ownership.editable);
      const lockedByOwnership = ownershipRelevant && !ownership.editable && eligible(key, r, admin);
      return {
        label,
        icon,
        danger,
        disabled: !ok,
        hint: !ok
          ? lockedByOwnership
            ? LOCK_REASON_SHORT[ownership.lockReason ?? "not-owned"]
            : skipReason(key, r) === "protected, unprotect first"
              ? "protected, unprotect first"
              : undefined
          : undefined,
        onClick: ok ? onClick : undefined,
      };
    };
    const items: DropdownItemSpec[] = [
      {
        label: "View details",
        icon: <IGlyph d={IMG_PATH.eye} size={16} />,
        onClick: () => router.push(`/images/${r.id}`),
      },
      mi("edit", "Edit metadata", <IGlyph d={IMG_PATH.pencil} size={16} />, () =>
        router.push(`/images/${r.id}`),
      ),
      mi(
        "protect",
        r.protected ? "Unprotect" : "Protect",
        <IGlyph d={r.protected ? IMG_PATH.file : IMG_PATH.fileLock} size={16} />,
        () => runProtect(r),
      ),
    ];
    if (admin) {
      items.push(
        r.status === "deactivated"
          ? mi("reactivate", "Reactivate", <IGlyph d={IMG_PATH.power} size={16} />, () =>
              runDeactivateToggle(r),
            )
          : mi("deactivate", "Deactivate", <IGlyph d={IMG_PATH.power} size={16} />, () =>
              runDeactivateToggle(r),
            ),
      );
    }
    items.push({ divider: true });
    items.push(
      mi("delete", "Delete", <IGlyph d={IMG_PATH.trash} size={16} />, () => openDelete([r]), true),
    );
    return <Dropdown align="right" width={220} items={items} />;
  }

  function renderDialogs(): React.ReactNode {
    // Two flows, one selection. Nothing deletable means every selected image is
    // protected (or locked): that is the ACTION-tone confirm whose primary is
    // the remedy — Unprotect — not a dismiss. Otherwise it is the destructive
    // bulk delete: every selected image is named, the held-back ones are named
    // again in the skipped box, and ConfirmDialog counts the runnable remainder
    // on the confirm button.
    const blocked = !!bulkDelete && bulkDelete.deletable.length === 0;
    const selected = bulkDelete?.targets ?? [];
    const many = selected.length > 1;
    return (
      <>
        <ConfirmDialog
          open={blocked}
          onOpenChange={(open) => {
            if (!open) setBulkDelete(null);
          }}
          onConfirm={runUnprotectAll}
          tone="action"
          verb={VERBS.unprotect}
          resourceType="images"
          targets={selected.map((r) => ({ id: r.id, name: r.name }))}
          consequence={
            many
              ? "Protected images can’t be deleted. Unprotect them first, then delete."
              : "A protected image can’t be deleted. Unprotect it first, then delete."
          }
        />

        <ConfirmDialog
          open={bulkDelete != null && !blocked}
          onOpenChange={(open) => {
            if (!open) setBulkDelete(null);
          }}
          onConfirm={confirmDelete}
          verb={VERBS.delete}
          resourceType="images"
          targets={selected.map((r) => ({ id: r.id, name: r.name }))}
          skipped={bulkDelete?.skipped}
          gate
          consequence="The image record and its backing data are removed. This action cannot be undone."
        />
      </>
    );
  }

  return { renderSelectionBar, renderRowActions, renderDialogs };
}
