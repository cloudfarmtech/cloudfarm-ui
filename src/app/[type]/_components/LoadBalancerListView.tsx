"use client";

/**
 * LoadBalancerListView — data container AND presentational layer for the Load
 * Balancers list, following the FloatingIpListView shape (the closest sibling:
 * direct-Octavia transport, no skyline `/extension/*` endpoint). The detail
 * route and create surface are linked from load-balancer-config.tsx's
 * `LbNameCell` and `createHref`.
 *
 * Transport (`src/lib/openstack/octavia.ts` header): every read/write goes
 * DIRECT to Octavia via the proxy + X-Auth-Token. Delete is ALWAYS cascade
 * (`?cascade=true` — a non-cascade delete of an LB with children 409s); single
 * delete confirms by typing the LB name, bulk by typing DELETE. PENDING_* rows are action-locked
 * (Octavia 409s any mutation mid-transition) via the same disabled+hint Dropdown-item idiom
 * RouterDeleteDialog/volume-actions use.
 */

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";

import { Button } from "@/components/ui/button";
import { Dropdown, type DropdownItemSpec } from "@/components/ui/dropdown";
import { LoadBalancerIcon, PathGlyph } from "@/components/icons";
import { ConfirmDialog, type ConfirmSkipped } from "@/components/patterns/ConfirmDialog";
import { EligibilityCount } from "@/components/patterns/EligibilityCount";
import { ReasonTooltip } from "@/components/patterns/reason-tooltip";
import { VERBS } from "@/lib/notifications";
import { LOCK_REASON_SHORT } from "@/lib/notifications/copy";
import { hasService } from "@/lib/openstack/catalog";
import { useLoadBalancerList } from "@/hooks/use-load-balancers";
import { useLoadBalancerActions } from "@/hooks/use-load-balancer-actions";
import { useSessionSnapshot } from "@/hooks/use-session-snapshot";

import { ResourceListClient } from "./ResourceListClient";
import { ListEmpty, ListError, ListUnavailable } from "./states";
import { deriveEditGateSession, type GenericResourceConfig } from "./_lib/list-adapter";
import { loadBalancerDeleteGate } from "./_lib/load-balancer-edit-gate";
import {
  LB_CATALOG_MISSING_MESSAGE,
  LB_CATALOG_MISSING_TITLE,
  lbDeleteEligible,
  lbDeleteMenuState,
  lbProvisioningLabel,
  loadBalancersConfig,
  type LoadBalancerRow,
} from "./load-balancer-config";
import styles from "../resource-list.module.css";

/* --------------------------------- glyphs ---------------------------------- */
// The wrapper is the shared PathGlyph (src/components/icons.tsx);
// only this file's `d`-string constant stays local.

const PATH = {
  trash:
    "M14.74 9l-.346 9m-4.788 0L9.26 9m9.968-3.21c.342.052.682.107 1.022.166m-1.022-.165L18.16 19.673a2.25 2.25 0 0 1-2.244 2.077H8.084a2.25 2.25 0 0 1-2.244-2.077L4.772 5.79m14.456 0a48.108 48.108 0 0 0-3.478-.397m-12 .562c.34-.059.68-.114 1.022-.165m0 0a48.11 48.11 0 0 1 3.478-.397m7.5 0v-.916c0-1.18-.91-2.164-2.09-2.201a51.964 51.964 0 0 0-3.32 0c-1.18.037-2.09 1.022-2.09 2.201v.916m7.5 0a48.667 48.667 0 0 0-7.5 0",
  eye:
    "M2.036 12.322a1.012 1.012 0 0 1 0-.639C3.423 7.51 7.36 4.5 12 4.5c4.638 0 8.573 3.007 9.963 7.178.07.207.07.431 0 .639C20.577 16.49 16.64 19.5 12 19.5c-4.638 0-8.573-3.007-9.963-7.178ZM15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z",
} as const;

/* ---------------------------------- view ------------------------------------ */

