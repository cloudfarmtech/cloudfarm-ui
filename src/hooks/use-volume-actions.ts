"use client";

/**
 * use-volume-actions.ts — maps each Volume action dialog submit to its
 * Cinder / Nova call, with the eligibility/state-gating from `volume-actions.tsx`.
 *
 * Transport: writes go DIRECT to the OpenStack services
 * via the proxy + X-Auth-Token — Cinder for volume operations, NOVA for
 * attach/detach (cross-service: `POST/DELETE /servers/{id}/os-volume_attachments`).
 * skyline `/api/v1/*` is read-only and is NOT used for any of these writes.
 *
 * Settle model (mirrors use-bulk-server-actions): these are mostly fire-and-poll
 * 202s. The submit issues the call, then the caller invalidates the list/detail
 * queries; the always-on TRANSITION POLL in `use-volumes` / `use-volume-detail`
 * (5 s while a volume is in a spinner status) reconciles the row(s) to backend
 * truth. No per-action poll loop is duplicated here.
 *
 * Honest wiring: actions with NO live endpoint are never faked. `clone` is a
 * navigation (handled by the component → /volumes/new?clone=…), not a mutation,
 * so it is rejected here if submitted. Every real call surfaces its Cinder/Nova
 * error verbatim-enough for the toast; nothing reports a fake success.
 */

import { useCallback, useMemo } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { ApiError } from "@/lib/api";
import * as cinder from "@/lib/openstack/cinder";
import * as glance from "@/lib/openstack/glance";
import * as nova from "@/lib/openstack/nova";
import { useScope } from "@/hooks/use-overview";
import {
  opTitle,
  pollUntilReady,
  propertyTitle,
  useTrackedMutation,
  VERBS,
  type OpState,
  type UseTrackedMutationResult,
} from "@/lib/notifications";
import {
  latestAvailableSnapshot,
  type DialogLiveOptions,
  type VolumeActionKey,
  type VolumeFacts,
} from "@/app/[type]/_components/volume-actions";
import { fetchServerDirectory } from "@/lib/server-directory";
import { qk } from "@/lib/query-keys";

/**
 * Dialog field values, as collected by `VolumeActionDialog` — one scalar per
 * field key.
 */
export type VolumeActionValues = Record<
  string,
  string | number | boolean | undefined
>;

export interface VolumeActionInput {
  key: VolumeActionKey;
  volumeId: string;
  facts: VolumeFacts;
  values: VolumeActionValues;
}

/** Result of a transfer create — the one-time id + auth key shown once. */
export interface TransferResult {
  transferId: string;
  authKey: string;
}

/**
 * The kind of CHILD resource a create-style volume action produces, polled to a
 * real terminal state instead of polling the source volume back to `settled`.
 */
export type ChildKind = "snapshot" | "backup" | "image";

/** A just-created child resource to poll (snapshot/backup → Cinder, image → Glance). */
export interface ChildPoll {
  kind: ChildKind;
  id: string;
}

/**
 * What `submitVolumeAction` returns for the create-style actions: the id of the
 * child resource the tracked poll should follow to a true terminal state. Absent
 * for every other action (those fall back to the volume `pollSpecFor` path).
 */
export interface ChildPollResult {
  childPoll: ChildPoll;
}

/** Everything `submitVolumeAction` can resolve to. */
export type VolumeSubmitResult = TransferResult | ChildPollResult | void;

const str = (v: unknown): string => (v == null ? "" : String(v)).trim();
const bool = (v: unknown): boolean => v === true || v === "true";

/**
 * Pure action→call mapping (exported for unit tests). Resolves the right
 * Cinder/Nova call for `input`. Returns a `TransferResult` for `transfer`,
 * otherwise void. Throws on an action with no live endpoint.
 */
