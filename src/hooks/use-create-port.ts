"use client";

/**
 * use-create-port.ts — the Create-Port (Neutron) flow as a tracked sonner
 * operation. Mirrors use-create-router / use-create-network.
 *
 * Neutron's port create is SYNCHRONOUS (201 returns the resource — no BUILD→
 * ACTIVE poll), so the POST is driven through the DETACHED `trackOperation`
 * runner, wrapped in a TanStack `useMutation` purely for the in-flight state.
 * The mutation's `isPending` + a synchronous in-flight ref guard the CTA so a
 * double-click can never fire two creates; on success the ["ports","list"] tree
 * is invalidated (the new row appears) and the caller's `onSuccess` runs — the
 * create dialog uses it to close itself (create is a DIALOG over the Ports list,
 * not a `/ports/new` route, so there is no navigation). A create fault is
 * surfaced VERBATIM by the tracked toast, and the dialog stays OPEN so the
 * operator can fix (e.g. a specific-IP / port-security 403/409 on a shared
 * network) and retry.
 *
 * Transport: DIRECT to Neutron via the proxy + X-Auth-Token (skyline
 * `/extension/*` is read-only). No raw fetch in components.
 *
 * NOTE on the notification `type`: "ports" is not in the notification type
 * table (`typeLabel("ports")` → "Ports"), so the singular alias "port" is used
 * to get "Port" in the toast title — the deliberate exception to the slug
 * convention the sibling create hooks follow.
 */

