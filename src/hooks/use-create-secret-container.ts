"use client";

/**
 * use-create-secret-container.ts — the write behind
 * `CreateSecretContainerDialog` (`POST /v1/containers`).
 *
 * Transport: DIRECT to Barbican via the proxy + X-Auth-Token.
 *
 * Mirrors `use-create-secret` exactly — same detached `trackOperation` runner,
 * same synchronous re-entry guard, same split between a fault the toast owns
 * and one a field owns. It returns synchronously so the dialog stays open and
 * responsive while the toast carries the lifecycle, and the dialog closes from
 * the write's own success rather than from submit (`keepOpenOnSubmit`).
 *
 * THE DIALOG STAYS OPEN ON FAILURE, and here that is load-bearing rather than
 * conventional. The likeliest rejection on this call is a stale reference:
 * Barbican answers `Secret provided for '<name>' doesn't exist.` when a
 * referenced secret has been deleted, belongs to another project, or has merely
 * PASSED ITS EXPIRATION — the lookup carries the same expiration filter that
 * makes an expired secret vanish from the list, so all three are one answer.
 * Closing the dialog would discard every reference the operator picked in order
 * to report that one of them went stale, and there would be nothing left to
 * retry with. See `createContainer` in src/lib/openstack/barbican.ts.
 *
 * Create is SYNCHRONOUS and a container has exactly one status, so there is
 * nothing to poll: the 201 means it exists and is ACTIVE.
 */

import { useCallback, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";

import { createContainer, type BarbicanContainerCreateBody } from "@/lib/openstack/barbican";
import { ApiError } from "@/lib/api";
import { trackOperation, opTitle, VERBS, createErrorBody } from "@/lib/notifications";
import { formatFault, parseOpenStackError } from "@/lib/openstack/errors";
import { hasService } from "@/lib/openstack/catalog";
import { shortId } from "@/lib/format";
import { qk } from "@/lib/query-keys";
import { containerCreateErrorField } from "@/app/[type]/_components/_lib/secret-container-create";
import { KEY_MANAGER_CATALOG_MISSING_MESSAGE } from "@/app/[type]/_components/key-manager-config";

export interface CreatedSecretContainer {
  id: string;
  /** What the toast called it — the name, or the short id when nameless. */
  label: string;
}

/** A rejection Barbican attributed to one reference the operator can see. */
export interface CreateContainerRefFault {
  /** Verbatim fault, formatted for inline display ("… (HTTP 404)"). */
  message: string;
  /** The reference name Barbican named — the row or slot to revisit. */
  refName: string;
}

export interface CreateContainerLaunchOptions {
  /** Fired once the create SUCCEEDS — the dialog closes here, not on submit. */
  onSuccess?: (container: CreatedSecretContainer) => void;
  /**
   * Fired ONLY when the rejection names a reference the operator can see. The
   * dialog drives its own inline per-row/per-slot error from this. Never fired
   * for a fault no field owns — the dialog-level region covers those.
   */
  onRefFault?: (fault: CreateContainerRefFault) => void;
}

export interface UseCreateSecretContainerResult {
  launch: (body: BarbicanContainerCreateBody, opts?: CreateContainerLaunchOptions) => void;
  /** True while the create is in flight — drives the dialog's `pending` lock. */
  isPending: boolean;
}

export function useCreateSecretContainer(): UseCreateSecretContainerResult {
  const queryClient = useQueryClient();
  const [isPending, setIsPending] = useState(false);
  // Synchronous re-entry guard: `isPending` only flips on the next render, so a
  // same-tick double-click would slip past it.
  const inFlight = useRef(false);

  const launch = useCallback(
    (body: BarbicanContainerCreateBody, opts?: CreateContainerLaunchOptions) => {
      if (inFlight.current) return;
      inFlight.current = true;
      setIsPending(true);

      // The form requires a name, unlike the secrets form where nameless is the
      // normal case — so `awaitingName` is not needed here. The `shortId`
      // fallback below is still kept: `buildContainerCreateBody` omits a blank
      // name rather than sending `""`, and a future caller could reach this
      // without the dialog's own rule.
      const name = body.name?.trim() || undefined;

      const handle = trackOperation<CreatedSecretContainer>({
        title: opTitle("pending", {
          verb: VERBS.create,
          type: "secret-containers",
          name,
          awaitingName: !name,
        }),
        resource: { type: "secret-containers", name },
        run: async () => {
          const { id } = await createContainer(body);
          const label = body.name?.trim() || shortId(id);
          return { id, label };
        },
        successTitle: (data) =>
          opTitle("success", { verb: VERBS.create, type: "secret-containers", name: data.label }),
        errorTitle: opTitle("error", { verb: VERBS.create, type: "secret-containers", name }),
        errorMessage: (err) => {
          if (err instanceof ApiError) {
            // Barbican's faults are flat (`{code, title, description}`), which
            // `errors.ts` parses. The stale-reference 404 is the one fault a
            // field owns; everything else is a drift between our rules and the
            // service's and belongs in the dialog-level region.
            const parsed = parseOpenStackError(err);
            const ref = containerCreateErrorField(parsed.message);
            if (ref) {
              opts?.onRefFault?.({ message: formatFault(parsed), refName: ref.refName });
            }
            return createErrorBody("secret-containers", parsed.message);
          }
          // Not a service fault. The one failure that lands here is
          // `serviceBase()`'s catalog miss, whose text names the service
          // codename and an endpoint path — both barred from user copy. It
          // throws the same code-less Error for a region with no key manager
          // AND for a session with no active project, so the catalog probe
          // decides which of the two the operator is told about.
          const message = hasService("barbican")
            ? "Please try again."
            : KEY_MANAGER_CATALOG_MISSING_MESSAGE;
          return createErrorBody("secret-containers", message);
        },
        dropCodeOnOverride: true,
        onSuccess: () => {
          void queryClient.invalidateQueries({ queryKey: qk.secretContainers.all });
        },
      });

      handle.result.then(
        (data) => {
          inFlight.current = false;
          setIsPending(false);
          opts?.onSuccess?.(data);
        },
        () => {
          inFlight.current = false;
          setIsPending(false);
        },
      );
    },
    [queryClient],
  );

  return { launch, isPending };
}
