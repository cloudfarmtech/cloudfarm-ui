"use client";

/**
 * use-create-network.ts — the Create-Network flow as a tracked sonner operation.
 *
 * Neutron's network + subnet creates are SYNCHRONOUS (201 returns the resource —
 * no BUILD→ACTIVE poll like Cinder/Nova), so this drives the global operations
 * store directly (start → processing → succeed | fail) rather than wrapping a
 * pollUntilReady runner. The shape still mirrors use-create-volume + the tracked
 * lifecycle the rest of the app uses (see use-network-actions.ts).
 *
 * SEQUENTIAL create (a subnet-less network can't give instances IPs, so the
 * screen bundles the first subnet):
 *
 *   1. POST {neutron}/v2.0/networks          (network FIRST)
 *   2. if a subnet was requested → POST {neutron}/v2.0/subnets with the new
 *      network's id (subnet SECOND, only after the network exists)
 *
 * Three outcomes drive the ONE tracked toast — copy follows
 * `docs/UI-CONVENTIONS.md`, "Notifications":
 *
 *   - success      → "Network created" — "{name} and its subnet are ready."
 *                    (or "{name} is ready — no subnet yet." when subnet skipped)
 *   - network-error→ "Network creation failed" — nothing was created; STAY on the
 *                    form so the operator can fix and retry.
 *   - subnet-error → "Failed to create Subnet on {name}" — the network genuinely
 *                    EXISTS with no subnet (never orphan-confuse); STAY where the
 *                    operator is and offer an "Open network" deep-link action to
 *                    its detail page rather than auto-navigating.
 *
 * On full success and on the subnet-error partial (the network exists either way)
 * the ["networks","list"] query tree is invalidated. Full success navigates to the
 * list; the subnet-error partial does NOT navigate (deep-link action instead), and
 * a total network failure keeps the user on the create form.
 *
 * Transport: DIRECT to Neutron via the proxy + X-Auth-Token (skyline
 * `/extension/*` is read-only). No raw fetch in components (CONTRIBUTING.md,
 * "API and transport"): the screen calls this hook's launcher, which runs
 * through a TanStack mutation.
 */

import { useCallback } from "react";
import { useRouter } from "next/navigation";
import { useMutation, useQueryClient } from "@tanstack/react-query";

import * as neutron from "@/lib/openstack/neutron";
import { parseOpenStackError } from "@/lib/openstack/errors";
import { useOperationsStore, opTitle, VERBS, createErrorBody } from "@/lib/notifications";
import { qk } from "@/lib/query-keys";

/* ------------------------------- payload shape ---------------------------- */

/**
 * The bundled first-subnet the create screen assembles (already in Neutron wire
 * shape, minus `network_id` — the hook fills that from the created network).
 */
export interface NetworkCreateSubnet {
  name?: string;
  /** 4 or 6 — the screen passes `Number(ipVersion)`. */
  ip_version: number;
  cidr: string;
  gateway_ip?: string;
  enable_dhcp: boolean;
  dns_nameservers: string[];
  allocation_pools: Array<{ start: string; end: string }>;
  host_routes: Array<{ destination: string; nexthop: string }>;
  /** IPv6 only — the screen sends these only when ip_version === 6. */
  ipv6_address_mode?: string;
  ipv6_ra_mode?: string;
}

/** The full payload the NetworksCreateClient hands to `launch`. */
export interface NetworkCreatePayload {
  network: neutron.CreateNetworkBody;
  /** `null` when the operator unchecked "Create subnet". */
  subnet: NetworkCreateSubnet | null;
}

/** A "no IPv6 mode" sentinel from the screen's select — never sent to Neutron. */
const NO_IPV6_MODE = "(none)";

/** Drop the "(none)" sentinel; otherwise pass the mode through. */
function ipv6Mode(value: string | undefined): string | undefined {
  return value && value !== NO_IPV6_MODE ? value : undefined;
}

