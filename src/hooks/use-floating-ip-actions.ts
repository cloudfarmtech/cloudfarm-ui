"use client";

/**
 * use-floating-ip-actions.ts — the mutation runners behind the Floating IPs
 * list (`/floating-ips`): allocate, associate, disassociate, edit, and
 * release / bulk-release. No raw fetch in components (CONTRIBUTING.md, "API and
 * transport"); every write flows through this hook to Neutron via the proxy +
 * X-Auth-Token.
 *
 * Transport: DIRECT to Neutron (no skyline `/extension/*` write path exists):
 *   - allocate      → POST   /v2.0/floatingips
 *   - associate     → PUT    /v2.0/floatingips/{id} { port_id, fixed_ip_address? }
 *   - disassociate  → PUT    /v2.0/floatingips/{id} { port_id: null }
 *   - edit          → PUT    /v2.0/floatingips/{id} { description?, qos_policy_id? }
 *   - release       → DELETE /v2.0/floatingips/{id} (fan-out for bulk)
 *
 * On any successful write the `["floating-ips"]` query tree is invalidated so the
 * list + count refetch. Allocate/associate/disassociate/edit resolve/throw to the
 * caller (the list owns their one-shot toasts and — for associate — the inline,
 * verbatim Neutron error region). Release is a tracked operation: Neutron has no
 * batch endpoint, so a bulk release is a client-side fan-out with PARTIAL SUCCESS
 * as a first-class outcome, driven through ONE sonner operation.
 */

import { useCallback } from "react";
import { useQueryClient } from "@tanstack/react-query";

import { ApiError } from "@/lib/api";
import { parseOpenStackError } from "@/lib/openstack/errors";
import * as neutron from "@/lib/openstack/neutron";
import { trackBulkOperation, opTitle, bulkTitle, VERBS, type BulkTerminal } from "@/lib/notifications";
import type { ReleaseTarget } from "@/app/[type]/_components/floating-ip-config";
import { qk } from "@/lib/query-keys";
import { runPool } from "@/lib/run-pool";

/* ------------------------------- error parsing ---------------------------- */

/**
 * Extract Neutron's message VERBATIM from a thrown `ApiError` so the Associate
 * dialog can surface a 400/404 exactly as Neutron worded it (never swallowed).
 * Neutron wraps faults as `{ "NeutronError": { message } }`; some endpoints use
 * `{ "error": { message } }`. Falls back to the raw body, then the generic
 * message. Pure — exported for unit tests.
 */
export function neutronErrorMessage(err: unknown): string {
  // Delegate envelope parsing to the canonical parser, but keep this extractor's
  // contract: an ApiError with no usable body/message yields "" (so
  // `fipFailedDetail` renders just the status), and a raw non-Error throw is
  // stringified. The "" fallback keeps parseOpenStackError from substituting its
  // generic default here.
  if (err instanceof ApiError) return parseOpenStackError(err, "").message;
  if (err instanceof Error) return err.message;
  return String(err);
}

/* --------------------------------- inputs --------------------------------- */

export interface AllocateInput {
  /** The external network id the address is drawn from (`floating_network_id`). */
  floatingNetworkId: string;
  description?: string;
}

export interface EditInput {
  description: string;
  /** Resolved policy id; `null` clears the policy. `undefined` leaves unchanged. */
  qosPolicyId?: string | null;
}

/** Per-target release outcome (partial success is first-class). */
export interface FipReleaseResult {
  id: string;
  ip: string;
  outcome: "done" | "failed";
  detail: string;
}

/* --------------------------------- fan-out -------------------------------- */

/** Map a thrown Neutron error onto the `failed` outcome detail. Pure. */
export function fipFailedDetail(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.status === 409) return "failed — in use";
    const msg = neutronErrorMessage(err);
    return `failed — ${err.status}${msg ? " " + msg : ""}`;
  }
  const msg = err instanceof Error ? err.message : String(err);
  return `failed — ${msg || "request failed"}`;
}

async function releaseOne(t: ReleaseTarget): Promise<FipReleaseResult> {
  try {
    await neutron.deleteFloatingIp(t.id);
    return { id: t.id, ip: t.ip, outcome: "done", detail: "released (204)" };
  } catch (err) {
    return { id: t.id, ip: t.ip, outcome: "failed", detail: fipFailedDetail(err) };
  }
}

async function fanOutRelease(targets: ReleaseTarget[]): Promise<FipReleaseResult[]> {
  return runPool(targets, releaseOne);
}

/* ---------------------------------- hook ---------------------------------- */

