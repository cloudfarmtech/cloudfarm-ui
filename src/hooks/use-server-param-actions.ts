"use client";

/**
 * use-server-param-actions.ts — the loop for the PARAMETER-collecting
 * instance actions on `/servers/[id]` (snapshot, resize, confirm/revert resize,
 * rescue, rebuild, attach interface/volume/floating-IP, manage security
 * groups, modify tags, console output).
 *
 * It extends the optimistic → poll → settle pattern of `use-server-actions.ts`
 * (which only handles the parameter-LESS lifecycle actions) and reuses its
 * exported `pollUntil` / `Terminal` primitives, so the two hooks settle on the
 * same Nova-truth read.
 *
 * Two execution classes:
 *
 *   TRANSITION class — resize / confirm-resize / revert-resize / rescue /
 *     unrescue / rebuild. These flip the instance through a transient status, so
 *     they set `pending` (a busy label) to drive the optimistic "transitioning"
 *     badge, then POLL `getServer` to the per-action terminal status before
 *     invalidating the detail tree.
 *
 *   DATA class — snapshot / attach-* / manage-SG / modify-tags. These return
 *     200/202 and do NOT meaningfully transition the instance, so they DON'T
 *     poll-as-202: they fire and invalidate the affected queries. (Snapshot
 *     sets a Nova task_state, which the detail query's own refetchInterval
 *     reflects as a live "transitioning" badge with no need to force the
 *     optimistic flag here.)
 *
 * Console output is a read (POST os-getConsoleOutput → 200 {output}); it is
 * exposed as a plain async fetcher the Console panel calls on demand.
 *
 * Secrets (snapshot metadata) are NEVER logged — only the verb surfaces in
 * toasts. Rescue is the one case where a secret comes BACK from Nova (it
 * always generates the rescue password; the UI never sends one): it is held
 * in `rescuePassword` for the one-time reveal and never reaches a toast or a
 * log.
 */

import { useCallback, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useMutation, useQueryClient } from "@tanstack/react-query";

import { ApiError } from "@/lib/api";
import * as nova from "@/lib/openstack/nova";
import * as neutron from "@/lib/openstack/neutron";
import * as glance from "@/lib/openstack/glance";
import {
  deleteInstanceSnapshotCompound,
  parseBackingSnapshotIds,
} from "@/lib/openstack/instance-snapshot";
import { parseOpenStackError } from "@/lib/openstack/errors";
import { pollUntil, type Terminal } from "@/hooks/use-server-actions";
import {
  useOperationsStore,
  settleOperation,
  VERBS,
  opTitle,
  propertyTitle,
  stateReportTitle,
  propertyStateReportTitle,
  pollUntilReady,
  type Verb,
  type Connector,
  type Operation,
} from "@/lib/notifications";
import { qk } from "@/lib/query-keys";

/* ─── tracked-toast copy ─────────────────────────────────────────────────────
 * Each parameter action drives ONE global tracked toast (pending → processing →
 * success | error), mirroring the lifecycle actions and the volume actions.
 *
 * Resize settles at VERIFY_RESIZE — it is NOT "resized". Its success
 * copy reads "ready to confirm"; the actual Confirm/Revert live on the detail
 * page (the action-required bar), themselves tracked (→ ACTIVE/SHUTOFF).
 *
 * snapshot is worded "started", not "created": `nova.createImage` returns 202
 * with the new Glance image id in the Location header (not the body — see the
 * nova client), so the image id isn't cheaply available to poll to `active`.
 * Rather than claim a false "created", the toast honestly says the snapshot has
 * started (data-class: fire + invalidate). */

export type ParamActionKey =
  | "resize"
  | "confirmResize"
  | "revertResize"
  | "rescue"
  | "unrescue"
  | "rebuild"
  | "snapshot"
  | "attachInterface"
  | "attachVolume"
  | "attachFloatingIp"
  | "manageSecurityGroups"
  | "setTags"
  | "updateDescription"
  | "detachVolume"
  | "detachInterface"
  | "disassociateFloatingIp"
  | "deleteSnapshot";

/**
 * The grammar shape for each parameter action. The toast title is built from
 * this via the shared `opTitle` / `propertyTitle` grammar (gerund pending →
 * past success → "Failed to <verb>" error). Spec: `docs/UI-CONVENTIONS.md`,
 * "Notifications".
 *
 * Three shapes:
 *  - `single`   — `<Verb> Instance <name>` (the instance IS the resource).
 *  - `property` — `<Verb> <Property> on Instance <name>` (a property of it).
 *  - `cross`    — `<Verb> <Type> <connector> Instance <name>` (a sub-resource
 *                 attached to / detached from the instance; its own name is not
 *                 known here, so the instance is the named target).
 *
 * `successDesc` carries any nuance the grammar title intentionally drops onto
 * the (free-form) description line — e.g. a resize lands in
 * VERIFY_RESIZE, so "Resized Instance web-1" is paired with a "confirm or
 * revert" note.
 */