/** Map the screen's bundled subnet → the Neutron `POST /v2.0/subnets` body. */
export function buildSubnetBody(
  s: NetworkCreateSubnet,
  networkId: string,
): neutron.CreateSubnetBody {
  return {
    network_id: networkId,
    ip_version: s.ip_version === 6 ? 6 : 4,
    cidr: s.cidr,
    name: s.name,
    gateway_ip: s.gateway_ip,
    enable_dhcp: s.enable_dhcp,
    dns_nameservers: s.dns_nameservers.length ? s.dns_nameservers : undefined,
    allocation_pools: s.allocation_pools.length ? s.allocation_pools : undefined,
    host_routes: s.host_routes.length ? s.host_routes : undefined,
    ipv6_address_mode: ipv6Mode(s.ipv6_address_mode),
    ipv6_ra_mode: ipv6Mode(s.ipv6_ra_mode),
  };
}

/**
 * The create-success toast BODY. A full-sentence toast body ends with a period
 * (`docs/UI-CONVENTIONS.md`, "Notifications"). Kept a pure export so the
 * punctuation is unit-asserted rather than buried in the mutation closure.
 */
export function networkCreateSuccessBody(name: string, makesSubnet: boolean): string {
  return makesSubnet
    ? `${name} and its subnet are ready.`
    : `${name} is ready — no subnet yet.`;
}

/**
 * The create-ERROR toast BODY: calm first-person-plural framing wrapping the
 * VERBATIM backend mutation fault — `We couldn't create the network. {fault}`
 * (`docs/UI-CONVENTIONS.md`, "Voice"). The fault is surfaced verbatim
 * (`CONTRIBUTING.md`, "Required states") — this line only frames it; it never
 * names the service or invents a cause. When the backend gave no usable
 * message, a calm same-voice fallback.
 * Pure export so the wording is unit-asserted rather than buried in the closure.
 */
export function networkCreateErrorBody(fault?: string): string {
  return createErrorBody("networks", fault);
}

/**
 * The PARTIAL-failure toast body: the network was created, the subnet was not.
 *
 * The reason is Neutron's own, verbatim (`CONTRIBUTING.md`, "Required states"):
 * a backend fault is passed through even when it is generic or useless — there
 * is no fault-rewriting layer.
 *
 * The line never guesses a cause such as `(CIDR overlap / quota)`: a
 * `400 Invalid input for dns_nameservers. Reason: 'not-an-ip' is not a valid IP
 * address.` would otherwise reach the operator named as two causes that have
 * nothing to do with what they typed. The rest of the message is true and
 * useful — the network really does exist with no subnet, and really can be
 * fixed from its detail page.
 *
 * Pure export so the wording is unit-asserted rather than buried in the
 * mutation closure, exactly like the two bodies above.
 */
export function subnetCreateErrorBody(name: string, fault?: string | null): string {
  const reason = fault?.trim();
  return `${name} was created, but its subnet failed.${reason ? ` ${reason}` : ""} The network exists with no subnet — add one from its detail page.`;
}

/**
 * AZ hints for the create-network body: the selected AZ names, or `undefined`
 * when none are chosen — Neutron never sees an empty `availability_zone_hints`
 * array. Create-only (never sent on edit). Pure export so the omit-when-empty
 * gate is unit-asserted rather than buried in the dialog's submit closure.
 */
export function azHintsForCreate(azHints: string[]): string[] | undefined {
  return azHints.length ? azHints : undefined;
}

/* -------------------------------- outcomes -------------------------------- */

export type NetworkCreateOutcome = "success" | "network-error" | "subnet-error";

export interface NetworkCreateResult {
  outcome: NetworkCreateOutcome;
  /** The created network's id (absent only on a total network failure). */
  id?: string;
  /** Neutron's verbatim fault message — set only on "network-error", so the
   *  caller (CreateNetworkDialog) can surface it inline while keeping the form
   *  open. This is the RAW message (no framing sentence) — the framed
   *  `networkCreateErrorBody` wrapper is for the toast body only. */
  fault?: string;
}