export interface UseFloatingIpActionsResult {
  /** Allocate a new floating IP from an external network. Returns the new FIP
   *  (so the list can offer the "Associate now" deep-link). Throws on failure. */
  allocate: (input: AllocateInput) => Promise<neutron.FloatingIp>;
  /** Associate the FIP with a port. `fixedIp` is required only when the port has
   *  more than one fixed IP. Throws the (verbatim-parseable) ApiError on failure. */
  associate: (fipId: string, portId: string, fixedIp?: string) => Promise<void>;
  /** Detach the FIP (keeps it reserved for the project). Throws on failure. */
  disassociate: (fipId: string) => Promise<void>;
  /** Edit description / QoS policy. Throws on failure. */
  edit: (fipId: string, input: EditInput) => Promise<void>;
  /** Release one or many FIPs — fan-out DELETE with partial success, driven
   *  through a single tracked toast; invalidates the list on any success. */
  release: (targets: ReleaseTarget[]) => Promise<FipReleaseResult[]>;
}

export function useFloatingIpActions(): UseFloatingIpActionsResult {
  const queryClient = useQueryClient();

  const invalidate = useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: qk.floatingIps.all });
  }, [queryClient]);

  const allocate = useCallback(
    async (input: AllocateInput): Promise<neutron.FloatingIp> => {
      const { floatingip } = await neutron.createFloatingIp({
        floatingip: {
          floating_network_id: input.floatingNetworkId,
          ...(input.description ? { description: input.description } : {}),
        },
      });
      invalidate();
      return floatingip;
    },
    [invalidate],
  );

  const associate = useCallback(
    async (fipId: string, portId: string, fixedIp?: string): Promise<void> => {
      // The dialog already disambiguates multi-fixed-IP ports, so pass
      // fixed_ip_address through when supplied (required for >1 fixed IP).
      const body: neutron.UpdateFloatingIpPatch & {
        port_id: string;
        fixed_ip_address?: string;
      } = { port_id: portId };
      if (fixedIp) body.fixed_ip_address = fixedIp;
      await neutron.updateFloatingIp(fipId, body as neutron.UpdateFloatingIpPatch);
      invalidate();
    },
    [invalidate],
  );

  const disassociate = useCallback(
    async (fipId: string): Promise<void> => {
      await neutron.disassociateFloatingIp(fipId);
      invalidate();
    },
    [invalidate],
  );

  const edit = useCallback(
    async (fipId: string, input: EditInput): Promise<void> => {
      const patch: neutron.UpdateFloatingIpPatch = { description: input.description };
      if (input.qosPolicyId !== undefined) patch.qos_policy_id = input.qosPolicyId;
      await neutron.updateFloatingIp(fipId, patch);
      invalidate();
    },
    [invalidate],
  );

  const release = useCallback(
    async (targets: ReleaseTarget[]): Promise<FipReleaseResult[]> => {
      if (targets.length === 0) return [];

      const single = targets.length === 1 ? targets[0] : null;

      return await trackBulkOperation({
        title: single
          ? opTitle("pending", { verb: VERBS.release, type: "floating-ips", name: single.ip })
          : bulkTitle("pending", { verb: VERBS.release, count: targets.length, type: "floating-ips" }),
        // Single-release pending body (Neutron returns the address to the pool);
        // bulk keeps a title-only loading toast.
        description: single ? `Returning ${single.ip} to the pool…` : undefined,
        resource: { type: "floating-ips" },
        run: () => fanOutRelease(targets),
        afterRun: (results) => {
          if (results.some((r) => r.outcome === "done")) invalidate();
        },
        resolve: (results): BulkTerminal => {
          const nDone = results.filter((r) => r.outcome === "done").length;
          const nFail = results.length - nDone;

          if (single) {
            const it = results[0];
            return it.outcome === "done"
              ? {
                  status: "success",
                  title: opTitle("success", { verb: VERBS.release, type: "floating-ips", name: single.ip }),
                  description: `${single.ip} returned to the pool.`,
                }
              : {
                  status: "error",
                  message: it.detail,
                  title: opTitle("error", { verb: VERBS.release, type: "floating-ips", name: single.ip }),
                };
          }
          if (nFail === 0) {
            return {
              status: "success",
              title: bulkTitle("success", { verb: VERBS.release, count: targets.length, type: "floating-ips" }),
            };
          }
          if (nDone === 0) {
            return {
              status: "error",
              message: "None of the selected floating IPs could be released.",
              title: bulkTitle("error", { verb: VERBS.release, count: targets.length, type: "floating-ips" }),
            };
          }
          return {
            status: "success",
            title: bulkTitle("success", {
              verb: VERBS.release,
              count: targets.length,
              type: "floating-ips",
              succeeded: nDone,
            }),
            description: `${nFail} failed — some floating IPs could not be released. Check the list.`,
          };
        },
      });
    },
    [invalidate],
  );

  return { allocate, associate, disassociate, edit, release };
}