/**
 * `accepted` marks an action the backend only takes a request for — its success
 * title becomes the state-report form and its operation lands in the store's
 * `accepted` terminal instead of `success`.
 */
type ParamSpec =
  | { kind: "single"; verb: Verb; successDesc?: string; accepted?: true }
  | { kind: "property"; verb: Verb; property: string; successDesc?: string; accepted?: true }
  | {
      kind: "cross";
      verb: Verb;
      type: string;
      connector: Connector;
      successDesc?: string;
      accepted?: true;
    };

export const PARAM_TRACK: Record<ParamActionKey, ParamSpec> = {
  resize: { kind: "single", verb: VERBS.resize, successDesc: "Confirm or revert the pending resize" },
  confirmResize: { kind: "property", verb: VERBS.confirm, property: "Resize" },
  revertResize: { kind: "property", verb: VERBS.revert, property: "Resize" },
  rescue: { kind: "single", verb: VERBS.rescue, successDesc: "The instance is now in rescue mode" },
  unrescue: { kind: "single", verb: VERBS.unrescue, successDesc: "The instance has exited rescue mode" },
  rebuild: { kind: "single", verb: VERBS.rebuild },
  // The server snapshot is a fire-and-accept 202 — Nova returns as soon as the
  // Glance image record exists, while the image is still queued/saving. So the
  // op ends at ACCEPTANCE and the title says so; the Instance Snapshots list
  // carries the finalize.
  snapshot: {
    kind: "cross",
    verb: VERBS.create,
    // An INSTANCE snapshot (nova.createImage → a Glance image), never a volume
    // snapshot — the comment above points at the Instance Snapshots list.
    type: "instance-snapshots",
    connector: "of",
    accepted: true,
  },
  attachInterface: { kind: "cross", verb: VERBS.attach, type: "interface", connector: "to" },
  attachVolume: { kind: "cross", verb: VERBS.attach, type: "volumes", connector: "to" },
  attachFloatingIp: { kind: "cross", verb: VERBS.assign, type: "floating-ips", connector: "to" },
  manageSecurityGroups: { kind: "property", verb: VERBS.update, property: "Security Groups" },
  setTags: { kind: "property", verb: VERBS.edit, property: "Tags" },
  updateDescription: { kind: "property", verb: VERBS.edit, property: "Description" },
  detachVolume: { kind: "cross", verb: VERBS.detach, type: "volumes", connector: "from" },
  detachInterface: { kind: "cross", verb: VERBS.remove, type: "interface", connector: "from" },
  disassociateFloatingIp: { kind: "cross", verb: VERBS.disassociate, type: "floating-ips", connector: "from" },
  deleteSnapshot: { kind: "cross", verb: VERBS.delete, type: "instance-snapshots", connector: "of" },
};

export interface ParamMessages {
  pending: string;
  success: string;
  failure: string;
  /** Optional free-form note paired with the success title. */
  successDesc?: string;
  /**
   * True when the backend merely ACCEPTED the request — `success` then carries
   * the state-report title and the operation must land in the store's
   * `accepted` terminal, not `success`.
   */
  accepted?: boolean;
}

/** Tracked toast copy (gerund pending + past success + "Failed to …" error). */
export function paramActionMessages(
  key: ParamActionKey,
  name: string,
): ParamMessages {
  const spec = PARAM_TRACK[key];
  // `deleteSnapshot` has no instance/target name to show, so the `of Instance`
  // tail is dropped; every other `cross` names the instance as the target.
  const hasTarget = !(spec.kind === "cross" && key === "deleteSnapshot");
  const build = (state: "pending" | "success" | "error"): string => {
    switch (spec.kind) {
      case "single":
        return opTitle(state, { verb: spec.verb, type: "servers", name });
      case "property":
        return propertyTitle(state, {
          verb: spec.verb,
          property: spec.property,
          type: "servers",
          name,
        });
      case "cross":
        return opTitle(state, {
          verb: spec.verb,
          type: spec.type,
          connector: hasTarget ? spec.connector : undefined,
          targetType: hasTarget ? "servers" : undefined,
          targetName: hasTarget ? name : undefined,
        });
    }
  };
  /** The accepted-operation form of the same title (see `stateReportTitle`). */
  const buildAccepted = (): string => {
    switch (spec.kind) {
      case "single":
        return stateReportTitle(spec.verb, { type: "servers", name });
      case "property":
        return propertyStateReportTitle(spec.verb, {
          property: spec.property,
          type: "servers",
          name,
        });
      case "cross":
        return stateReportTitle(spec.verb, {
          type: spec.type,
          connector: hasTarget ? spec.connector : undefined,
          targetType: hasTarget ? "servers" : undefined,
          targetName: hasTarget ? name : undefined,
        });
    }
  };
  return {
    pending: build("pending"),
    success: spec.accepted ? buildAccepted() : build("success"),
    failure: build("error"),
    successDesc: spec.successDesc,
    accepted: spec.accepted,
  };
}