export async function submitVolumeAction(
  input: VolumeActionInput,
): Promise<VolumeSubmitResult> {
  const { key, volumeId, facts, values } = input;

  switch (key) {
    case "edit":
      await cinder.updateVolume(volumeId, {
        name: str(values.name),
        description: str(values.desc),
      });
      return;

    case "snapshot": {
      // Surface the created snapshot id so the tracked op polls the CHILD
      // snapshot to `available` (truthful "created"), not the source volume.
      const { snapshot } = await cinder.createSnapshot({
        snapshot: {
          volume_id: volumeId,
          name: str(values.name) || undefined,
          description: str(values.desc) || undefined,
          force: bool(values.force),
        },
      });
      return { childPoll: { kind: "snapshot", id: snapshot.id } };
    }

    case "backup": {
      const { backup } = await cinder.createBackup({
        backup: {
          volume_id: volumeId,
          name: str(values.name) || undefined,
          description: str(values.desc) || undefined,
          incremental: str(values.backupType) === "Incremental",
          force: bool(values.force),
        },
      });
      return { childPoll: { kind: "backup", id: backup.id } };
    }

    case "image": {
      // The os-volume_upload_image envelope carries the new Glance image id; poll
      // it to `active` so "Image created" is truthful.
      const res = await cinder.uploadToImage(volumeId, {
        image_name: str(values.imageName),
        disk_format: str(values.disk) || undefined,
        container_format: str(values.container) || undefined,
        force: bool(values.force),
      });
      return {
        childPoll: { kind: "image", id: res["os-volume_upload_image"].image_id },
      };
    }

    case "extend": {
      const newSize = Number(values.size);
      if (!Number.isFinite(newSize) || newSize <= facts.size) {
        throw new Error(
          `New size must be greater than the current ${facts.size} GiB.`,
        );
      }
      await cinder.extend(volumeId, newSize);
      return;
    }

    case "retype":
      await cinder.retype(
        volumeId,
        str(values.vtype),
        str(values.policy) === "on-demand" ? "on-demand" : "never",
      );
      return;

    case "bootable":
      // Confirm dialog toggles the current flag.
      await cinder.setBootable(volumeId, !facts.bootable);
      return;

    case "revert": {
      // Confirm-only dialog ("revert to most recent snapshot") — resolve the
      // newest available snapshot for this volume and revert to it. No snapshot
      // → honest error (never a fake success). Belt-and-braces size preflight:
      // Cinder's revert (mv 3.40+) requires
      // `snapshot.size === volume.size` and 400s otherwise (e.g. the volume was
      // extended after the snapshot was taken). The UI-level gate
      // (`volume-action-gating.tsx`) already disables the detail screen's
      // Revert menu item before this ever fires; this is the last-resort guard
      // for the actual submit so a known-fail request is never sent.
      const { snapshots } = await cinder.listSnapshots(volumeId);
      const latest = latestAvailableSnapshot(snapshots);
      if (!latest) {
        throw new Error("This volume has no available snapshot to revert to.");
      }
      if (latest.size !== facts.size) {
        throw new Error(
          `The latest snapshot is ${latest.size} GiB but the volume is now ${facts.size} GiB — sizes must match to revert.`,
        );
      }
      await cinder.revertToSnapshot(volumeId, latest.id);
      return;
    }

    case "attach": {
      // CROSS-SERVICE — Nova. `instance` is the target server id.
      const serverId = str(values.instance);
      if (!serverId) throw new Error("Choose an instance to attach to.");
      await nova.attachVolume(serverId, volumeId, str(values.device) || undefined);
      return;
    }

    case "detach": {
      // CROSS-SERVICE — Nova. Detach the volume's attachment(s); the confirm
      // dialog carries no picker, so this detaches every attachment found.
      const chosen = str(values.attachment);
      const targets = chosen
        ? [chosen]
        : (facts.attachments ?? []).map((a) => a.server_id).filter(Boolean);
      if (targets.length === 0) {
        throw new Error("This volume is not attached to any instance.");
      }
      for (const serverId of targets) {
        await nova.detachVolume(serverId, volumeId);
      }
      return;
    }

    case "transfer": {
      const res = await cinder.createVolumeTransfer({
        transfer: { volume_id: volumeId, name: str(values.name) || undefined },
      });
      return { transferId: res.transfer.id, authKey: res.transfer.auth_key };
    }

    case "cancel-transfer": {
      // Cancel the pending transfer, returning the volume from
      // `awaiting-transfer` to `available`. The transfer id is carried on the
      // confirm's `values` (the detail screen resolves it from the pending
      // transfer it already loaded). A DELETE fault (404 already accepted /
      // gone, 403 policy) propagates verbatim to the tracked toast.
      const transferId = str(values.transferId);
      if (!transferId) throw new Error("No pending transfer to cancel.");
      await cinder.deleteVolumeTransfer(transferId);
      return;
    }

    case "delete":
      await cinder.deleteVolume(volumeId, bool(values.__cascade));
      return;

    // Admin actions (only reachable in the detail page admin mode).
    case "resetstatus":
      await cinder.resetStatus(volumeId, str(values.status) || "available");
      return;

    case "migrate":
      await cinder.migrateVolume(volumeId, str(values.host));
      return;

    case "forcedelete":
      await cinder.forceDelete(volumeId);
      return;

    case "clone":
      // Not a mutation — the component routes clone to /volumes/new?clone=…
      throw new Error("Clone is handled by the create flow, not a direct action.");

    default:
      throw new Error("This action isn't available.");
  }
}

