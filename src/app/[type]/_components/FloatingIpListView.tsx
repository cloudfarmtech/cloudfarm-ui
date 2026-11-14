"use client";

/**
 * FloatingIpListView — data container AND presentational layer for the
 * Floating IPs list, in one file: the hooks/mutations, the qos/admin column
 * assembly, the Allocate/Associate/Disassociate/Edit/Release dialog set, the
 * row ⋯ menu, and the bulk-release selection bar. Like every sibling resource
 * (Networks, Routers, …) it wires its hooks straight into
 * `ResourceListClient` and keeps only what genuinely differs per resource,
 * the shape `useServersListController` established for `servers`
 * (`servers-list-controller.tsx`).
 *
 * Transport: there is NO skyline `/extension/*`
 * endpoint for floating IPs — every read/write goes DIRECT to Neutron via the
 * proxy + X-Auth-Token. Admin gating: Neutron policy returns all-projects FIPs
 * for an admin token; the admin flag only toggles the Project column.
 *
 * The Allocate dialog opens from TWO call sites (the header CTA and the
 * empty-state CTA) that both need the SAME open/close state the dialog itself
 * (rendered by `useController`) uses — so that state lives here, in the
 * component that builds `config.headerActions` / `config.renderEmpty` /
 * `config.useController` together, rather than inside the controller alone
 * (which the generic only invokes once already mounted, too late for the
 * header to reach into). `config.useController` below is intentionally a
 * plain closure over this component's own hooks (not a "real" extra hook
 * call) — it calls no hooks of its own, so it is safe for the generic to
 * invoke unconditionally like every other adapter's controller.
 */

import { useCallback, useMemo, useRef, useState } from "react";

import { isAdminRoles } from "@/lib/auth";
import { Button } from "@/components/ui/button";
import { Dropdown, type DropdownItemSpec } from "@/components/ui/dropdown";
import { toast } from "@/components/ui/toast";
import { ReasonTooltip } from "@/components/patterns/reason-tooltip";
import { PlusIcon } from "@/components/icons";
import { opTitle, VERBS, trackOperation, createErrorBody } from "@/lib/notifications";
import {
  useFloatingIpList,
  useQosFipCapability,
  useExternalNetworkPicker,
  useQosPolicyPicker,
  useAssociableTargets,
} from "@/hooks/use-floating-ips";
import { useFloatingIpActions } from "@/hooks/use-floating-ip-actions";
import { parseOpenStackError } from "@/lib/openstack/errors";
import { useSessionSnapshot } from "@/hooks/use-session-snapshot";

import { ResourceListClient } from "./ResourceListClient";
import { ListEmpty } from "./states";
import { deriveEditGateSession, type GenericResourceConfig } from "./_lib/list-adapter";
import {
  isFree,
  canRelease,
  qosColumn,
  floatingIpsConfig,
  type FloatingIpRow,
  type ListColumn,
  type ReleaseTarget,
} from "./floating-ip-config";
import {
  assembleFloatingIpColumns,
  buildTakenFixedIpsByPort,
  countStillAttached,
} from "./_lib/fip-logic";
import { floatingIpEditGate } from "./_lib/floating-ip-edit-gate";
import { LOCK_REASON_SHORT, MENU_HINT_SHORT } from "@/lib/notifications/copy";
import { FipGlyph, FIP_PATH, Glyph } from "@/components/icons";
import { AllocateFloatingIpDialog, type AllocateValues } from "./AllocateFloatingIpDialog";
import {
  AssociateFloatingIpDialog,
  type AssociateValues,
} from "./AssociateFloatingIpDialog";
import { ConfirmDialog } from "@/components/patterns/ConfirmDialog";
import { EditFloatingIpDialog, type EditValues } from "./EditFloatingIpDialog";
import styles from "../resource-list.module.css";

/* --------------------------------- glyphs --------------------------------- */

