"use client";

/**
 * key-manager-list-controller.tsx — the stateful half of `/key-manager`: the
 * row menu, the selection bar and the delete confirm. `KeyManagerListView` owns
 * the live query and the dialog state; this builds the render-ready config from
 * them, following the `buildServerGroupsConfig` shape.
 *
 * A plain factory, NOT a hook: every value it needs is already closed over from
 * the view's own hooks, so it calls none itself. `clearFn` mirrors the same
 * pattern — a stable way for the confirm handler to clear the generic's
 * selection set from outside `renderSelectionBar`'s closure, safe as a plain
 * variable because a fresh controller is built on every render.
 *
 * THE ROW MENU HAS ONE ITEM. Navigation to `/key-manager/[id]` lives on the
 * Name cell (`SecretNameCell`, a `<Link>`), not the menu — as on every other
 * list with a detail route. There is no View item: Barbican's get-one route is
 * byte-identical to the collection route, so the detail page has nothing a
 * dialog here could show that the row doesn't already. There is no Edit either
 * (a secret is immutable; see `key-manager-config.tsx`). A one-item Dropdown is
 * still the right carrier for Delete: it keeps the destructive action off the
 * row surface, where a mis-click would be unrecoverable.
 *
 * NO ELIGIBILITY GATE, and that is an API fact. Barbican's delete has no state
 * guard — any secret in any status can be deleted — and its default policy lets
 * a project MEMBER delete a secret another member created (`SecretACL.
 * project_access` defaults true). So there is no locked row, no `skipped` list
 * and no reason clause: everything the operator can see, they can delete.
 */

import type * as React from "react";

import { Button } from "@/components/ui/button";
import { Dropdown, type DropdownItemSpec } from "@/components/ui/dropdown";
import { SgGlyph, SG_PATH } from "@/components/icons";
import { ConfirmDialog, type ConfirmTarget } from "@/components/patterns/ConfirmDialog";
import { ReasonTooltip } from "@/components/patterns/reason-tooltip";
import { VERBS } from "@/lib/notifications";
import { shortId } from "@/lib/format";

import type { ListController } from "./_lib/list-adapter";
import type { GenericResourceConfig } from "./_lib/list-adapter";
import { keyManagerConfig } from "./key-manager-config";
import type { SecretRow } from "@/hooks/use-secrets";
import type { SecretDeleteTarget } from "@/hooks/use-secret-actions";
import styles from "../resource-list.module.css";

/**
 * What the confirm dialog calls a secret.
 *
 * A nameless secret is a first-class case here (Barbican requires no name), and
 * the confirm's single-target gate asks the operator to TYPE this string back.
 * An empty name would render an untypeable gate — "Type  to confirm" — and
 * silently block the delete, so a nameless row falls back to its short id,
 * which is exactly what its Name cell already shows. The two must agree: the
 * operator types what they can see.
 */
export function secretLabel(row: SecretRow): string {
  return row.name || shortId(row.id);
}

/**
 * The one consequence line, stated UNCONDITIONALLY.
 *
 * Barbican's key-manager microversion 1.1 (1.2 is a hard 406) has no consumer
 * guard: it will delete a secret an Octavia listener is actively serving TLS
 * from, with no warning and no error, and the listener breaks later and
 * elsewhere. `consumers` at 1.1 would only ever prove the POSITIVE case — an
 * empty array is not evidence of safety, because Octavia does NOT register as a
 * consumer at all. So the warning is always shown rather than shown
 * conditionally: a conditional one would go quiet in exactly the case it exists
 * for. See `barbican.ts` for the full reasoning.
 *
 * Ends with the exact irreversibility string `docs/UI-CONVENTIONS.md` requires.
 *
 * Exported so `KeyManagerDetailClient`'s own delete confirm states the exact
 * same consequence rather than growing a second copy of it.
 */
export const DELETE_CONSEQUENCE =
  "Any load balancer listener still referencing this secret will fail. The key manager does not check for references before deleting. This action cannot be undone.";

export interface KeyManagerControllerArgs {
  byId: Record<string, SecretRow>;
  /** The pending delete: every selected target, named. There is no `deletable`
   *  split because nothing can be held back — see the file header. */
  del: ConfirmTarget[] | null;
  setDel: (t: ConfirmTarget[] | null) => void;
  /** Live delete fan-out (Barbican DELETE /v1/secrets/{id}). Never throws —
   *  reports outcomes via the tracked Sonner store. */
  removeSecrets: (targets: SecretDeleteTarget[]) => Promise<void>;
}

export function buildKeyManagerConfig(
  args: KeyManagerControllerArgs,
): GenericResourceConfig<SecretRow> {
  return {
    ...keyManagerConfig,
    useController: () => buildKeyManagerController(args),
  };
}

function buildKeyManagerController(
  args: KeyManagerControllerArgs,
): ListController<SecretRow> {
  const { byId, del, setDel, removeSecrets } = args;

  // Stashed by `renderSelectionBar` (DataTable hands it the live `clear`
  // callback); read by the confirm handler so a bulk delete clears the
  // generic's selection set immediately. Safe as a plain variable rather than a
  // ref because this whole controller is rebuilt fresh every render.
  let clearFn: () => void = () => {};

  function renderRowActions(r: SecretRow): React.ReactNode {
    const items: DropdownItemSpec[] = [
      {
        label: "Delete",
        icon: <SgGlyph d={SG_PATH.trash} size={16} sw={1.7} />,
        danger: true,
        onClick: () => setDel([{ id: r.id, name: secretLabel(r) }]),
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
        <ReasonTooltip reason={disabled ? "Select a secret to delete" : `Delete ${m}`}>
          <Button
            variant="danger"
            size="sm"
            disabled={disabled}
            iconLeft={<SgGlyph d={SG_PATH.trash} size={15} sw={1.7} />}
            onClick={
              disabled
                ? undefined
                : () => setDel(targets.map((t) => ({ id: t.id, name: secretLabel(t) })))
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
        resourceType="key-manager"
        targets={del ?? []}
        // Single delete types the secret's name (or its short id when it has
        // none); bulk types DELETE. `confirmGate` derives both from `targets`.
        gate
        consequence={DELETE_CONSEQUENCE}
        consequenceTone="warning"
        onConfirm={() => {
          if (!del) return;
          clearFn();
          void removeSecrets(del.map((t) => ({ id: t.id, label: t.name })));
        }}
      />
    );
  }

  return { renderRowActions, renderSelectionBar, renderDialogs };
}