/**
 * Extract a Neutron error message from a raw response body. Neutron wraps errors
 * as `{ "NeutronError": { type, message, detail } }`; we surface `message`
 * (falling back to `detail`). Returns null when the body isn't a recognizable
 * NeutronError — so the caller keeps its generic message.
 */
function neutronMessage(body: string | undefined): string | null {
  if (!body) return null;
  try {
    const parsed = JSON.parse(body) as {
      NeutronError?: { message?: string; detail?: string };
    };
    const msg = parsed?.NeutronError?.message ?? parsed?.NeutronError?.detail;
    return typeof msg === "string" && msg.trim() ? msg.trim() : null;
  } catch {
    return null;
  }
}

/**
 * Normalize a thrown error to a user-facing message. A per-status override
 * (`friendly409`/`friendly501`/`friendly403`/`passthrough400`) — when the
 * caller supplied one AND it matches — wins with its own deliberately-worded
 * copy. Otherwise the fallback surfaces the backend's OWN fault message
 * VERBATIM via the canonical OpenStack error parser — never the generic
 * "Request failed (N)." that an unparsed `ApiError.message` would give.
 * `parseOpenStackError` (not a Nova-only helper) is used because this same
 * fallback also normalizes Neutron (attachInterface/attachFloatingIp) and Glance
 * (deleteSnapshot) throws, and the parser already understands every service's
 * envelope shape.
 */
function friendlyError(
  err: unknown,
  friendly: {
    friendly403?: string;
    friendly409?: string;
    friendly501?: string;
    /**
     * When set, a 400 surfaces the raw Neutron message VERBATIM (e.g.
     * `ExternalGatewayForFloatingIPNotFound` for the FIP-allocate path must not
     * be masked — routing validity can only be known server-side).
     */
    passthrough400?: boolean;
  } = {},
): Error {
  if (err instanceof ApiError) {
    if (err.status === 400 && friendly.passthrough400) {
      const msg = neutronMessage(err.body);
      if (msg) return new Error(msg);
    }
    if (err.status === 409 && friendly.friendly409) return new Error(friendly.friendly409);
    // Nova returns 501 Not Implemented for an interface hot-unplug the
    // instance/hypervisor doesn't support.
    if (err.status === 501 && friendly.friendly501) return new Error(friendly.friendly501);
    // A per-action 403 (e.g. deleting a Glance `protected` snapshot) wins over the
    // generic permission message.
    if (err.status === 403 && friendly.friendly403) return new Error(friendly.friendly403);
    if (err.status === 403)
      return new Error("You do not have permission to perform this action.");
    return new Error(parseOpenStackError(err).message);
  }
  return err instanceof Error ? err : new Error("The action could not be completed.");
}

/* ─── sub-resource detach polling ─────────────────────────────────────────────
 * detachVolume / detachInterface return 202 and complete asynchronously, but the
 * INSTANCE status does not transition (it stays ACTIVE), so they don't fit the
 * getServer-status `pollUntil`. Instead we poll the sub-resource listing until
 * the target id disappears, then resolve (the DATA-class success toast fires on
 * resolve). A transient list failure is tolerated; on the cap we resolve
 * quietly and let the query invalidation reconcile to backend truth. */

const DETACH_POLL_MS = 3_000;
const DETACH_POLL_CAP_MS = 3 * 60 * 1_000;

/**
 * Poll `isGone` until it returns true or the cap elapses. Resolves EITHER WAY
 * (the query invalidation reconciles to backend truth) — this is the one
 * deliberate divergence from `pollUntil` (use-server-actions.ts), which
 * REJECTS on its timeout; see the parity test in use-server-actions.test.tsx
 * and the cap tests in use-server-param-actions.test.tsx. A transient listing
 * failure is tolerated indefinitely.
 *
 * Delegates the loop to the shared `pollUntilReady`, but deliberately does
 * NOT rely on a race between an AbortController cap and pollUntilReady's own
 * `timeoutMs` (two independent timers racing is non-deterministic under load
 * / fake timers). Instead `timeoutMs` is disabled here (`Infinity` — the
 * elapsed-time check inside pollUntilReady can never trip it), so the ONLY
 * way the loop ends is `isReady` → resolve, or the AbortController firing at
 * DETACH_POLL_CAP_MS → resolve. pollUntilReady never rejects in this
 * configuration (maxConsecutiveErrors is likewise disabled), so it always
 * resolves and never rejects.
 */