/* ---------------------------------- hook ---------------------------------- */

export interface UseVolumeActionsResult {
  /** Submit a dialog action live. Resolves (TransferResult for transfer) or throws. */
  submit: (input: VolumeActionInput) => Promise<VolumeSubmitResult>;
  /** True while a submit is in flight (drives the dialog's disabled/busy state). */
  isPending: boolean;
}

/**
 * Wires the volume action dialogs to live calls and reconciles the cache on
 * success (invalidates the list + detail query trees so the transition-poll
 * picks the row(s) up and settles them).
 */
export function useVolumeActions(): UseVolumeActionsResult {
  const queryClient = useQueryClient();

  const mutation = useMutation({
    mutationFn: (input: VolumeActionInput) => submitVolumeAction(input),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: qk.volumes.lists });
      void queryClient.invalidateQueries({ queryKey: qk.volumeDetail.all });
    },
  });

  const submit = useCallback(
    (input: VolumeActionInput) => mutation.mutateAsync(input),
    [mutation],
  );

  return { submit, isPending: mutation.isPending };
}

/* -------------------------- tracked volume actions ------------------------ */

/**
 * What "ready" means for a tracked action, expressed against a Cinder
 * `GET /volumes/{id}` read. `pollUntilReady` polls until the predicate holds (or
 * a terminal `error_*` status / timeout). `gone` resolves on a 404.
 */
export type VolumePollSpec =
  | { kind: "available" }
  // `settled` = available OR in-use. Actions that return the volume to its PRIOR
  // status (retype/revert/backup/image/migrate, and extend) settle to in-use for
  // an attached volume, never `available`.
  | { kind: "settled" }
  | { kind: "settledSize"; minSize: number }
  // Retype: settling is NOT enough. Cinder answers `os-retype` with 202 and
  // runs the volume through `retyping` → `available` even when the type change
  // is silently rolled back, leaving the ORIGINAL type in place with no fault
  // on the API. Polling for status alone therefore reports a no-op as success.
  //
  // Cinder has two independent rollback paths, both silent, for a retype that
  // needs the data moved:
  //   · `migration_policy: never`  → rolled back, ALWAYS. This gate is checked
  //     first, and snapshots are not consulted at all.
  //   · `migration_policy: on-demand` + ≥1 snapshot → rolled back.
  // `policy` and `hasSnapshots` ride along so the failure can name whichever
  // one actually applies instead of guessing.
  //
  // `migration_status` is NOT usable as a signal here: this code path never
  // touches it, so a volume that was genuinely migrated earlier keeps a stale
  // `success` that would read as confirmation of an operation that was rolled
  // back. The requested type is the only trustworthy evidence.
  | {
      kind: "settledType";
      volumeType: string;
      policy?: string;
      hasSnapshots?: boolean;
    }
  | { kind: "inUse" }
  | { kind: "gone" };

