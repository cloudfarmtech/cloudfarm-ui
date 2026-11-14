"use client";

/**
 * use-create-server.ts — the Create-Instance flow, as BACKGROUND tracked op(s).
 *
 * There is no provisioning screen. On submit the client navigates away immediately and the
 * create runs as global toast(s) driven by the DETACHED `trackOperation` runner (so the op
 * survives the create page unmounting on navigation).
 *
 * Four shapes:
 *  - SINGLE (key pair, no FIP) → one op "Creating instance {name}" →
 *    poll ACTIVE → "Instance {name} created". 15-min cap — large images /
 *    busy scheduler exceed 10 min. ERROR/UNKNOWN surface `server.fault.message`
 *    ("No valid host was found").
 *  - SINGLE + post-create Floating IP → a CHAINED SECOND op: the create op
 *    resolves "Instance created", THEN "Assigning floating IP" →
 *    "Floating IP {ip} assigned" | the FIP fault (partial-failure copy preserved
 *    — the instance is kept, never rolled back). Two toasts, never one ambiguous.
 *  - BATCH (min/max_count > 1 → reservation_id) → a
 *    light info toast "Creating N instances", POST, then navigate to
 *    `/servers?reservation_id=…` (the list polls per member). No single-resource
 *    poll — Nova returns only a reservation id.
 *  - NO key pair → guarded OUT. The form requires a key pair (root-password
 *    injection is not offered: Nova's change-password action answers 501 when the
 *    hypervisor driver cannot set a password; upstream source; not observed); this
 *    launcher refuses defensively rather than route a keyless single create through
 *    a toast.
 *
 * The pure submit helpers + ready/terminal predicates are exported for unit
 * tests (no React, no network — injected clients / store).
 */

import { useCallback } from "react";
import { useRouter } from "next/navigation";

import * as nova from "@/lib/openstack/nova";
import * as glance from "@/lib/openstack/glance";
import { parseOpenStackError } from "@/lib/openstack/errors";
import { getQueryClient } from "@/lib/query-client";
import { invalidateServerDirectory } from "@/lib/server-directory";
import { qk } from "@/lib/query-keys";
import {
  bulkTitle,
  bulkStateReportTitle,
  opTitle,
  stateReportTitle,
  pollUntilReady,
  trackOperation,
  VERBS,
  createErrorBody,
  type TrackStore,
} from "@/lib/notifications";
import {
  assignFloatingIp,
  type AssignFloatingIpOpts,
} from "@/app/[type]/new/_lib/fip";
import {
  buildServerCreatePayload,
  type ServerCreateForm,
} from "@/app/[type]/new/_lib/server-payload";

/** 15-min hard cap — server create can exceed the generic 10 min. */
const SERVER_CREATE_TIMEOUT_MS = 15 * 60 * 1_000;

/** Post-create floating-IP intent (carried from the form's FIP step). */
export interface CreateServerOpts {
  /** Assign a floating IP once the instance is ACTIVE (chained second op). */
  wantFip?: boolean;
  /** Disambiguate the port when the instance has multiple eligible ports. */
  fipPortId?: string;
  /** Prefer a specific external network for the floating-IP allocation. */
  fipExternalNetworkId?: string;
}

/* ----------------------------- ready / terminal --------------------------- */

/**
 * A freshly created instance is ready when it is ACTIVE with no pending task.
 * (`status ∈ target && OS-EXT-STS:task_state == null` — a null task
 * state proves the build settled, not merely that it momentarily reads ACTIVE.)
 */
export function isServerActive(server: {
  status: string;
  "OS-EXT-STS:task_state": string | null;
}): boolean {
  return server.status === "ACTIVE" && server["OS-EXT-STS:task_state"] == null;
}

/**
 * Settled-bad create state → the surfaced fault (terminal = ERROR /
 * UNKNOWN; a new instance reaching DELETED is also a failure). `fault.message`
 * carries the real cause ("No valid host was found"); `fault.details` is a stack
 * trace and is intentionally omitted.
 */
export function serverCreateFault(server: {
  status: string;
  fault?: { message?: string } | null;
}): string | false {
  const terminal =
    server.status === "ERROR" ||
    server.status === "UNKNOWN" ||
    server.status === "DELETED";
  return terminal ? (server.fault?.message ?? "Instance creation failed.") : false;
}

/* ------------------------------- pure submit ------------------------------ */

/** Build the POST body, injecting `return_reservation_id` for a batch create. */
function buildBody(form: ServerCreateForm, batch: boolean): nova.CreateServerBody {
  const built = buildServerCreatePayload(form);
  // The OS-SCH-HNT:scheduler_hints sibling key is preserved by the spread.
  // Cast: CreateServerBody doesn't model the full server field set / the sibling.
  return {
    ...built,
    server: {
      ...built.server,
      ...(batch ? { return_reservation_id: true } : {}),
    },
  } as unknown as nova.CreateServerBody;
}

