"use client";

/**
 * secret-container-list-controller.tsx — the stateful half of
 * `/secret-containers`: the row menu, the selection bar and the delete confirm.
 *
 * Structurally identical to `key-manager-list-controller` — same one-item menu,
 * same no-eligibility-gate reasoning (Barbican's container delete has no state
 * guard and no admin-only rule), same plain-factory shape. The two differ only
 * in their consequence copy, which is where the resources actually diverge.
 */

import type * as React from "react";

import { Button } from "@/components/ui/button";
import { Dropdown, type DropdownItemSpec } from "@/components/ui/dropdown";
import { SgGlyph, SG_PATH } from "@/components/icons";
import { ConfirmDialog, type ConfirmTarget } from "@/components/patterns/ConfirmDialog";
import { ReasonTooltip } from "@/components/patterns/reason-tooltip";
import { VERBS } from "@/lib/notifications";
import { shortId } from "@/lib/format";

import type { GenericResourceConfig, ListController } from "./_lib/list-adapter";
import { secretContainersConfig } from "./secret-container-config";
import type { SecretContainerRow } from "@/hooks/use-secret-containers";
import type { ContainerDeleteTarget } from "@/hooks/use-secret-container-actions";
import styles from "../resource-list.module.css";

/** What the confirm calls a container — its name, or its short id when it has
 *  none, so the type-to-confirm gate always has something typeable and always
 *  matches what the Name cell shows. */
export function containerLabel(row: SecretContainerRow): string {
  return row.name || shortId(row.id);
}

/**
 * The consequence line.
 *
 * The first clause exists because the opposite is the reasonable assumption: a
 * container LOOKS like it owns its secrets, and deleting a folder usually takes
 * its contents. It does not — the secrets survive untouched. Saying so prevents an
 * operator deleting a container in the belief they have cleaned up the key
 * material, and equally prevents them hesitating over a container when they
 * only meant to tidy a name.
 *
 * The second is the same unguarded-delete warning the secrets list carries:
 * Barbican will delete a container an Octavia listener is serving TLS from,
 * with no check and no error.
 */
export const DELETE_CONSEQUENCE =
  "The secrets it groups are not deleted. Any load balancer listener still referencing this container will fail, because the key manager does not check for references before deleting. This action cannot be undone.";

export interface SecretContainerControllerArgs {
  byId: Record<string, SecretContainerRow>;
  del: ConfirmTarget[] | null;
  setDel: (t: ConfirmTarget[] | null) => void;
  removeContainers: (targets: ContainerDeleteTarget[]) => Promise<void>;
}

export function buildSecretContainersConfig(
  args: SecretContainerControllerArgs,
): GenericResourceConfig<SecretContainerRow> {
  return {
    ...secretContainersConfig,
    useController: () => buildSecretContainersController(args),
  };
}

function buildSecretContainersController(
  args: SecretContainerControllerArgs,
): ListController<SecretContainerRow> {
  const { byId, del, setDel, removeContainers } = args;

  // Stashed by `renderSelectionBar`; read by the confirm handler so a bulk
  // delete clears the selection immediately. Safe as a plain variable because
  // the controller is rebuilt fresh every render.
  let clearFn: () => void = () => {};

  function renderRowActions(r: SecretContainerRow): React.ReactNode {
    const items: DropdownItemSpec[] = [
      {
        label: "Delete",
        icon: <SgGlyph d={SG_PATH.trash} size={16} sw={1.7} />,
        danger: true,
        onClick: () => setDel([{ id: r.id, name: containerLabel(r) }]),
      },
    ];
    return <Dropdown align="right" width={200} items={items} />;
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
        <ReasonTooltip reason={disabled ? "Select a secret container to delete" : `Delete ${m}`}>
          <Button
            variant="danger"
            size="sm"
            disabled={disabled}
            iconLeft={<SgGlyph d={SG_PATH.trash} size={15} sw={1.7} />}
            onClick={
              disabled
                ? undefined
                : () => setDel(targets.map((t) => ({ id: t.id, name: containerLabel(t) })))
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

  function renderDialogs(): React.ReactNode {
    return (
      <ConfirmDialog
        open={del != null}
        onOpenChange={(o) => {
          if (!o) setDel(null);
        }}
        tone="destructive"
        verb={VERBS.delete}
        resourceType="secret-containers"
        targets={del ?? []}
        gate
        consequence={DELETE_CONSEQUENCE}
        consequenceTone="warning"
        onConfirm={() => {
          if (!del) return;
          clearFn();
          void removeContainers(del.map((t) => ({ id: t.id, label: t.name })));
        }}
      />
    );
  }

  return { renderRowActions, renderSelectionBar, renderDialogs };
}