interface TrackDesc {
  pending: (name: string) => string;
  success: (name: string) => string;
  /** Error-state title (the grammar's "Failed to <base verb> …" form). */
  failure: (name: string) => string;
  /** Readiness poll for the processing phase; `null` resolves on the 202 accept. */
  poll: (input: VolumeActionInput) => VolumePollSpec | null;
}

/**
 * Single-volume title for one action verb, across all three lifecycle states,
 * built from the centralised grammar (`opTitle`):
 *   "Detaching Volume {n}" / "Detached Volume {n}" / "Failed to detach Volume {n}".
 */
const volTitle =
  (verb: typeof VERBS[keyof typeof VERBS]) =>
  (state: OpState) =>
  (name: string): string =>
    opTitle(state, { verb, type: "volumes", name });

/**
 * "Derive a child OF this volume" title (snapshot / backup / image):
 *   "Creating Backup of Volume {n}" / "Created …" / "Failed to create …".
 */
const deriveTitle =
  (childType: string) =>
  (state: OpState) =>
  (name: string): string =>
    opTitle(state, {
      verb: VERBS.create,
      type: childType,
      connector: "of",
      targetType: "volumes",
      targetName: name,
    });

/**
 * Property-edit title ("Changing Type on Volume {n}" / "Changed …" /
 * "Failed to change Type on Volume {n}").
 */
const propTitle =
  (verb: typeof VERBS[keyof typeof VERBS], property: string) =>
  (state: OpState) =>
  (name: string): string =>
    propertyTitle(state, { verb, property, type: "volumes", name });

/**
 * Expand a `(state) => (name) => string` title builder into the three
 * lifecycle-state title functions a `TrackDesc` carries.
 */
const trackTitles = (
  title: (state: OpState) => (name: string) => string,
): Pick<TrackDesc, "pending" | "success" | "failure"> => ({
  pending: title("pending"),
  success: title("success"),
  failure: title("error"),
});

/**
 * The async / transitioning volume actions get the full pending → processing →
 * terminal lifecycle. Instant ones (edit, bootable, resetstatus) and the
 * secret-revealing `transfer` are intentionally absent — they keep the dialog's
 * one-shot toast.
 */
const VOL_TRACK: Partial<Record<VolumeActionKey, TrackDesc>> = {
  // detach fully detaches → `available`. (Safer than attachments==[], which can
  // read empty mid-`detaching`.)
  detach: { ...trackTitles(volTitle(VERBS.detach)), poll: () => ({ kind: "available" }) },
  attach: { ...trackTitles(volTitle(VERBS.attach)), poll: () => ({ kind: "inUse" }) },
  // extend/retype/migrate/revert return to the PRIOR status → `settled`
  // (available for a free volume, in-use for an attached one).
  extend: {
    ...trackTitles(volTitle(VERBS.extend)),
    poll: (i) => ({ kind: "settledSize", minSize: Number(i.values.size) || 0 }),
  },
  // retype is a property edit on the volume's Type → "Changing Type on Volume {n}".
  // Polls for the REQUESTED TYPE, not merely a settled status — see `settledType`.
  retype: {
    ...trackTitles(propTitle(VERBS.change, "Type")),
    poll: (i) => ({
      kind: "settledType",
      volumeType: String(i.values.vtype ?? ""),
      policy: String(i.values.policy ?? ""),
      hasSnapshots: i.facts.hasSnapshots,
    }),
  },
  // revert returns the volume to its most-recent snapshot → "Reverting Volume {n}".
  revert: { ...trackTitles(volTitle(VERBS.revert)), poll: () => ({ kind: "settled" }) },
  // backup / image / snapshot poll the CHILD resource to a real terminal state,
  // so their VOLUME-side spec is null — the child id surfaced by
  // `submitVolumeAction` drives `pollUntilReady` instead.
  // Copy derives the child OF the volume ("Creating Backup of Volume {n}").
  backup: { ...trackTitles(deriveTitle("backups")), poll: () => null },
  image: { ...trackTitles(deriveTitle("images")), poll: () => null },
  snapshot: { ...trackTitles(deriveTitle("volume-snapshots")), poll: () => null },
  migrate: { ...trackTitles(volTitle(VERBS.migrate)), poll: () => ({ kind: "settled" }) },
  // cancel returns the volume from `awaiting-transfer` → available.
  // "Cancelling Transfer of Volume {n}" (derive-style grammar, connector "of").
  "cancel-transfer": {
    ...trackTitles(
      (state) => (name) =>
        opTitle(state, {
          verb: VERBS.cancel,
          type: "volume-transfers",
          connector: "of",
          targetType: "volumes",
          targetName: name,
        }),
    ),
    poll: () => ({ kind: "available" }),
  },
  delete: { ...trackTitles(volTitle(VERBS.delete)), poll: () => ({ kind: "gone" }) },
  forcedelete: { ...trackTitles(volTitle(VERBS.forceDelete)), poll: () => ({ kind: "gone" }) },
};