export async function pollUntilGone(isGone: () => Promise<boolean>): Promise<void> {
  const ac = new AbortController();
  const cap = setTimeout(() => ac.abort(), DETACH_POLL_CAP_MS);
  try {
    await pollUntilReady({
      fetch: isGone,
      isReady: (gone) => gone,
      // Tolerate EVERY transient listing failure until the cap — disabling the
      // error cap, not racing it.
      maxConsecutiveErrors: Number.POSITIVE_INFINITY,
      fastIntervalMs: DETACH_POLL_MS,
      slowIntervalMs: DETACH_POLL_MS,
      // Disabled (not "large") — the AbortController above is the ONLY cap,
      // so resolve-on-cap is deterministic rather than a race between timers.
      timeoutMs: Number.POSITIVE_INFINITY,
      signal: ac.signal,
    });
  } finally {
    clearTimeout(cap);
  }
}

interface TransitionJob {
  label: string;
  /** The tracked-toast copy key (pending → processing → success | error). */
  track: ParamActionKey;
  /** Performs the POST (the 202/200 trigger). */
  run: () => Promise<unknown>;
  /** Poll target the instance settles to. */
  terminal: Terminal;
  friendly409?: string;
}

interface DataJob {
  /** The tracked-toast copy key (pending → processing → success | error). */
  track: ParamActionKey;
  /** Performs the call(s); resolves when done. */
  run: () => Promise<unknown>;
  friendly403?: string;
  friendly409?: string;
  friendly501?: string;
  /** Surface a 400's raw Neutron message verbatim (FIP-allocate path). */
  passthrough400?: boolean;
  /** Optional action on the success toast (e.g. a create-success deep-link). */
  successAction?: Operation["action"];
}

export interface AttachFloatingIpArgs {
  /** Associate an existing FIP by id … */
  fipId?: string;
  /** … or allocate a new FIP from this external network. */
  allocateNetworkId?: string;
  /**
   * Optional external SUBNET to allocate from. Threaded into the
   * Neutron POST /floatingips body as `subnet_id` when present; ignored on the
   * associate branch. "Any subnet" → omit (Neutron picks a free address).
   */
  allocateSubnetId?: string;
  /** The instance port the FIP binds to. */
  portId: string;
  /** Optional fixed IP when the port carries more than one. */
  fixedIp?: string;
}

/* ─── attach-interface planner ───────────────────────────────────────────────
 * Nova `POST /os-interface` does NOT accept `subnet_id` (its `fixed_ips` takes
 * only an `ip_address`). So a SPECIFIC subnet can't be honored in one call: we
 * must create a Neutron port pinned to that subnet, then attach it by port_id.
 * Pure planner (mirrors planFloatingIp) so the branch decision is unit-testable;
 * the executor (runAttachInterface) performs the 1- or 2-call sequence. */

export interface AttachInterfaceArgs {
  /** Network mode: attach to this network … */
  net_id?: string;
  /** … or attach an existing port directly. */
  port_id?: string;
  /** Optional requested fixed IP (network mode). */
  fixed_ips?: Array<{ ip_address: string }>;
  /**
   * A SPECIFIC subnet on `net_id` → routes through create-port-then-attach.
   * Absent / "Any subnet" → a plain one-call `net_id` attach.
   */
  subnet_id?: string;
}

export type AttachInterfacePlan =
  | { kind: "port"; body: { port_id: string } }
  | { kind: "network"; body: { net_id: string; fixed_ips?: Array<{ ip_address: string }> } }
  | { kind: "create-port-then-attach"; networkId: string; subnetId: string; fixedIp?: string }
  | { kind: "none" };

/**
 * Decide HOW an attach-interface request resolves, purely from the args. An
 * explicit `port_id` wins (attach it directly). Else `net_id`: a chosen
 * `subnet_id` forces the two-step create-port-then-attach (Nova won't take a
 * subnet); otherwise a plain one-call network attach. No net and no port → none.
 */
export function planAttachInterface(args: AttachInterfaceArgs): AttachInterfacePlan {
  if (args.port_id) return { kind: "port", body: { port_id: args.port_id } };
  if (args.net_id) {
    if (args.subnet_id) {
      return {
        kind: "create-port-then-attach",
        networkId: args.net_id,
        subnetId: args.subnet_id,
        fixedIp: args.fixed_ips?.[0]?.ip_address,
      };
    }
    return {
      kind: "network",
      body: {
        net_id: args.net_id,
        ...(args.fixed_ips ? { fixed_ips: args.fixed_ips } : {}),
      },
    };
  }
  return { kind: "none" };
}

/**
 * Execute an attach-interface plan. For the two-step subnet flow, if the port
 * is created but the Nova attach then FAILS, the port is LEAKED — surface a
 * specific message naming the port id so the operator can remove it (never
 * swallow it). The plain net/port attaches are single calls.
 */