import { useCallback, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import * as neutron from "@/lib/openstack/neutron";
import { parseOpenStackError } from "@/lib/openstack/errors";
import { trackOperation, opTitle, VERBS, createErrorBody } from "@/lib/notifications";
import { qk } from "@/lib/query-keys";
import { useScope } from "@/hooks/use-overview";

/* ------------------------------- payload shape ---------------------------- */

/** The create-port form values the screen collects. */
export interface PortCreateForm {
  /** Required — the L2 the port lives on. Immutable after create. */
  networkId: string;
  name: string;
  description: string;
  /** Optional fixed-IP subnet ("" = auto-assign from the network's subnets). */
  fixedSubnetId: string;
  /** Optional specific fixed IP ("" = auto). */
  fixedIp: string;
  /** Selected security-group ids ([] = Neutron applies the default group). */
  securityGroups: string[];
  /** Default true — only sent when turned OFF (a member-settable deviation). */
  adminStateUp: boolean;
  /** Default network value — only sent when turned OFF (policy-gated). */
  portSecurityEnabled: boolean;
  /** Default "normal" — only sent when a non-default vNIC type is chosen. */
  vnicType: string;
}

type CreatePortBody = Parameters<typeof neutron.createPort>[0];

/**
 * Map the create-port form → the Neutron `POST /v2.0/ports` body. Pure —
 * exported for unit tests.
 *
 * Only `network_id` is unconditional. Every optional field is included ONLY
 * when the operator gave a meaningful (non-default) value, so a bare form
 * submits `{ network_id }` and nothing else:
 *  - `fixed_ips` is a ONE-element array, present only when a subnet OR an IP
 *    is provided (multiple fixed IPs are managed post-create on the detail
 *    page).
 *  - `admin_state_up` is sent only when OFF (Neutron default true).
 *  - `port_security_enabled` is sent only when OFF (default network value;
 *    sending it is policy-gated and 403s on shared networks).
 *  - `binding:vnic_type` is sent only when ≠ "normal".
 */
export function buildPortCreateBody(form: PortCreateForm): CreatePortBody {
  const body: CreatePortBody = { network_id: form.networkId };

  const name = form.name.trim();
  if (name) body.name = name;

  const description = form.description.trim();
  if (description) body.description = description;

  const subnetId = form.fixedSubnetId.trim();
  const ip = form.fixedIp.trim();
  if (subnetId || ip) {
    const entry: { subnet_id?: string; ip_address?: string } = {};
    if (subnetId) entry.subnet_id = subnetId;
    if (ip) entry.ip_address = ip;
    body.fixed_ips = [entry];
  }

  if (form.securityGroups.length) body.security_groups = form.securityGroups;

  if (!form.adminStateUp) body.admin_state_up = false;
  if (!form.portSecurityEnabled) body.port_security_enabled = false;

  const vnic = form.vnicType.trim();
  if (vnic && vnic !== "normal") body["binding:vnic_type"] = vnic;

  return body;
}

/* ------------------------------- picker reads ------------------------------ */

const STALE = 5 * 60_000;

export interface UseCreatePortPickersResult {
  networksQ: ReturnType<typeof useQuery<Awaited<ReturnType<typeof neutron.listNetworks>>>>;
  subnetsQ: ReturnType<typeof useQuery<Awaited<ReturnType<typeof neutron.listSubnets>>>>;
  sgQ: ReturnType<typeof useQuery<Awaited<ReturnType<typeof neutron.listSecurityGroups>>>>;
}

/**
 * The three reads CreatePortDialog needs (networks / subnets / security
 * groups), with the `open`-gated `enabled` (the dialog is persistently
 * mounted, so gating on `open` avoids fetching on every Ports page load).
 *
 * Use the create-picker key (full `{ networks }` shape), NOT `qk.ports.networks`
 * — that key is the LIST's id→name join map (use-ports.ts), a different shape.
 */
export function useCreatePortPickers(open: boolean): UseCreatePortPickersResult {
  const { projectId, region } = useScope();

  const networksQ = useQuery({
    queryKey: qk.createPicker("networks", projectId, region),
    queryFn: () => neutron.listNetworks(),
    enabled: open && projectId != null,
    staleTime: STALE,
  });
  const subnetsQ = useQuery({
    queryKey: qk.createPicker("subnets", projectId, region),
    queryFn: () => neutron.listSubnets(),
    enabled: open && projectId != null,
    staleTime: STALE,
  });
  const sgQ = useQuery({
    queryKey: qk.createPicker("security-groups", projectId, region),
    queryFn: () => neutron.listSecurityGroups(),
    enabled: open && projectId != null,
    staleTime: STALE,
  });

  return { networksQ, subnetsQ, sgQ };
}

/* ---------------------------------- hook ---------------------------------- */

/** Per-call hooks the caller wires into the launch (the dialog closes on success). */
export interface CreatePortLaunchOptions {
  /** Runs after a successful create — the dialog uses it to close itself. */
  onSuccess?: () => void;
}

export interface UseCreatePortResult {
  /** Start the create + tracked toast. No-op while a create is in flight. */
  launch: (form: PortCreateForm, opts?: CreatePortLaunchOptions) => void;
  /**
   * Neutron's VERBATIM fault from the last failed create, or null.
   *
   * The tracked toast already carries it, but the dialog stays OPEN on a fault
   * so the operator can fix and retry — and a toast that has auto-dismissed
   * leaves the open form with no statement of what went wrong. The dialog's
   * `submit-error` state draws an inline banner for exactly this. Mirrors
   * `NetworkCreateResult.fault`: RAW message, no framing sentence —
   * `createErrorBody()` frames it for the toast only.
   */
  createError: string | null;
  /** Clear the inline fault — called when the form is resubmitted or reopened. */
  clearCreateError: () => void;
  /** True while the create is in flight — drives the CTA loading/disabled state. */
  isPending: boolean;
}

export function useCreatePortLauncher(): UseCreatePortResult {
  const router = useRouter();
  const queryClient = useQueryClient();
  const [createError, setCreateError] = useState<string | null>(null);
  // Synchronous re-entry guard: `isPending` only flips on the next render, so a
  // same-tick double-click would slip past it — the ref blocks the second call.
  const inFlight = useRef(false);

  const mutation = useMutation<{ id: string }, unknown, PortCreateForm>({
    mutationFn: (form) => {
      const name = form.name.trim() || "port";
      const body = buildPortCreateBody(form);

      const handle = trackOperation<{ id: string }>({
        title: opTitle("pending", { verb: VERBS.create, type: "port", name }),
        resource: { type: "port", name },
        run: async () => {
          const { port } = await neutron.createPort(body);
          return { id: port.id };
        },
        successTitle: opTitle("success", { verb: VERBS.create, type: "port", name }),
        successAction: (data) => ({
          label: "Open port",
          onClick: () => router.push(`/ports/${data.id}`),
        }),
        errorTitle: opTitle("error", { verb: VERBS.create, type: "port", name }),
        // Frame the VERBATIM Neutron fault in the create-error voice
        // (`We couldn't create the port. {fault}` — `docs/UI-CONVENTIONS.md`,
        // "Voice"). That body carries no "(HTTP N)" suffix, so drop the parsed
        // fault code from the failure patch.
        errorMessage: (err) => {
          // The RAW fault feeds the inline banner; the framed one feeds the toast.
          setCreateError(parseOpenStackError(err, "").message || null);
          return createErrorBody("port", parseOpenStackError(err, "").message);
        },
        dropCodeOnOverride: true,
      });
      // The tracked toast already surfaces the fault verbatim; the mutation
      // just needs the terminal state to reset `isPending`/`inFlight`.
      return handle.result;
    },
    onSuccess: () => {
      // Refetch the Ports list so the new row appears; the dialog closes via the
      // per-call `onSuccess` below (create is a dialog, not a route — no navigate).
      void queryClient.invalidateQueries({ queryKey: qk.ports.lists });
    },
    onSettled: () => {
      inFlight.current = false;
    },
  });

  const launch = useCallback(
    (form: PortCreateForm, opts?: CreatePortLaunchOptions) => {
      if (inFlight.current) return;
      inFlight.current = true;
      // A retry starts clean: the banner must not outlive the attempt it describes.
      setCreateError(null);
      mutation.mutate(form, { onSuccess: () => opts?.onSuccess?.() });
    },
    [mutation],
  );

  const clearCreateError = useCallback(() => setCreateError(null), []);

  return { launch, isPending: mutation.isPending, createError, clearCreateError };
}