/** Does this action get the tracked pending → processing → terminal lifecycle? */
export function isTracked(key: VolumeActionKey): boolean {
  return key in VOL_TRACK;
}

/** Lifecycle copy (pending + success + failure titles, grammar-built) or null. */
export function volumeActionMessages(
  key: VolumeActionKey,
  name: string,
): { pending: string; success: string; failure: string } | null {
  const d = VOL_TRACK[key];
  return d
    ? { pending: d.pending(name), success: d.success(name), failure: d.failure(name) }
    : null;
}

/** The readiness spec for an action, or null when it resolves on accept. */
export function pollSpecFor(input: VolumeActionInput): VolumePollSpec | null {
  return VOL_TRACK[input.key]?.poll(input) ?? null;
}

/** Has the volume reached the action's ready state on this read? */
export function isVolumeReady(spec: VolumePollSpec, volume: cinder.Volume): boolean {
  const settled = volume.status === "available" || volume.status === "in-use";
  switch (spec.kind) {
    case "available":
      return volume.status === "available";
    case "inUse":
      return volume.status === "in-use";
    case "settled":
      return settled;
    case "settledSize":
      return settled && volume.size >= spec.minSize;
    case "settledType":
      return settled && volume.volume_type === spec.volumeType;
    case "gone":
      return false; // a successful read means it is not gone yet
  }
}

/**
 * A spec-specific terminal failure: the operation SETTLED without taking
 * effect. Only `settledType` has one — see the spec's note.
 *
 * `sawProgress` (the poller observed a non-settled status at least once) is the
 * guard against the obvious false positive: Cinder has not necessarily flipped
 * the volume to `retyping` by the time of the first read, and a still-original
 * type on that read means "not started", not "failed". Once the volume has left
 * the settled states and come back, an unchanged type IS the final answer.
 */
export function specFault(
  spec: VolumePollSpec,
  volume: cinder.Volume,
  sawProgress: boolean,
): string | false {
  if (spec.kind !== "settledType") return false;
  const settled = volume.status === "available" || volume.status === "in-use";
  if (!settled || !sawProgress || volume.volume_type === spec.volumeType) return false;

  const lede = `Cinder accepted the change but the volume is still on type “${volume.volume_type}”.`;
  // Name the gate that actually rejected it. `never` is checked FIRST and
  // ignores snapshots, so it wins when both conditions are present — saying
  // "delete the snapshots" there would send the operator to do work that
  // changes nothing.
  if (spec.policy === "never") {
    return `${lede} Changing to this type has to move the data, and Migration policy was set to Never. Try again with On demand.`;
  }
  if (spec.hasSnapshots) {
    return `${lede} Changing to this type has to move the data, which Cinder cannot do while the volume has snapshots. Delete them and try again.`;
  }
  // Rolled back for a reason this client cannot see. Say only what is certain.
  return `${lede} The change was rolled back without a reason. Check the volume's type before relying on it.`;
}

/** A settled-bad Cinder status (`error` / `error_*`) → the surfaced fault. */
export function volumeFault(volume: cinder.Volume): string | false {
  const s = volume.status;
  return s === "error" || s.startsWith("error_")
    ? `The volume entered an error state (${s}).`
    : false;
}