export async function runAttachInterface(
  id: string,
  args: AttachInterfaceArgs,
): Promise<unknown> {
  const plan = planAttachInterface(args);
  switch (plan.kind) {
    case "port":
    case "network":
      return nova.attachInterface(id, plan.body);
    case "create-port-then-attach": {
      const { port } = await neutron.createPort({
        network_id: plan.networkId,
        fixed_ips: [
          {
            subnet_id: plan.subnetId,
            ...(plan.fixedIp ? { ip_address: plan.fixedIp } : {}),
          },
        ],
      });
      try {
        return await nova.attachInterface(id, { port_id: port.id });
      } catch {
        throw new Error(
          `The interface could not be attached. A port (${port.id}) was created but left unattached — remove it from Ports to avoid a leak.`,
        );
      }
    }
    case "none":
      return Promise.reject(new Error("No network or port selected."));
  }
}

/* ─── pure orchestration helpers ─────────────────────────────────────────────── */

/**
 * TRANSITION-class poll targets, per action. These are the per-action terminal
 * statuses the instance settles to after the 202 trigger:
 * resize lands in VERIFY_RESIZE (operator must then confirm/revert), the
 * confirm/revert/unrescue paths return to a stable ACTIVE *or* SHUTOFF (the
 * instance may have been stopped before the resize), rescue lands in RESCUE,
 * and rebuild returns to ACTIVE. Pure data — same key → same Terminal.
 */
export type TransitionAction =
  | "resize"
  | "confirmResize"
  | "revertResize"
  | "rescue"
  | "unrescue"
  | "rebuild";

export const TRANSITION_TERMINALS: Record<TransitionAction, Terminal> = {
  resize: { kind: "status", states: ["VERIFY_RESIZE"] },
  confirmResize: { kind: "status", states: ["ACTIVE", "SHUTOFF"] },
  revertResize: { kind: "status", states: ["ACTIVE", "SHUTOFF"] },
  rescue: { kind: "status", states: ["RESCUE"] },
  unrescue: { kind: "status", states: ["ACTIVE", "SHUTOFF"] },
  rebuild: { kind: "status", states: ["ACTIVE"] },
};

/**
 * Decide HOW an attach-floating-IP request resolves against Neutron, purely
 * from the args. `allocateNetworkId` wins (allocate a fresh FIP on that external
 * network, bound to the port); else an explicit `fipId` associates an existing
 * FIP; else there is nothing to do. The `allocate` body is exactly the Neutron
 * `createFloatingIp` payload (fixed_ip_address only when a fixed IP was given).
 */
export type FloatingIpPlan =
  | {
      kind: "allocate";
      body: {
        floatingip: {
          floating_network_id: string;
          port_id: string;
          fixed_ip_address?: string;
          subnet_id?: string;
        };
      };
    }
  | { kind: "associate"; fipId: string; portId: string }
  | { kind: "none" };

export function planFloatingIp({
  fipId,
  allocateNetworkId,
  allocateSubnetId,
  portId,
  fixedIp,
}: AttachFloatingIpArgs): FloatingIpPlan {
  if (allocateNetworkId) {
    return {
      kind: "allocate",
      body: {
        floatingip: {
          floating_network_id: allocateNetworkId,
          port_id: portId,
          ...(fixedIp ? { fixed_ip_address: fixedIp } : {}),
          // Pin the allocation to a specific external subnet when chosen.
          ...(allocateSubnetId ? { subnet_id: allocateSubnetId } : {}),
        },
      },
    };
  }
  if (fipId) return { kind: "associate", fipId, portId };
  return { kind: "none" };
}

export interface UseServerParamActionsResult {
  /** Busy label while a TRANSITION-class action is in flight (else null). */
  pending: string | null;
  /**
   * Last fatal action error message. Retained for callers that still gate on it;
   * the user-facing failure toast is owned by the global tracked operation.
   */
  error: string | null;
  clearError: () => void;

  // ── transition class ──────────────────────────────────────────────────────
  resize: (flavorRef: string) => void;
  confirmResize: () => void;
  revertResize: () => void;
  rescue: (opts?: { rescue_image_ref?: string }) => void;
  /**
   * The password Nova GENERATED for the rescue boot, held for the one render
   * that can show it. Null when the cloud has `enable_instance_password` off,
   * and once the reveal has been acknowledged. Never logged, never in a toast.
   */
  rescuePassword: string | null;
  /** Drop the generated password once the operator has acknowledged it. */
  clearRescuePassword: () => void;
  /** Exit from RESCUE; triggered by the action-required bar's Unrescue action. */
  unrescue: () => void;
  rebuild: (
    imageRef: string,
    extra?: { adminPass?: string },
  ) => void;