const PATH = {
  pencil:
    "m16.862 4.487 1.687-1.688a1.875 1.875 0 1 1 2.652 2.652L10.582 16.07a4.5 4.5 0 0 1-1.897 1.13L6 18l.8-2.685a4.5 4.5 0 0 1 1.13-1.897l8.932-8.931Zm0 0L19.5 7.125",
  trash:
    "M14.74 9l-.346 9m-4.788 0L9.26 9m9.968-3.21c.342.052.682.107 1.022.166m-1.022-.165L18.16 19.673a2.25 2.25 0 0 1-2.244 2.077H8.084a2.25 2.25 0 0 1-2.244-2.077L4.772 5.79m14.456 0a48.108 48.108 0 0 0-3.478-.397m-12 .562c.34-.059.68-.114 1.022-.165m0 0a48.11 48.11 0 0 1 3.478-.397m7.5 0v-.916c0-1.18-.91-2.164-2.09-2.201a51.964 51.964 0 0 0-3.32 0c-1.18.037-2.09 1.022-2.09 2.201v.916m7.5 0a48.667 48.667 0 0 0-7.5 0",
} as const;

export function FloatingIpListView() {
  // Full session snapshot (project id + roles), read once client-only — same
  // pattern as KeyPairListView's Delete-gating (Compute domain). `admin`
  // still drives the Project column visibility below; `gateSession` feeds
  // `floatingIpEditGate` for the Associate/Disassociate/Edit/Release gating.
  const { session } = useSessionSnapshot();
  const admin = isAdminRoles(session?.roles);
  const gateSession = deriveEditGateSession(session);

  // qos-fip capability — detected at load via GET /v2.0/extensions; gates the
  // QoS column + the Edit QoS field (hidden entirely when absent).
  const qosExt = useQosFipCapability();

  const [autoRefreshMs, setAutoRefreshMs] = useState<number | null>(null);

  const { rows, fips, isLoading, isError, refetch, dataUpdatedAt } = useFloatingIpList(autoRefreshMs);

  // Per-port taken fixed IPs (port_id → Set<fixed_ip_address>) from the
  // already-loaded FIPs — feeds the associate picker's per-fixed-IP prefilter
  // (Neutron's uniqueness constraint is on the (port_id, fixed_ip_address)
  // pair, not the whole port). No new fetch.
  const takenFixedIpsByPort = useMemo(() => buildTakenFixedIpsByPort(fips), [fips]);

  const extNet = useExternalNetworkPicker();
  const qos = useQosPolicyPicker(qosExt);
  const { instances, ports } = useAssociableTargets(takenFixedIpsByPort);

  const actions = useFloatingIpActions();

  const [allocateOpen, setAllocateOpen] = useState(false);
  const [associate, setAssociate] = useState<{ fipId: string; fipAddress: string } | null>(null);
  const [associateError, setAssociateError] = useState<string | null>(null);
  const [disassociate, setDisassociate] = useState<FloatingIpRow | null>(null);
  const [edit, setEdit] = useState<FloatingIpRow | null>(null);
  const [release, setRelease] = useState<FloatingIpRow | null>(null);
  const [bulkRelease, setBulkRelease] = useState<ReleaseTarget[] | null>(null);

  // The selection SET itself lives in the generic (ResourceListClient), not
  // here. `renderSelectionBar` is invoked by DataTable with a `clear`
  // callback (ultimately `() => setSel(new Set())` in the generic); stashing
  // the latest one here gives `handleRelease` a stable way to clear the
  // generic's selection from call sites outside `renderSelectionBar`'s own
  // closure (the single-row AND bulk release confirm) — the same pattern
  // `useServersListController`'s `clearRef` uses.
  const clearRef = useRef<() => void>(() => {});

  // Allocate: resolve the external-network NAME the dialog shows back to its id.
  const onAllocate = useCallback(
    async (values: AllocateValues): Promise<{ id: string; ip: string }> => {
      const floatingNetworkId = extNet.idByName[values.externalNetwork] ?? values.externalNetwork;
      const fip = await actions.allocate({
        floatingNetworkId,
        description: values.description || undefined,
      });
      return { id: fip.id, ip: fip.floating_ip_address };
    },
    [actions, extNet.idByName],
  );

  const onAssociate = useCallback(
    (fipId: string, portId: string, fixedIp: string) =>
      actions.associate(fipId, portId, fixedIp || undefined),
    [actions],
  );

  const onDisassociate = useCallback(
    (fipId: string) => actions.disassociate(fipId),
    [actions],
  );

  // Edit: resolve the QoS policy NAME back to its id ("" clears it). When the
  // qos-fip extension is absent the field is hidden, so qos_policy_id is omitted.
  const onEdit = useCallback(
    (fipId: string, values: EditValues) =>
      actions.edit(fipId, {
        description: values.description,
        qosPolicyId: qosExt
          ? values.qos
            ? qos.idByName[values.qos] ?? values.qos
            : null
          : undefined,
      }),
    [actions, qos.idByName, qosExt],
  );

  const onRelease = useCallback(
    (targets: ReleaseTarget[]) => actions.release(targets),
    [actions],
  );

  /* -------------------------------- actions -------------------------------- */
  // Direct-Neutron mutations (via the actions hook above). The hook owns
  // query invalidation; success/error one-shots live here, except the
  // release toast which the hook drives as a tracked operation (partial success).

  // Resolve a port_id target back to its picker label for the success toast.
  function targetLabel(portId: string): string {
    return (
      instances.find((t) => t.value === portId)?.label ??
      ports.find((t) => t.value === portId)?.label ??
      portId
    );
  }

  async function handleAllocate(values: AllocateValues) {
    // The allocated address is server-assigned and unknown at pending: the
    // name slot is omitted and trails a single ellipsis ("Allocating Floating
    // IP…"), then fills in on success ("Allocated Floating IP 203.0.113.55").
    const { result } = trackOperation<{ id: string; ip: string }>({
      title: opTitle("pending", { verb: VERBS.allocate, type: "floating-ips", awaitingName: true }),
      resource: { type: "floating-ips" },
      run: () => onAllocate(values),
      successTitle: (fip) => opTitle("success", { verb: VERBS.allocate, type: "floating-ips", name: fip.ip }),
      successDescription: (fip) => `${fip.ip} is ready to attach.`,
      // The success toast offers an "Associate now" deep-link that opens the
      // Associate dialog pre-targeted at the just-allocated FIP.
      successAction: (fip) => ({
        label: "Associate now",
        onClick: () => {
          setAssociateError(null);
          setAssociate({ fipId: fip.id, fipAddress: fip.ip });
        },
      }),
      errorTitle: opTitle("error", { verb: VERBS.allocate, type: "floating-ips" }),
      // Frame the VERBATIM Neutron fault in the create-error voice
      // (docs/UI-CONVENTIONS.md, "Notifications").
      errorMessage: (err) => createErrorBody("floating-ips", parseOpenStackError(err, "").message),
      dropCodeOnOverride: true,
    });
    await result.catch(() => {
      /* failure surfaces on the error toast; nothing to do here */
    });
  }

  async function handleAssociate(values: AssociateValues) {
    if (!associate) return;
    setAssociateError(null);
    try {
      await onAssociate(associate.fipId, values.target, values.fixedIp);
      const ip = associate.fipAddress;
      setAssociate(null);
      toast.success(
        opTitle("success", {
          verb: VERBS.associate,
          type: "floating-ips",
          name: ip,
          connector: "to",
          targetName: targetLabel(values.target),
        }),
        `${ip} attached to ${targetLabel(values.target)}.`,
      );
    } catch (err) {
      // Surface the Neutron 400/404 VERBATIM in the dialog's inline error region;
      // keep the dialog open so the operator can retry. Never swallowed.
      setAssociateError(parseOpenStackError(err, "The floating IP could not be associated.").message);
    }
  }

  async function handleDisassociate(fip: Pick<FloatingIpRow, "id" | "ip" | "assoc">) {
    try {
      await onDisassociate(fip.id);
      toast.success(
        opTitle("success", { verb: VERBS.disassociate, type: "floating-ips", name: fip.ip }),
        `${fip.ip} is now free and reserved for your project.`,
      );
    } catch (err) {
      toast.error(opTitle("error", { verb: VERBS.disassociate, type: "floating-ips", name: fip.ip }), parseOpenStackError(err, "").message);
    }
  }

  async function handleEdit(values: EditValues) {
    const target = edit;
    if (!target) return;
    try {
      await onEdit(target.id, values);
      toast.success(opTitle("success", { verb: VERBS.edit, type: "floating-ips", name: target.ip }), `${target.ip} saved.`);
    } catch (err) {
      toast.error(opTitle("error", { verb: VERBS.edit, type: "floating-ips", name: target.ip }), parseOpenStackError(err, "").message);
    }
  }

  async function handleRelease(targets: ReleaseTarget[]) {
    clearRef.current();
    // The actions hook drives the tracked toast (single / partial / all-failed).
    await onRelease(targets);
  }

  /* ------------------------------ columns ---------------------------------- */
  // Inject the QoS column (qos-fip present) after Description, and the Project
  // column (admin only) at the end.
  const allColumns = useMemo<ListColumn[]>(() => {
    const projectColumn: ListColumn = {
      key: "project",
      header: "Project",
      colClass: "optional",
      sortable: true,
      sortAccessor: (r) => r.project?.name ?? "",
      cell: (r) => (
        <span className="inline-flex min-w-0 flex-wrap items-center gap-[var(--space-2)]">
          <span className="text-[length:var(--fs-sm)] text-[var(--text-heading)]">{r.project?.name ?? "—"}</span>
          {r.project?.id ? <span className="font-mono text-[length:var(--fs-xs)] text-[var(--text-muted)]">{r.project.id}</span> : null}
        </span>
      ),
    };
    return assembleFloatingIpColumns(floatingIpsConfig.columns, qosColumn, projectColumn, { qosExt, admin });
  }, [qosExt, admin]);

  /* -------------------------------- config ---------------------------------- */
  // Built fresh every render (no memo): `config.useController` is invoked
  // unconditionally on every ResourceListClient render regardless of this
  // object's identity (see ResourceListClient.tsx), so memoizing here would
  // only risk the dialogs/menu closing over STALE state/props (e.g. a changed
  // `onAllocate`) without saving any real work.

  const listConfig: GenericResourceConfig<FloatingIpRow> = {
    ...floatingIpsConfig,
    columns: allColumns,
    headerActions: () => (
      <Button
        variant="primary"
        iconLeft={<PlusIcon size={18} strokeWidth={1.8} />}
        onClick={() => setAllocateOpen(true)}
      >
        {floatingIpsConfig.createLabel}
      </Button>
    ),
    renderEmpty: () => (
      <ListEmpty
        icon={<floatingIpsConfig.icon size={34} strokeWidth={1.6} aria-hidden="true" />}
        title={floatingIpsConfig.emptyTitle}
        message={floatingIpsConfig.emptyMessage}
        onClick={() => setAllocateOpen(true)}
        createLabel={floatingIpsConfig.createLabel}
      />
    ),
    useController: (deps) => ({
        renderSelectionBar: (selected, clear) => {
          clearRef.current = clear;
          const targets = Array.from(selected)
            .map((id) => deps.byId[id as string])
            .filter(Boolean);
          // Two lock reasons, both meaning "this row cannot be released":
          // it belongs to another project, or Neutron will refuse it with 409
          // FipInUseByPortForwarding. The copy below already covers both — it
          // counts locked rows rather than naming one cause.
          const elig = targets.filter(
            (t) => floatingIpEditGate(t, gateSession).editable && canRelease(t),
          );
          const m = targets.length;
          const disabled = elig.length === 0;
          const title =
            elig.length === 0
              ? "None of your selected floating IPs can be released"
              : elig.length < m
                ? `Releases ${elig.length} of ${m}. The rest are locked.`
                : `Release all ${m}`;
          return (
            <div className={styles.selBar}>
              <span className={styles.selCount}>{m} selected</span>
              <span className={styles.divider} />
              <ReasonTooltip reason={title}>
                <Button
                  variant="danger"
                  size="sm"
                  disabled={disabled}
                  iconLeft={<FipGlyph d={PATH.trash} size={15} sw={1.7} />}
                  onClick={
                    disabled
                      ? undefined
                      : () =>
                          setBulkRelease(
                            elig.map((t) => ({ id: t.id, ip: t.ip, port_id: t.port_id })),
                          )
                  }
                >
                  Release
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
          const ownership = floatingIpEditGate(r, gateSession);
          const items: DropdownItemSpec[] = [];
          // The SPLIT is `port_id`; the ENABLEMENT is isFree/canRelease. A
          // forwarding-only address holds no port, so it is still an Associate
          // row — just one Neutron will refuse until the forwardings are gone.
          if (!r.port_id) {
            // `isFree(r)` rather than `!r.forwardsPorts`: inside this branch the
            // two are the same value, and going through the exported predicate
            // keeps ONE definition of "may be associated" for the screen and
            // its tests to agree on.
            const free = isFree(r);
            const blocked = !ownership.editable || !free;
            items.push({
              label: "Associate",
              icon: <FipGlyph d={FIP_PATH.link} size={16} sw={1.7} />,
              disabled: blocked,
              hint: !ownership.editable
                ? LOCK_REASON_SHORT[ownership.lockReason ?? "not-owned"]
                : free
                  ? undefined
                  : MENU_HINT_SHORT["fip-forwards-ports"],
              onClick: blocked
                ? undefined
                : () => {
                    setAssociateError(null);
                    setAssociate({ fipId: r.id, fipAddress: r.ip });
                  },
            });
          } else {
            items.push({
              label: "Disassociate",
              // Disassociate reuses the Detach glyph — one `unplug` for Detach +
              // Disassociate.
              icon: <Glyph name="unplug" size={16} strokeWidth={1.7} />,
              disabled: !ownership.editable,
              hint: ownership.editable ? undefined : LOCK_REASON_SHORT[ownership.lockReason ?? "not-owned"],
              onClick: ownership.editable ? () => setDisassociate(r) : undefined,
            });
          }
          items.push({
            label: "Edit",
            icon: <FipGlyph d={PATH.pencil} size={16} sw={1.7} />,
            disabled: !ownership.editable,
            hint: ownership.editable ? undefined : LOCK_REASON_SHORT[ownership.lockReason ?? "not-owned"],
            onClick: ownership.editable ? () => setEdit(r) : undefined,
          });
          items.push({ divider: true });
          const releaseBlocked = !ownership.editable || !canRelease(r);
          items.push({
            label: "Release",
            icon: <FipGlyph d={PATH.trash} size={16} sw={1.7} />,
            danger: true,
            disabled: releaseBlocked,
            hint: !ownership.editable
              ? LOCK_REASON_SHORT[ownership.lockReason ?? "not-owned"]
              : canRelease(r)
                ? undefined
                : MENU_HINT_SHORT["fip-forwards-ports"],
            onClick: releaseBlocked ? undefined : () => setRelease(r),
          });
          return <Dropdown align="right" width={200} items={items} />;
        },
        renderDialogs: () => (
          <>
            <AllocateFloatingIpDialog
              open={allocateOpen}
              onClose={() => setAllocateOpen(false)}
              externalNetworks={extNet.names}
              onAllocate={handleAllocate}
            />

            <AssociateFloatingIpDialog
              open={associate != null}
              onClose={() => {
                setAssociate(null);
                setAssociateError(null);
              }}
              fipAddress={associate?.fipAddress ?? null}
              instances={instances}
              ports={ports}
              submitError={associateError}
              onAssociate={handleAssociate}
            />

            <ConfirmDialog
              open={disassociate != null}
              onOpenChange={(o) => {
                if (!o) setDisassociate(null);
              }}
              tone="neutral"
              verb={VERBS.disassociate}
              resourceType="floating-ips"
              targets={disassociate ? [{ id: disassociate.id, name: disassociate.ip }] : []}
              consequence={
                disassociate
                  ? `Detaches ${disassociate.ip} from ${disassociate.assoc ? disassociate.assoc.name : "its target"} but keeps it reserved for your project. You can associate it again later.`
                  : undefined
              }
              onConfirm={() => disassociate && handleDisassociate(disassociate)}
            />

            <EditFloatingIpDialog
              open={edit != null}
              onClose={() => setEdit(null)}
              fip={edit}
              qosPolicies={qos.names}
              qosExt={qosExt}
              onSave={handleEdit}
            />

            <ConfirmDialog
              open={release != null}
              onOpenChange={(o) => {
                if (!o) setRelease(null);
              }}
              tone="destructive"
              verb={VERBS.release}
              resourceType="floating-ips"
              targets={release ? [{ id: release.id, name: release.ip }] : []}
              gate
              consequence={
                release
                  ? `Releasing returns ${release.ip} to the public pool, and you can’t get this exact address back. This action cannot be undone.`
                  : undefined
              }
              onConfirm={() => release && handleRelease([release])}
            />

            <ConfirmDialog
              open={bulkRelease != null}
              onOpenChange={(o) => {
                if (!o) setBulkRelease(null);
              }}
              tone="destructive"
              verb={VERBS.release}
              resourceType="floating-ips"
              targets={(bulkRelease ?? []).map((t) => ({ id: t.id, name: t.ip }))}
              gate
              consequence={
                bulkRelease && countStillAttached(bulkRelease) > 0
                  ? "The floating IP is still attached. Releasing detaches and frees it in one step. Released addresses may be reassigned to other resources. This action cannot be undone."
                  : "Released addresses may be reassigned to other resources. This action cannot be undone."
              }
              consequenceTone={
                bulkRelease && countStillAttached(bulkRelease) > 0 ? "warning" : "info"
              }
              onConfirm={() => bulkRelease && handleRelease(bulkRelease)}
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