/* --------------------------- child-resource poll -------------------------- */

/**
 * Ready state per child kind, against a single-resource read:
 *  - snapshot → Cinder `available`
 *  - backup   → Cinder `available`
 *  - image    → Glance `active`
 * Pure (status-only) so it is unit-testable without the live client.
 */
export function isChildReady(kind: ChildKind, resource: { status: string }): boolean {
  switch (kind) {
    case "snapshot":
    case "backup":
      return resource.status === "available";
    case "image":
      return resource.status === "active";
  }
}

/**
 * Terminal-FAILURE status per child kind → the surfaced fault (or false to keep
 * polling). snapshot: `error` / `error_deleting`; backup: `error`; image (Glance):
 * `killed` / `deleted`.
 */
export function childFault(kind: ChildKind, resource: { status: string }): string | false {
  const s = resource.status;
  switch (kind) {
    case "snapshot":
      return s === "error" || s === "error_deleting"
        ? `The snapshot entered an error state (${s}).`
        : false;
    case "backup":
      return s === "error"
        ? `The backup entered an error state (${s}).`
        : false;
    case "image":
      return s === "killed" || s === "deleted"
        ? `The image entered an error state (${s}).`
        : false;
  }
}

const VOLUME_ACTION_TIMEOUT_MS = 10 * 60_000;

/**
 * Poll a just-created child resource (snapshot/backup → Cinder, image → Glance)
 * to its real terminal state, using the shared `pollUntilReady` engine.
 */
function pollChildUntilReady(child: ChildPoll): Promise<void> {
  switch (child.kind) {
    case "snapshot":
      return pollUntilReady({
        fetch: () => cinder.getSnapshot(child.id),
        isReady: ({ snapshot }) => isChildReady("snapshot", snapshot),
        isTerminalFailure: ({ snapshot }) => childFault("snapshot", snapshot),
        timeoutMs: VOLUME_ACTION_TIMEOUT_MS,
      });
    case "backup":
      return pollUntilReady({
        fetch: () => cinder.getBackup(child.id),
        isReady: ({ backup }) => isChildReady("backup", backup),
        isTerminalFailure: ({ backup }) => childFault("backup", backup),
        timeoutMs: VOLUME_ACTION_TIMEOUT_MS,
      });
    case "image":
      return pollUntilReady({
        fetch: () => glance.getImage(child.id),
        isReady: (image) => isChildReady("image", image),
        isTerminalFailure: (image) => childFault("image", image),
        timeoutMs: VOLUME_ACTION_TIMEOUT_MS,
      });
  }
}

// Blank name → omit the name slot rather than invent the word "volume".
const volName = (i: VolumeActionInput): string => i.facts.name?.trim() || "";

/**
 * The single tracked entry point for every async volume action. One toast per
 * action: pending (e.g. "Detaching vol-014") → processing (poll Cinder for the
 * real ready state) → success | error, with Retry. Delete is folded in (poll =
 * gone). Non-tracked keys never reach here — the view routes them to `submit`.
 */
export function useTrackedVolumeAction(): UseTrackedMutationResult<
  VolumeSubmitResult,
  VolumeActionInput