  // ── data class ────────────────────────────────────────────────────────────
  snapshot: (name: string) => void;
  /**
   * Attach a network interface. `subnet_id` (a specific subnet) routes through
   * create-port-then-attach; otherwise a plain one-call attach (see
   * planAttachInterface / runAttachInterface).
   */
  attachInterface: (args: AttachInterfaceArgs) => void;
  attachVolume: (volumeId: string, device?: string) => void;
  attachFloatingIp: (args: AttachFloatingIpArgs) => void;
  manageSecurityGroups: (add: string[], remove: string[]) => void;
  setTags: (tags: string[]) => void;

  // ── overview inline edits (DATA-class, synchronous) ────────────────────────
  /** PUT /servers/{id} description. Empty string clears it. */
  updateDescription: (description: string) => void;

  // ── sub-resource detach / delete ───────────────────────────────────────────
  /** Detach a data volume (202 → poll attachments-gone). Never call for the boot volume. */
  detachVolume: (volumeId: string) => void;
  /** Detach a network interface by port id (202 → poll interface-gone). */
  detachInterface: (portId: string) => void;
  /** Disassociate a floating IP (sync PUT port_id:null). The FIP returns to the pool. */
  disassociateFloatingIp: (fipId: string) => void;
  /** Delete an instance snapshot image (sync DELETE). */
  deleteSnapshot: (imageId: string) => void;

  // ── read ──────────────────────────────────────────────────────────────────
  fetchConsole: (length?: number) => Promise<string>;
  /**
   * Mint a one-time graphical (noVNC) console URL
   * (`POST /servers/{id}/remote-consoles`). Plain async fetcher — like
   * `fetchConsole`, this is a synchronous read/mint with no instance-status
   * transition to poll, so it isn't a tracked DATA/TRANSITION mutation; the
   * caller opens the returned URL immediately and surfaces a rejection itself.
   */
  openVncConsole: () => Promise<string>;
}