/** True when no SSH key pair is set (guarded path — the form already blocks this). */
export function hasNoKeyPair(form: ServerCreateForm): boolean {
  return !form.keyName?.trim();
}

/**
 * Submit a SINGLE instance: best-effort image re-validation (UX, not safety —
 * BUILD→ERROR is still handled by the poll), then POST. Returns the new id.
 * Exported for unit tests with injected clients.
 */
export async function submitSingleServer(
  form: ServerCreateForm,
  deps: {
    createServerFn: typeof nova.createServer;
    getImageFn: (id: string) => Promise<{ status: string }>;
  } = {
    createServerFn: nova.createServer,
    getImageFn: async (id) => ({ status: (await glance.getImage(id)).status }),
  },
): Promise<string> {
  if (form.bootSource === "image" && form.imageRef) {
    const img = await deps.getImageFn(form.imageRef);
    if (img.status !== "active") {
      throw new Error(`Image is not active (current status: ${img.status})`);
    }
  }
  const resp = await deps.createServerFn(buildBody(form, false));
  if ("reservation_id" in resp) {
    throw new Error("Unexpected batch response for a single-instance create.");
  }
  return resp.server.id;
}

/**
 * Submit a BATCH create (`return_reservation_id: true`). Returns the
 * reservation id used to build the filtered list URL. Exported for unit tests.
 */
export async function submitBatchServers(
  form: ServerCreateForm,
  deps: { createServerFn: typeof nova.createServer } = {
    createServerFn: nova.createServer,
  },
): Promise<string> {
  const resp = await deps.createServerFn(buildBody(form, true));
  if (!("reservation_id" in resp)) {
    throw new Error("Expected a reservation id for a batch create.");
  }
  return resp.reservation_id;
}

/** Poll a single instance to ACTIVE (or a terminal fault), 15-min cap. */
function pollServerActive(serverId: string): Promise<void> {
  return pollUntilReady({
    fetch: () => nova.getServer(serverId).then((r) => r.server),
    isReady: isServerActive,
    isTerminalFailure: serverCreateFault,
    timeoutMs: SERVER_CREATE_TIMEOUT_MS,
  });
}

/* ------------------------------- detached runs ---------------------------- */

// A blank name omits the name slot rather than inventing the word "instance".
const srvName = (form: ServerCreateForm): string => form.name.trim();

/** Chained SECOND op: allocate + associate a floating IP after ACTIVE. */
function startFloatingIpAssign(
  serverId: string,
  name: string,
  opts: CreateServerOpts,
  store?: TrackStore,
): void {
  const fipOpts: AssignFloatingIpOpts = {};
  if (opts.fipPortId) fipOpts.portId = opts.fipPortId;
  if (opts.fipExternalNetworkId) fipOpts.externalNetworkId = opts.fipExternalNetworkId;

  trackOperation<string>(
    {
      title: opTitle("pending", {
        verb: VERBS.assign,
        type: "floating-ips",
        connector: "to",
        targetType: "servers",
        targetName: name,
      }),
      resource: { type: "server", id: serverId, name },
      run: async () => {
        // The assignment needs a port carrying a fixed IP, which Nova has not
        // allocated at 202 — `assignFloatingIp` would fail outright with "No
        // port with a fixed IP found on this instance". So the readiness wait
        // lives HERE: it is this operation's own prerequisite, and this
        // operation's toast stays live for it.
        // A build that ends in ERROR rejects here and surfaces the Nova fault.
        await pollServerActive(serverId);
        // assignFloatingIp never throws — it resolves {ok:false,error}. Convert
        // a non-ok result into a throw so the op lands on the error toast.
        const res = await assignFloatingIp(serverId, fipOpts);
        if (!res.ok) throw new Error(res.error);
        return res.ip;
      },
      successTitle: (ip) =>
        opTitle("success", {
          verb: VERBS.assign,
          type: "floating-ips",
          name: ip,
          connector: "to",
          targetType: "servers",
          targetName: name,
        }),
      errorTitle: opTitle("error", {
        verb: VERBS.assign,
        type: "floating-ips",
        connector: "to",
        targetType: "servers",
        targetName: name,
      }),
      // Partial-failure framing: the create itself was accepted and is not
      // rolled back — only the public-IP step failed. Stated without claiming
      // the build finished, since this op also covers the wait for it.
      errorMessage: (err) =>
        `Instance ${name} was created, but floating IP assignment failed: ${
          err instanceof Error ? err.message : String(err)
        }`,
      onSuccess: () => {
        void getQueryClient().invalidateQueries({ queryKey: qk.vms.all });
      },
    },
    store,
  ).result.catch(() => {
    /* surfaced on the error toast */
  });
}