> {
  // Scoped so a terminal success also invalidates the sidebar/Overview volume
  // COUNT query (`useVolumesQuery` in use-overview.ts), which reads a
  // different query root (`qk.overview.sub("volumes", …)`) than the volumes
  // LIST page. Without this the count can lag after any tracked action
  // changes the fleet (most visibly: delete).
  const { projectId, region } = useScope();
  return useTrackedMutation<VolumeSubmitResult, VolumeActionInput>({
    mutationFn: (input) => submitVolumeAction(input),
    messages: {
      pending: (i) => volumeActionMessages(i.key, volName(i))?.pending ?? `Working on ${volName(i)}`,
      success: (_data, i) => volumeActionMessages(i.key, volName(i))?.success ?? "Done",
      failure: (_err, i) =>
        volumeActionMessages(i.key, volName(i))?.failure ?? "Failed to complete the action",
    },
    resource: (i) => ({ type: "volume", id: i.volumeId, name: i.facts.name }),
    pollUntilReady: (data, i) => {
      // Create-style actions surface a child id → poll the CHILD to a real
      // terminal state (truthful "created"). Everything else polls the volume.
      if (data && typeof data === "object" && "childPoll" in data) {
        return pollChildUntilReady(data.childPoll);
      }
      const spec = pollSpecFor(i);
      if (!spec) return Promise.resolve();
      // Has this poll seen the volume mid-operation? `specFault` needs it to
      // tell "the retype has not started yet" from "the retype came back and
      // changed nothing".
      let sawProgress = false;
      return pollUntilReady({
        fetch: () => cinder.getVolume(i.volumeId),
        isReady: ({ volume }) => isVolumeReady(spec, volume),
        isGoneSuccess:
          spec.kind === "gone"
            ? (err) => err instanceof ApiError && err.status === 404
            : undefined,
        isTerminalFailure: ({ volume }) => {
          if (volume.status !== "available" && volume.status !== "in-use") sawProgress = true;
          return volumeFault(volume) || specFault(spec, volume, sawProgress);
        },
        timeoutMs: VOLUME_ACTION_TIMEOUT_MS,
      });
    },
    invalidateKeys: [
      qk.volumes.lists,
      qk.volumeDetail.all,
      qk.overview.sub("volumes", projectId, region),
      // The "snapshot" action creates a snapshot from here (the Volumes list/
      // detail Actions menu), not just from the /volume-snapshots page — keep
      // that page's list AND the Volume-create "From snapshot" picker (which
      // caches this same data under a separate key with its own staleTime) in
      // sync, or a freshly created snapshot stays invisible in both.
      qk.snapshots.lists,
      qk.volumePicker.all,
      // An instance's Volumes section renders the same volumes under its own
      // query root, and a volume action taken FROM that section (Resize) has to
      // settle the row it was taken on.
      qk.serverDetail.all,
    ],
    retry: true,
  });
}

/**
 * What a routed action submit resolves to (transfer secrets, or "tracked").
 * Note: `ChildPollResult` never surfaces here — it is internal to the tracked
 * mutation (the dialog only ever sees the transfer secret or `{ tracked: true }`).
 */
export type VolumeActionOutcome = TransferResult | { tracked: true } | void;

/**
 * The single routing hook every Volume surface (list + detail) uses for its
 * action-dialog submit. Async actions run as a tracked operation (global toast,
 * pending → processing → terminal) and return `{ tracked: true }` so the dialog
 * closes without its own one-shot; instant / secret-revealing actions fall
 * through to `submit` (one-shot toast / transfer reveal). Wire it as the
 * dialog's `onAction`.
 *
 * `onDeleteSettled` — Cinder `DELETE /volumes/{id}` is a
 * 202-accepted async op; `useTrackedVolumeAction`'s `pollUntilReady` already
 * polls the volume to a real 404 ("gone") before its mutation settles, so
 * `tracked.mutateAsync(input)` resolving IS the true terminal-success signal
 * — no second poll is invented here. Fired ONLY on that resolution for
 * `delete` / `forcedelete` (both poll `{ kind: "gone" }` — the admin
 * force-delete path has the same dead-page problem). The
 * detail client wires this to `router.push("/volumes")` so the operator is
 * never stranded on a dead `/volumes/{id}` render; the list surface passes
 * nothing (it's already on `/volumes`). A REJECTED delete never fires the
 * callback — the tracked error toast already surfaced the Cinder fault
 * verbatim, and the operator stays on the page (mirrors
 * use-k8s-detail-actions.ts / use-port-detail-actions.ts).
 */