/* ---------------------------------- hook ---------------------------------- */

export interface UseNetworkCreateResult {
  /** Start the sequential create + tracked toast. Resolves once the outcome is
   *  known (the mutationFn never rejects — every branch returns a
   *  `NetworkCreateResult`) so the caller can decide whether to close the
   *  dialog: close on "success"/"subnet-error" (the network exists either
   *  way), stay open + show `fault` on "network-error" (nothing was created). */
  launch: (payload: NetworkCreatePayload) => Promise<NetworkCreateResult>;
  /** True while the create is in flight — drives the CTA loading/disabled state. */
  isPending: boolean;
}

/**
 * The Create-Network launcher the form uses. Runs the sequential network→subnet
 * create through a TanStack mutation, drives the single tracked toast, and
 * navigates on the two outcomes where the network exists.
 */
export function useNetworkCreateLauncher(): UseNetworkCreateResult {
  const router = useRouter();
  const queryClient = useQueryClient();

  const mutation = useMutation<NetworkCreateResult, never, NetworkCreatePayload>({
    mutationFn: async (payload) => {
      const name = payload.network.name.trim() || "network";
      const makesSubnet = payload.subnet != null;

      const store = useOperationsStore.getState();
      const opId = store.start({
        title: opTitle("pending", { verb: VERBS.create, type: "networks", name }),
        description: `${name} — ${
          makesSubnet ? "creating network, then its subnet…" : "creating network…"
        }`,
        resource: { type: "network", name },
      });
      store.setProcessing(opId);

      // 1. POST network FIRST. A failure here created nothing — stay on the form.
      let networkId: string;
      try {
        const { network } = await neutron.createNetwork(payload.network);
        networkId = network.id;
      } catch (err) {
        const fault = parseOpenStackError(err, "").message || undefined;
        store.fail(
          opId,
          networkCreateErrorBody(fault),
          { title: opTitle("error", { verb: VERBS.create, type: "networks", name }) },
        );
        return { outcome: "network-error", fault };
      }

      // 2. POST subnet SECOND (only if requested), pinned to the new network.
      if (makesSubnet && payload.subnet) {
        try {
          await neutron.createSubnet(buildSubnetBody(payload.subnet, networkId));
        } catch (err) {
          // The network EXISTS — never orphan-confuse. Stay on the form and
          // deep-link, never auto-navigate on a partial create: keep the operator where
          // they are and offer an "Open network" action to its detail page, rather
          // than silently routing away. Title carries the network via the "on
          // {name}" connector (Title-case "Subnet" per the notification grammar).
          //
          // The REASON is Neutron's, verbatim — see `subnetCreateErrorBody`.
          store.fail(
            opId,
            subnetCreateErrorBody(name, parseOpenStackError(err, "").message),
            {
              title: opTitle("error", {
                verb: VERBS.create,
                type: "subnet",
                connector: "on",
                targetName: name,
              }),
              action: {
                label: "Open network",
                onClick: () => router.push(`/networks/${networkId}`),
              },
            },
          );
          void queryClient.invalidateQueries({ queryKey: qk.networks.lists });
          return { outcome: "subnet-error", id: networkId };
        }
      }

      // 3. Full success.
      store.succeed(opId, {
        title: opTitle("success", { verb: VERBS.create, type: "networks", name }),
        description: networkCreateSuccessBody(name, makesSubnet),
        action: {
          label: "Open network",
          onClick: () => router.push(`/networks/${networkId}`),
        },
      });
      void queryClient.invalidateQueries({ queryKey: qk.networks.lists });
      router.push("/networks");
      return { outcome: "success", id: networkId };
    },
  });

  const launch = useCallback(
    (payload: NetworkCreatePayload) => mutation.mutateAsync(payload),
    [mutation],
  );

  return { launch, isPending: mutation.isPending };
}