/**
 * The batch-create success toast BODY. A full-sentence toast body ends with a
 * period (docs/UI-CONVENTIONS.md, "Notifications"). Exported so the punctuation is
 * unit-asserted rather than buried in the launcher closure.
 */
export const BATCH_CREATE_SUCCESS_BODY = "Track build status in the Instances list.";

/**
 * Detached SINGLE create: op "Creating Instance {name}" → `Instance “{name}” is
 * being created`, with a CHAINED floating-IP op when requested (that op owns the
 * wait for ACTIVE, which its assignment step requires). Pure of React — safe to
 * call right before navigating away.
 */
export function startSingleServerCreate(
  form: ServerCreateForm,
  opts: CreateServerOpts,
  store?: TrackStore,
  successAction?: (id: string) => { label: string; onClick: () => void },
): void {
  const name = srvName(form);
  const create = trackOperation<string>(
    {
      title: opTitle("pending", { verb: VERBS.create, type: "servers", name }),
      resource: { type: "server", name },
      run: () => submitSingleServer(form),
      // Nova returns the instance in BUILD. Acceptance is the terminal outcome;
      // the Instances table's status column carries the build.
      terminal: "accepted",
      successTitle: stateReportTitle(VERBS.create, { type: "servers", name }),
      errorTitle: opTitle("error", { verb: VERBS.create, type: "servers", name }),
      // Frame the VERBATIM Nova fault (or the poll-terminal error-state fault,
      // whose bare sentence becomes the fault clause) in the create-error voice.
      errorMessage: (err) => createErrorBody("servers", parseOpenStackError(err).message),
      dropCodeOnOverride: true,
      successAction,
      onSuccess: () => {
        void getQueryClient().invalidateQueries({ queryKey: qk.vms.all });
        void invalidateServerDirectory(getQueryClient());
      },
    },
    store,
  );

  if (opts.wantFip) {
    create.result
      .then((serverId) => startFloatingIpAssign(serverId, name, opts, store))
      .catch(() => {
        /* create failed → its own toast; the FIP step is correctly skipped */
      });
  } else {
    create.result.catch(() => {
      /* surfaced on the error toast */
    });
  }
}

/* --------------------------------- hook ----------------------------------- */

/**
 * The Create-Instance launcher the form uses. Returns `launch(form, opts)` that
 * fires the detached tracked op(s) and navigates — no provisioning screen.
 *  - batch  → POST, then navigate to the reservation-filtered list.
 *  - single → start the op, then navigate to the Instances list.
 *  - no secret (guarded) → refuse (the form already blocks this).
 */
export function useServerCreateLauncher(): (
  form: ServerCreateForm,
  opts?: CreateServerOpts,
) => void {
  const router = useRouter();
  return useCallback(
    (form: ServerCreateForm, opts: CreateServerOpts = {}) => {
      const name = srvName(form);
      const isBatch = (form.count ?? 1) > 1;

      // Guard (defense in depth): a keyless single create would leave the
      // instance with no way to authenticate into it. The form's CTA already
      // blocks this; refuse rather than navigate through anyway.
      if (!isBatch && hasNoKeyPair(form)) {
        trackOperation<never>({
          title: opTitle("pending", { verb: VERBS.create, type: "servers", name }),
          resource: { type: "server", name },
          run: async () => {
            throw new Error("Select an SSH key pair before creating an instance.");
          },
          errorTitle: opTitle("error", { verb: VERBS.create, type: "servers", name }),
        }).result.catch(() => {
          /* surfaced on the error toast; stay on the form */
        });
        return;
      }

      if (isBatch) {
        const count = form.count ?? 1;
        trackOperation<string>({
          title: bulkTitle("pending", { verb: VERBS.create, count, type: "servers" }),
          resource: { type: "server", name },
          run: () => submitBatchServers(form),
          // A reservation id is all a batch POST returns — not one built
          // instance, so the op settles on acceptance.
          terminal: "accepted",
          successTitle: bulkStateReportTitle(VERBS.create, { count, type: "servers" }),
          errorTitle: bulkTitle("error", { verb: VERBS.create, count, type: "servers" }),
          successDescription: BATCH_CREATE_SUCCESS_BODY,
          onSuccess: () => {
            void getQueryClient().invalidateQueries({ queryKey: qk.vms.all });
            void invalidateServerDirectory(getQueryClient());
          },
        })
          .result.then((reservationId) => {
            router.push(
              `/servers?reservation_id=${encodeURIComponent(reservationId)}`,
            );
          })
          .catch(() => {
            /* surfaced on the error toast; stay on the form */
          });
        return;
      }

      startSingleServerCreate(form, opts, undefined, (id) => ({
        label: "Open instance",
        onClick: () => router.push(`/servers/${id}`),
      }));
      router.push("/servers");
    },
    [router],
  );
}