export function useVolumeActionRouter(
  onDeleteSettled?: () => void,
): (input: VolumeActionInput) => Promise<VolumeActionOutcome> {
  const { submit } = useVolumeActions();
  const tracked = useTrackedVolumeAction();
  return useCallback(
    (input: VolumeActionInput): Promise<VolumeActionOutcome> => {
      if (isTracked(input.key)) {
        const settled = tracked.mutateAsync(input);
        if (input.key === "delete" || input.key === "forcedelete") {
          void settled.then(() => onDeleteSettled?.()).catch(() => {
            // Rejected — stay put; the tracked toast already surfaced the fault.
          });
        } else {
          void settled.catch(() => {
            // Every other tracked action's failure is already surfaced on its
            // own toast; only avoiding an unhandled-rejection warning here.
          });
        }
        return Promise.resolve({ tracked: true });
      }
      // Non-tracked keys (edit/bootable/resetstatus/transfer) only ever
      // resolve to a TransferResult or void — never a ChildPollResult — so this
      // narrowing of `submit`'s broader return type is sound.
      return submit(input) as Promise<VolumeActionOutcome>;
    },
    [submit, tracked, onDeleteSettled],
  );
}

/**
 * Live option lists for the picker-bearing action dialogs (attach instances,
 * retype volume types). Fed into `dialogConfig(..., live)` so those dialogs write
 * real ids/types. Best-effort: an empty list degrades the select to no options
 * (the dialog's required-field gate then blocks submit — honest, never faked).
 */
export function useActionDialogOptions(): DialogLiveOptions {
  const { projectId, region } = useScope();
  const queryClient = useQueryClient();
  const STALE = 5 * 60_000;

  const servers = useQuery({
    queryKey: qk.volumeActionOpts("servers", projectId, region),
    queryFn: () => fetchServerDirectory(queryClient, { projectId, region }),
    enabled: projectId != null,
    staleTime: STALE,
  });
  const types = useQuery({
    queryKey: qk.volumeActionOpts("types", projectId, region),
    queryFn: () => cinder.listVolumeTypes(),
    enabled: projectId != null,
    staleTime: STALE,
  });

  return useMemo<DialogLiveOptions>(
    () => ({
      instances: (servers.data?.servers ?? []).map((s) => ({
        value: s.id,
        label: s.name?.trim() || s.id,
      })),
      volumeTypes: (types.data?.volume_types ?? []).map((t) => t.name),
    }),
    [servers.data, types.data],
  );
}

/* --------------------------- pending transfer read ------------------------ */

/** The Pending-transfer section's own read state (separate from the detail
 *  screen's per-section `sectionStates` map — this is a distinct query). */
export interface UseVolumeTransferResult {
  /** The single pending transfer for this volume, or null once resolved/empty. */
  transfer: cinder.Transfer | null;
  state: "loading" | "error" | "ready";
  /** Refetch the transfer list (wired to the section's Retry). */
  refetch: () => void;
}

/**
 * Read the volume's pending transfer for the detail screen's
 * Pending-transfer section. `GET /volume-transfers/detail` carries no
 * server-side `volume_id` filter, so we match `volume_id === volumeId`
 * client-side (expect at most one). Gated on `awaiting-transfer` so it never
 * fires for a volume that has no transfer pending (the section isn't shown
 * otherwise). A list-read failure drives the section's friendly retry slot —
 * NOT a raw service+code (CONTRIBUTING.md, "Required states"); the cancel MUTATION error is what
 * surfaces verbatim, via the tracked toast.
 */
export function useVolumeTransfer(
  volumeId: string,
  status: string,
): UseVolumeTransferResult {
  const { projectId, region } = useScope();
  const awaiting = status === "awaiting-transfer";
  const q = useQuery({
    queryKey: qk.volumeTransfer(projectId, region, volumeId),
    queryFn: () => cinder.listVolumeTransfers(),
    enabled: projectId != null && awaiting && volumeId !== "",
    staleTime: 0,
  });

  const transfer = useMemo<cinder.Transfer | null>(
    () => (q.data?.transfers ?? []).find((t) => t.volume_id === volumeId) ?? null,
    [q.data, volumeId],
  );

  const state: "loading" | "error" | "ready" = q.isError
    ? "error"
    : q.isPending && awaiting
      ? "loading"
      : "ready";

  return { transfer, state, refetch: () => void q.refetch() };
}
