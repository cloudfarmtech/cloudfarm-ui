"use client";

/**
 * use-create-router.ts — the Create-Router flow as a tracked sonner operation.
 *
 * Neutron's router create is SYNCHRONOUS (201 returns the resource — no BUILD→
 * ACTIVE poll), so this drives the operation via the DETACHED `trackOperation`
 * runner, which outlives the component that started it.
 *
 * The dialog does NOT close on submit — it closes on SUCCESS, through the
 * launch option. The open dialog has `submitting` and `submit-error` states,
 * and a caller that closes on submit renders neither.
 *
 * Transport: DIRECT to Neutron via the proxy + X-Auth-Token (skyline
 * `/extension/*` is read-only). No raw fetch in components.
 *
 * On success the tracked toast offers an "Add an interface" action deep-linking to
 * the NEW router's detail Interfaces table (`/routers/{id}#interfaces`) — fed the
 * real created id — and the ["routers","list"] query tree is invalidated.
 */

import { useCallback, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";

import * as neutron from "@/lib/openstack/neutron";
import { parseOpenStackError } from "@/lib/openstack/errors";
import { trackOperation, opTitle, VERBS, createErrorBody } from "@/lib/notifications";
import { qk } from "@/lib/query-keys";

/* ------------------------------- payload shape ---------------------------- */

/** The create-router form values the modal collects. */
export interface RouterCreateForm {
  name: string;
  adminStateUp: boolean;
  description: string;
  /** Selected external network id, or "" for no gateway. */
  externalNetwork: string;
  enableSnat: boolean;
  /** Parsed external fixed IPs ([] = auto-assign). */
  externalFixedIps: string[];
  /** Admin session — forwards the DVR / HA / flavor block. */
  admin: boolean;
  distributed: boolean;
  ha: boolean;
  /** Router flavor id/name, or "" for the default. */
  flavor: string;
}

/**
 * Map the create-router form → the Neutron `POST /v2.0/routers` body. The
 * `external_gateway_info` block is included ONLY when a gateway network is picked;
 * the admin-only DVR / HA / flavor fields only when the session is admin. Pure —
 * exported for unit tests.
 */
export function buildRouterCreateBody(form: RouterCreateForm): neutron.CreateRouterBody {
  const body: neutron.CreateRouterBody = {
    name: form.name.trim(),
    admin_state_up: form.adminStateUp,
  };
  const desc = form.description.trim();
  if (desc) body.description = desc;

  if (form.externalNetwork) {
    const gw: neutron.ExternalGatewayInfo = {
      network_id: form.externalNetwork,
    };
    // enable_snat is admin-only in Neutron (policy
    // create_router:external_gateway_info:enable_snat = rule:admin_only) — send
    // it only for admins, else members 403 on create-with-gateway.
    if (form.admin) gw.enable_snat = form.enableSnat;
    if (form.externalFixedIps.length) {
      gw.external_fixed_ips = form.externalFixedIps.map((ip) => ({ ip_address: ip }));
    }
    body.external_gateway_info = gw;
  }

  if (form.admin) {
    body.distributed = form.distributed;
    body.ha = form.ha;
    if (form.flavor) body.flavor_id = form.flavor;
  }

  return body;
}

/**
 * The create-ERROR toast BODY: calm first-person-plural framing wrapping the
 * VERBATIM backend mutation fault — `We couldn't create the router. {fault}`
 * (`docs/UI-CONVENTIONS.md`, "Voice"). The fault is surfaced verbatim
 * (`CONTRIBUTING.md`, "Required states"); this line only frames it. Calm
 * same-voice fallback when the backend gave no usable message. Pure export so
 * the wording is unit-asserted.
 */
export function routerCreateErrorBody(fault?: string): string {
  return createErrorBody("routers", fault);
}

/* ---------------------------------- hook ---------------------------------- */

export interface CreateRouterLaunchOptions {
  /** Fired once the create SUCCEEDS — the dialog closes here, not on submit. */
  onSuccess?: () => void;
}

export interface UseCreateRouterResult {
  /**
   * Start the create + tracked toast (detached).
   *
   * The dialog stays open until `onSuccess` fires. The OPEN dialog has both a
   * `submitting` and a `submit-error` state, and neither can render if the
   * caller closes on submit: the spinner never appears, and a fault lands on a
   * dialog that is already gone.
   */
  launch: (form: RouterCreateForm, opts?: CreateRouterLaunchOptions) => void;
  /**
   * Neutron's VERBATIM fault from the last failed create, or null.
   *
   * The tracked toast already carries it, but the dialog stays OPEN on a fault
   * so the operator can fix and retry — and a toast that has auto-dismissed
   * leaves the open form with no statement of what went wrong. The dialog's
   * `submit-error` state draws an inline banner for exactly this. RAW message,
   * no framing sentence — `routerCreateErrorBody()` frames it for the toast only.
   */
  createError: string | null;
  /** Clear the inline fault — called when the form is resubmitted or reopened. */
  clearCreateError: () => void;
  /** True while the create is in flight — drives the dialog's `submitting` state. */
  isPending: boolean;
}

export function useCreateRouterLauncher(): UseCreateRouterResult {
  const router = useRouter();
  const queryClient = useQueryClient();
  const [createError, setCreateError] = useState<string | null>(null);
  const [isPending, setIsPending] = useState(false);
  // Synchronous re-entry guard: `isPending` only flips on the next render, so a
  // same-tick double-click would slip past it — the ref blocks the second call.
  const inFlight = useRef(false);

  const launch = useCallback(
    (form: RouterCreateForm, opts?: CreateRouterLaunchOptions) => {
      if (inFlight.current) return;
      inFlight.current = true;
      setIsPending(true);
      // A retry starts clean: the banner must not outlive the attempt it describes.
      setCreateError(null);
      const name = form.name.trim() || "router";
      const body = buildRouterCreateBody(form);

      const handle = trackOperation<{ id: string }>({
        title: opTitle("pending", { verb: VERBS.create, type: "routers", name }),
        resource: { type: "routers", name },
        run: async () => {
          const { router: created } = await neutron.createRouter(body);
          return { id: created.id };
        },
        successTitle: opTitle("success", { verb: VERBS.create, type: "routers", name }),
        successAction: (data) => ({
          label: "Add an interface",
          onClick: () => router.push(`/routers/${data.id}#interfaces`),
        }),
        errorTitle: opTitle("error", { verb: VERBS.create, type: "routers", name }),
        // Frame the VERBATIM Neutron fault in the create-error voice. That body
        // carries no "(HTTP N)" suffix, so drop the parsed fault code from the
        // failure patch (else the toaster appends it to the body).
        errorMessage: (err) => {
          // The RAW fault feeds the inline banner; the framed one feeds the toast.
          setCreateError(parseOpenStackError(err, "").message || null);
          return routerCreateErrorBody(parseOpenStackError(err, "").message);
        },
        dropCodeOnOverride: true,
        onSuccess: () => {
          void queryClient.invalidateQueries({ queryKey: qk.routers.lists });
        },
      });
      handle.result.then(
        () => { inFlight.current = false; setIsPending(false); opts?.onSuccess?.(); },
        () => {
          /* the error toast and the inline banner already surfaced the failure */
          inFlight.current = false;
          setIsPending(false);
        },
      );
    },
    [router, queryClient],
  );

  const clearCreateError = useCallback(() => setCreateError(null), []);

  return { launch, createError, clearCreateError, isPending };
}