export function LoadBalancerListView() {
  const router = useRouter();

  // Full session snapshot, read once client-only. Mirrors FloatingIpListView's
  // identical one-time client-only read.
  const { session } = useSessionSnapshot();
  const gateSession = deriveEditGateSession(session);

  const [autoRefreshMs, setAutoRefreshMs] = useState<number | null>(null);

  const { rows, isLoading, isError, refetch, dataUpdatedAt } = useLoadBalancerList(autoRefreshMs);
  const { deleteMany } = useLoadBalancerActions();

  const [singleDelete, setSingleDelete] = useState<LoadBalancerRow | null>(null);
  const [bulkDelete, setBulkDelete] = useState<{
    /** Everything the user selected (the count the "nothing deletable" toast reports). */
    targets: LoadBalancerRow[];
    /** The subset actually sent to delete (not PENDING_*, not ownership-locked). */
    deletable: LoadBalancerRow[];
    /** The held-back load balancers, named, each with its own reason. */
    skipped: ConfirmSkipped[];
  } | null>(null);

  // The selection SET lives in the generic (ResourceListClient); `clearRef`
  // gives the bulk-delete confirm a stable way to clear it from outside
  // `renderSelectionBar`'s own closure — mirrors FloatingIpListView's
  // identical `clearRef` pattern.
  const clearRef = useRef<() => void>(() => {});

  async function runDelete(targets: LoadBalancerRow[]) {
    clearRef.current();
    await deleteMany(targets.map((t) => ({ id: t.id, name: t.name })));
  }

  // One short clause per held-back load balancer — ownership first (an
  // ownership-locked row is never eligible regardless of provisioning state),
  // then the transient PENDING_* lock, named with its own gerund
  // (Creating/Updating/Deleting) rather than a generic "in progress" —
  // mirrors networks-list-controller's `skipRows`.
  function lbSkipRows(targets: LoadBalancerRow[], deletable: LoadBalancerRow[]): ConfirmSkipped[] {
    const keep = new Set(deletable.map((r) => r.id));
    return targets
      .filter((r) => !keep.has(r.id))
      .map((r) => {
        const gate = loadBalancerDeleteGate(r, gateSession);
        return {
          name: r.name,
          reason: !gate.editable
            ? LOCK_REASON_SHORT[gate.lockReason ?? "not-owned"]
            : `still ${lbProvisioningLabel(r.provisioningStatus).toLowerCase()}`,
        };
      });
  }

  const listConfig: GenericResourceConfig<LoadBalancerRow> = {
    ...loadBalancersConfig,
    /* The generic shell never passes an icon to ListEmpty — a config that wants
       one supplies its own renderEmpty, as RouterListView does. This draws the
       load-balancer entity mark as the empty state's hero glyph; without it the
       empty state has none. createHref keeps the CTA's behaviour identical to
       the default branch. */
    renderEmpty: () => (
      <ListEmpty
        icon={<LoadBalancerIcon size={34} strokeWidth={1.6} aria-hidden="true" />}
        title={loadBalancersConfig.emptyTitle}
        message={loadBalancersConfig.emptyMessage}
        createHref={loadBalancersConfig.createHref}
        createLabel={loadBalancersConfig.createLabel}
      />
    ),
    // A SERVICE outage is infrastructure, not the operator's input
    // (CONTRIBUTING.md, "Required states") — show the friendly retry line,
    // never Octavia's verbatim faultstring + code. Verbatim faults stay on
    // MUTATION errors (the delete 409 toast). Octavia ABSENT from the service
    // catalog is a different state entirely: the read fails in the client with
    // nothing on the wire, so it renders the non-retryable `unavailable` tone
    // via the shared ListUnavailable — no Retry, because pressing it cannot
    // change the catalog. The two are told apart by an explicit `hasService()`
    // probe, not by `parseOpenStackError(...).code == null`: that same
    // code-less Error is thrown for a project-less session.
    renderError: () =>
      hasService("octavia") ? (
        // The shared error tone — a friendly retry line composed from
        // `serviceLabel`, never Octavia's verbatim faultstring + HTTP code.
        <ListError onRetry={refetch} resourceLabel="load balancers" serviceLabel="load-balancing" />
      ) : (
        <ListUnavailable
          title={LB_CATALOG_MISSING_TITLE}
          message={LB_CATALOG_MISSING_MESSAGE}
        />
      ),
    useController: (deps) => ({
      renderSelectionBar: (selected, clear) => {
        clearRef.current = clear;
        const targets = Array.from(selected)
          .map((id) => deps.byId[id as string])
          .filter(Boolean);
        const m = targets.length;
        const elig = targets.filter(
          (t) => lbDeleteEligible(t) && loadBalancerDeleteGate(t, gateSession).editable,
        );
        const disabled = elig.length === 0;
        const reason =
          elig.length === 0
            ? "None of your selected load balancers can be deleted right now"
            : elig.length < m
              ? `Deletes ${elig.length} of ${m}. The rest are working or locked.`
              : `Delete all ${m}`;
        return (
          <div className={styles.selBar}>
            <span className={styles.selCount}>{m} selected</span>
            <span className={styles.divider} />
            <ReasonTooltip reason={reason}>
              <Button
                variant="danger"
                size="sm"
                disabled={disabled}
                iconLeft={<PathGlyph d={PATH.trash} size={15} sw={1.7} />}
                onClick={
                  disabled
                    ? undefined
                    : () => setBulkDelete({ targets, deletable: elig, skipped: lbSkipRows(targets, elig) })
                }
              >
                Delete <EligibilityCount eligible={elig.length} selected={m} />
              </Button>
            </ReasonTooltip>
            <span className={styles.selSpacer} />
            <Button variant="ghost" size="sm" onClick={() => clear()}>
              Clear
            </Button>
          </div>
        );
      },
      renderRowActions: (r) => {
        // The Delete row is always the trash glyph; a locked row is shown plain-
        // disabled with its short reason in `menu.hint` (ownership reason still
        // OUTRANKS the transient PENDING_* one — that ranking drives the hint).
        const menu = lbDeleteMenuState(
          lbDeleteEligible(r),
          loadBalancerDeleteGate(r, gateSession),
        );
        const items: DropdownItemSpec[] = [
          {
            label: "View details",
            icon: <PathGlyph d={PATH.eye} size={16} sw={1.7} />,
            onClick: () => router.push(`/load-balancers/${r.id}`),
          },
          { divider: true },
          {
            label: "Delete",
            icon: <PathGlyph d={PATH.trash} size={16} sw={1.7} />,
            danger: true,
            disabled: menu.disabled,
            hint: menu.hint,
            onClick: menu.disabled ? undefined : () => setSingleDelete(r),
          },
        ];
        return <Dropdown align="right" width={210} items={items} />;
      },
      renderDialogs: () => (
        <>
          <ConfirmDialog
            open={singleDelete != null}
            onOpenChange={(o) => {
              if (!o) setSingleDelete(null);
            }}
            tone="destructive"
            verb={VERBS.delete}
            resourceType="load-balancers"
            targets={singleDelete ? [{ id: singleDelete.id, name: singleDelete.name }] : []}
            gate
            consequence="Cascades its listeners, pools, members, and health monitors. This action cannot be undone."
            consequenceTone="warning"
            facts={
              singleDelete
                ? [
                    { label: "Listeners", value: String(singleDelete.listenerCount) },
                    { label: "Pools", value: String(singleDelete.poolCount), unit: "+ members" },
                    { label: "VIP", value: singleDelete.vip, mono: true },
                  ]
                : undefined
            }
            onConfirm={() => singleDelete && runDelete([singleDelete])}
          />

          <ConfirmDialog
            open={bulkDelete != null}
            onOpenChange={(o) => {
              if (!o) setBulkDelete(null);
            }}
            tone="destructive"
            verb={VERBS.delete}
            resourceType="load-balancers"
            targets={(bulkDelete?.targets ?? []).map((t) => ({ id: t.id, name: t.name }))}
            skipped={bulkDelete?.skipped}
            gate
            consequence="Cascades each load balancer’s listeners, pools, members, and health monitors. This action cannot be undone."
            consequenceTone="warning"
            onConfirm={() => bulkDelete && bulkDelete.deletable.length > 0 && runDelete(bulkDelete.deletable)}
          />
        </>
      ),
    }),
  };

  return (
    <ResourceListClient
      config={listConfig}
      rows={rows}
      isLoading={isLoading}
      isError={isError}
      onRetry={refetch}
      onRefresh={refetch}
      onAutoRefreshChange={setAutoRefreshMs}
      lastUpdatedAt={dataUpdatedAt}
    />
  );
}