export function useServerParamActions(
  id: string,
  displayName?: string,
): UseServerParamActionsResult {
  const qc = useQueryClient();
  const router = useRouter();
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [rescuePassword, setRescuePassword] = useState<string | null>(null);
  // This ref is only ever handed to `pollUntil`'s GET signal below, never to the
  // mutating call itself, and nothing in this file calls `.abort()` on it. Do
  // not repurpose it as a fix for an aborted-then-repeated DELETE on destructive
  // paths without first identifying the actual second-request initiator.
  const abortRef = useRef<AbortController | null>(null);

  const name = displayName?.trim() || id;

  const invalidateDetail = useCallback(() => {
    void qc.invalidateQueries({ queryKey: qk.serverDetail.all });
  }, [qc]);
  const invalidatePickers = useCallback(() => {
    void qc.invalidateQueries({ queryKey: qk.serverPicker.all });
  }, [qc]);

  // ── transition-class mutation ───────────────────────────────────────────────
  // Each transition action drives one global tracked toast: pending → processing
  // (the existing pollUntil) → success | error (the surfaced Nova fault). The
  // optimistic `pending` busy label (the transitioning badge) is set up front.
  const transition = useMutation({
    mutationFn: async (job: TransitionJob) => {
      const copy = paramActionMessages(job.track, name);
      const store = useOperationsStore.getState();
      const opId = store.start({
        title: copy.pending,
        resource: { type: "instance", id, name },
      });
      abortRef.current = new AbortController();
      await settleOperation(store, opId, {
        run: async () => {
          try {
            return await job.run();
          } catch (e) {
            throw friendlyError(e, { friendly409: job.friendly409 });
          }
        },
        // Invalidate the detail query the MOMENT the poll certifies the
        // instance reached its terminal Nova state — not only in `onSettled`
        // below. `settleOperation` shows the success toast right after `poll`
        // resolves; invalidating here means the badge's refetch is already
        // in flight before the toast renders, instead of starting a whole
        // tick later. `onError` below is the ONLY other invalidation on this
        // mutation (the failure path); invalidating a second time in
        // `onSettled` on every success would double the network request for
        // every server-detail sub-query (the shared detail queryFn takes no
        // abort signal, so the discarded first fetch still completes on the
        // wire for nothing).
        poll: async () => {
          await pollUntil(id, job.terminal, abortRef.current!.signal);
          invalidateDetail();
        },
        successTitle: copy.success,
        successDescription: copy.successDesc,
        errorTitle: copy.failure,
        // `run` already rewraps into a friendly Error; onError/setError below
        // read that same Error's message.
        errorMessage: (e) => (e instanceof Error ? e.message : "The action could not be completed."),
        // No errorCode suffix is surfaced here.
        dropCodeOnOverride: true,
      });
    },
    onError: (e: Error) => {
      setError(e.message);
      // The poll-time invalidation above never runs on this path (either
      // `run()` threw before a poll started, or `poll` itself rejected with
      // the Nova fault) — this is the only invalidation on failure. It's what
      // flips the header badge + reveals the Fault panel when a poll
      // terminates in failure, which otherwise leaves the badge stale at its
      // pre-action value.
      invalidateDetail();
    },
    onSettled: () => {
      setPending(null);
    },
  });

  const runTransition = useCallback(
    (job: TransitionJob) => {
      setError(null);
      setPending(job.label);
      transition.mutate(job);
    },
    [transition],
  );

  // ── data-class mutation ─────────────────────────────────────────────────────
  // DATA-class actions don't move the instance status (or self-poll a
  // sub-resource inside `run`), so the tracked op is pending → processing →
  // success | error on the call resolving — no getServer poll.
  const dataMut = useMutation({
    mutationFn: async (job: DataJob) => {
      const copy = paramActionMessages(job.track, name);
      const store = useOperationsStore.getState();
      const opId = store.start({
        title: copy.pending,
        resource: { type: "instance", id, name },
      });
      // DATA-class shows `processing` during the call — set BEFORE
      // `settleOperation` runs, unlike the poll-gated core which only enters
      // `processing` around an explicit `poll`. No `poll` here, so
      // `settleOperation` itself goes straight `run → succeed | fail`:
      // start → setProcessing → succeed | fail.
      store.setProcessing(opId);
      return settleOperation(store, opId, {
        run: async () => {
          try {
            return await job.run();
          } catch (e) {
            throw friendlyError(e, {
              friendly403: job.friendly403,
              friendly409: job.friendly409,
              friendly501: job.friendly501,
              passthrough400: job.passthrough400,
            });
          }
        },
        terminal: copy.accepted ? "accepted" : "success",
        successTitle: copy.success,
        successDescription: copy.successDesc,
        successAction: job.successAction,
        errorTitle: copy.failure,
        // `run` already rewraps into a friendly Error; onError/setError below
        // read that same Error's message.
        errorMessage: (e) => (e instanceof Error ? e.message : "The action could not be completed."),
        // No errorCode suffix is surfaced here.
        dropCodeOnOverride: true,
      });
    },
    onError: (e: Error) => setError(e.message),
    onSettled: () => {
      invalidateDetail();
      invalidatePickers();
    },
  });

  const runData = useCallback(
    (job: DataJob) => {
      setError(null);
      dataMut.mutate(job);
    },
    [dataMut],
  );

  return {
    pending,
    error,
    clearError: () => setError(null),
    rescuePassword,
    clearRescuePassword: () => setRescuePassword(null),

    // transition class
    resize: (flavorRef) =>
      runTransition({
        label: "Resizing",
        track: "resize",
        run: () => nova.resizeServer(id, flavorRef),
        terminal: TRANSITION_TERMINALS.resize,
      }),
    confirmResize: () =>
      runTransition({
        label: "Confirming resize",
        track: "confirmResize",
        run: () => nova.confirmResize(id),
        terminal: TRANSITION_TERMINALS.confirmResize,
      }),
    revertResize: () =>
      runTransition({
        label: "Reverting resize",
        track: "revertResize",
        run: () => nova.revertResize(id),
        terminal: TRANSITION_TERMINALS.revertResize,
      }),
    rescue: (opts) =>
      runTransition({
        label: "Rescuing",
        track: "rescue",
        // The generated password is captured HERE, off the 200, and not after
        // the poll to RESCUE: it exists nowhere else and is unrecoverable, so
        // it must survive a transition that stalls, fails, or outlives the tab.
        run: async () => {
          const res = await nova.rescueServer(id, opts);
          if (res?.adminPass) setRescuePassword(res.adminPass);
          // Deliberately returns NOTHING. `settleOperation` hands whatever `run`
          // resolves to on to `onAccepted`/`poll`/`terminal`/`onSuccess` and into
          // the global operations store that backs the tracked toasts. No current
          // consumer would leak it, but a secret has no business travelling that
          // far: `rescuePassword` is its only route to the UI, and this file's
          // rule is that secrets never reach a toast or a log.
        },
        terminal: TRANSITION_TERMINALS.rescue,
        // No friendly409 override: a volume-backed instance IS rescuable at
        // compute 2.87 with a `hw_rescue_device`-tagged image. Nova's own fault
        // text says what actually went wrong.
      }),
    unrescue: () =>
      runTransition({
        label: "Unrescuing",
        track: "unrescue",
        run: () => nova.unrescueServer(id),
        terminal: TRANSITION_TERMINALS.unrescue,
      }),
    rebuild: (imageRef, extra) =>
      runTransition({
        label: "Rebuilding",
        track: "rebuild",
        run: () => nova.rebuildServer(id, imageRef, extra),
        terminal: TRANSITION_TERMINALS.rebuild,
      }),

    // data class
    snapshot: (snapshotName) =>
      runData({
        track: "snapshot",
        run: () => nova.createImage(id, snapshotName),
        // List-only resource (no per-id instance-snapshot detail route, and the
        // created image id rides Nova's Location header, not the body) → the
        // collection deep-link.
        successAction: { label: "Open snapshots", onClick: () => router.push("/instance-snapshots") },
      }),
    attachInterface: (args) =>
      runData({
        track: "attachInterface",
        // net_id (+ optional subnet) | port_id → 1- or 2-call attach.
        run: () => runAttachInterface(id, args),
      }),
    attachVolume: (volumeId, device) =>
      runData({
        track: "attachVolume",
        run: () => nova.attachVolume(id, volumeId, device),
        friendly409: "The volume cannot be attached in its current state.",
      }),
    attachFloatingIp: (args) =>
      runData({
        track: "attachFloatingIp",
        run: () => {
          const plan = planFloatingIp(args);
          if (plan.kind === "allocate") return neutron.createFloatingIp(plan.body);
          if (plan.kind === "associate")
            return neutron.associateFloatingIp(plan.fipId, plan.portId);
          return Promise.reject(new Error("No floating IP selected."));
        },
        // Neutron's fault names the FIXED IP ("already has a floating ip"), not
        // the address the dialog offered — the port picker excludes an
        // already-taken fixed IP (see hydrateDialog), so this override only
        // fires on a race (another operator/process associated the same fixed
        // IP between the picker load and this submit).
        friendly409:
          "That fixed IP already has a floating IP. Detach it first, or attach another interface.",
        // Surface Neutron's 400 (e.g. ExternalGatewayForFloatingIP
        // NotFound) verbatim — routing validity is only known server-side.
        passthrough400: true,
      }),
    manageSecurityGroups: (add, remove) =>
      runData({
        track: "manageSecurityGroups",
        run: async () => {
          for (const sg of remove) await nova.removeSecurityGroup(id, sg);
          for (const sg of add) await nova.addSecurityGroup(id, sg);
        },
        friendly409: "Unlock the instance before changing its security groups.",
      }),
    setTags: (tags) =>
      runData({
        track: "setTags",
        run: () => nova.setServerTags(id, tags),
        friendly409: "Unlock the instance before modifying its tags.",
      }),

    // overview inline edits (synchronous DATA-class)
    updateDescription: (description) =>
      runData({
        track: "updateDescription",
        run: () => nova.updateServer(id, { description }),
      }),

    // sub-resource detach / delete
    detachVolume: (volumeId) =>
      runData({
        track: "detachVolume",
        // 202 ASYNC: fire then poll os-volume_attachments until the volume id is
        // gone. The invalidation (detail + pickers) then refreshes the Volumes
        // section and the attachable-volumes picker.
        run: async () => {
          await nova.detachVolume(id, volumeId);
          await pollUntilGone(async () => {
            const { volumeAttachments } = await nova.listVolumeAttachments(id);
            return !volumeAttachments.some((a) => (a.volumeId ?? a.id) === volumeId);
          });
        },
        friendly409: "The volume can't be detached in its current state.",
      }),
    detachInterface: (portId) =>
      runData({
        track: "detachInterface",
        // 202 ASYNC: fire then poll os-interface until the port_id is gone. An
        // associated floating IP auto-returns to the pool, so the invalidation
        // also refreshes the Networks (FIP column) + available-FIPs picker.
        run: async () => {
          await nova.detachInterface(id, portId);
          await pollUntilGone(async () => {
            const { interfaceAttachments } = await nova.listInterfaces(id);
            return !interfaceAttachments.some((i) => i.port_id === portId);
          });
        },
        friendly409: "The interface can't be detached in its current state.",
        friendly501: "This instance can't hot-unplug a network interface.",
      }),
    disassociateFloatingIp: (fipId) =>
      runData({
        track: "disassociateFloatingIp",
        run: () => neutron.disassociateFloatingIp(fipId),
        friendly409: "The floating IP can't be disassociated in its current state.",
      }),
    deleteSnapshot: (imageId) =>
      runData({
        track: "deleteSnapshot",
        // COMPOUND delete — a boot-from-volume snapshot is the
        // Glance image PLUS backing Cinder volume snapshot(s). Deleting only the
        // image would ORPHAN them, so discover the backing from the image's
        // block_device_mapping and route through the SAME shared helper the
        // Instance-Snapshots surface uses (backing snapshots first, then image;
        // aborts before the image if a backing snapshot can't be removed).
        run: async () => {
          const image = await glance.getImage(imageId);
          const backingSnapshotIds = parseBackingSnapshotIds(
            image.block_device_mapping,
          );
          await deleteInstanceSnapshotCompound({ imageId, backingSnapshotIds });
        },
        friendly403: "This snapshot is protected and can't be deleted.",
      }),

    // read
    fetchConsole: async (length = 50) => {
      const { output } = await nova.getConsoleOutput(id, length);
      return output;
    },
    openVncConsole: async () => {
      const { remote_console } = await nova.createRemoteConsole(id);
      return remote_console.url;
    },
  };
}
