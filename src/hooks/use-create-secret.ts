"use client";

/**
 * use-create-secret.ts — the create behind `/key-manager`'s
 * `CreateSecretDialog`, driven as a tracked sonner operation. No raw fetch in
 * components (CONTRIBUTING.md, "API and transport"); the write goes to Barbican
 * through the proxy + X-Auth-Token. Follows `use-create-router.ts`'s shape:
 * `launch()` starts the DETACHED `trackOperation` runner and returns
 * synchronously so the dialog can stay open and responsive while the toast
 * carries the lifecycle.
 *
 * Transport: DIRECT to Barbican. One call: `POST /v1/secrets` with the payload
 * inline. There is no second call and no poll — Barbican sets `ACTIVE`
 * unconditionally at construction, so the 201 IS the settled resource and the
 * operation keeps the default `terminal: "success"` (never "accepted").
 *
 * Every failure — Barbican's own 500 (a misconfigured crypto plugin; see
 * `createSecret` in src/lib/openstack/barbican.ts) and a field-attributed 400
 * alike — surfaces through the SAME tracked-toast lifecycle every other
 * resource's create uses, not a dialog-level banner. `errorTitle`,
 * `errorMessage` and `dropCodeOnOverride` mirror `use-create-router.ts`
 * exactly. The dialog stays open on failure (`keepOpenOnSubmit` in
 * `CreateSecretDialog`) so a pasted certificate is never thrown away, and it
 * renders a FIELD-attributed rejection inline —
 * `onFieldFault` is the side-effect seam that carries that one case back to the
 * dialog's own `fault`/`faultField` state, the same role `errorMessage`'s
 * `setCreateError` plays in `use-create-router.ts`. A fault with no field
 * attribution sets nothing in the dialog; the toast is the only place it shows.
 *
 * Because `trackOperation` starts the pending toast synchronously — before the
 * response exists — there is no way to defer the toast until we know whether
 * Barbican will attribute the fault to a field. A field-attributed 400 is
 * therefore shown BOTH inline and on the toast, exactly like
 * `use-create-router.ts`. `ImportKeyPairDialog` holds every fault inline only.
 *
 * On success the `["key-manager"]` query tree is invalidated so the list picks
 * the new row up. `qk.secretContainers` is deliberately NOT invalidated: the
 * two collections are independent, and creating a secret cannot change a
 * container.
 */

import { useCallback, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";

import { createSecret, type BarbicanSecretCreateBody } from "@/lib/openstack/barbican";
import { ApiError } from "@/lib/api";
import { trackOperation, opTitle, VERBS, createErrorBody } from "@/lib/notifications";
import { formatFault, parseOpenStackError } from "@/lib/openstack/errors";
import { hasService } from "@/lib/openstack/catalog";
import { shortId } from "@/lib/format";
import { qk } from "@/lib/query-keys";
import { secretCreateErrorField, type SecretCreateField } from "@/app/[type]/_components/_lib/secret-create";
import { KEY_MANAGER_CATALOG_MISSING_MESSAGE } from "@/app/[type]/_components/key-manager-config";

export interface CreatedSecret {
  id: string;
  /** What the toast called it — the name, or the short id when nameless. */
  label: string;
}

/** A rejection Barbican attributed to a field the operator can see. */
export interface CreateSecretFieldFault {
  /** Verbatim fault, formatted for inline display ("… (HTTP 400)"). */
  message: string;
  field: SecretCreateField;
}

export interface CreateSecretLaunchOptions {
  /** Fired once the create SUCCEEDS — the dialog closes here, not on submit. */
  onSuccess?: (secret: CreatedSecret) => void;
  /**
   * Fired ONLY when the rejection names a field the operator can see. The
   * dialog uses this to drive its own inline `fault`/`faultField` state
   * (`serverError()`, `aria-invalid`) — never fired for a dialog-level fault
   * (the deployment's 500, the catalog miss), which the toast alone covers.
   */
  onFieldFault?: (fault: CreateSecretFieldFault) => void;
}

export interface UseCreateSecretResult {
  /** Start the create + tracked toast (detached). See the file header. */
  launch: (body: BarbicanSecretCreateBody, opts?: CreateSecretLaunchOptions) => void;
  /** True while the create is in flight — drives the dialog's `submitting` state. */
  isPending: boolean;
}

export function useCreateSecret(): UseCreateSecretResult {
  const queryClient = useQueryClient();
  const [isPending, setIsPending] = useState(false);
  // Synchronous re-entry guard: `isPending` only flips on the next render, so a
  // same-tick double-click would slip past it — the ref blocks the second call.
  const inFlight = useRef(false);

  const launch = useCallback(
    (body: BarbicanSecretCreateBody, opts?: CreateSecretLaunchOptions) => {
      if (inFlight.current) return;
      inFlight.current = true;
      setIsPending(true);

      // A secret may be nameless — Barbican requires no name and enforces no
      // uniqueness. Unlike `use-create-router.ts`'s `|| "router"` fallback
      // (dead code there — Name is required on that form), nameless is the
      // NORMAL case here, so a synthesized filler word would read as broken
      // copy on every unnamed create ("Creating Secret secret"). `opTitle`'s
      // own `awaitingName` option is for exactly this: omit the name slot
      // while pending/erroring and trail an ellipsis.
      // The created id isn't known yet at launch, so pending/error read
      // "Creating Secret…" / "Failed to create Secret" for a nameless secret.
      const name = body.name?.trim() || undefined;

      const handle = trackOperation<CreatedSecret>({
        title: opTitle("pending", {
          verb: VERBS.create,
          type: "key-manager",
          name,
          awaitingName: !name,
        }),
        resource: { type: "key-manager", name },
        run: async () => {
          const { id } = await createSecret(body);
          // The toast must never read "Created Secret " with nothing after
          // it, so a nameless secret falls back to the short id, same as the
          // Name cell and the delete gate.
          const label = body.name?.trim() || shortId(id);
          return { id, label };
        },
        // Success title is resolved from the RUN DATA, so a nameless secret's
        // success toast still names it by the short id even though
        // the pending/error titles above could only omit the name.
        successTitle: (data) =>
          opTitle("success", { verb: VERBS.create, type: "key-manager", name: data.label }),
        errorTitle: opTitle("error", { verb: VERBS.create, type: "key-manager", name }),
        errorMessage: (err) => {
          if (err instanceof ApiError) {
            // Barbican's own words, verbatim — its faults are flat
            // (`{code, title, description}`) and `errors.ts` parses that envelope.
            const parsed = parseOpenStackError(err);
            const field = secretCreateErrorField(parsed.message, parsed.code);
            // The RAW+coded fault feeds the inline field banner; the framed,
            // code-less one feeds the toast (dropCodeOnOverride below keeps the
            // toaster from appending the HTTP code a second time).
            if (field) opts?.onFieldFault?.({ message: formatFault(parsed), field });
            return createErrorBody("key-manager", parsed.message);
          }
          // NOT a service fault, and its message must never be shown. The one
          // failure that lands here is `serviceBase()`'s catalog miss, whose text
          // names the service codename and an endpoint path — both barred from
          // user copy. It throws the same code-less Error for a region with no
          // key manager AND for a session with no active project, so the catalog
          // probe (not the error) decides which of the two the operator is told
          // about. The header CTA is drawn in the unavailable state on purpose,
          // so this is a reachable path rather than a defensive one.
          const message = hasService("barbican")
            ? "Please try again."
            : KEY_MANAGER_CATALOG_MISSING_MESSAGE;
          return createErrorBody("key-manager", message);
        },
        dropCodeOnOverride: true,
        onSuccess: () => {
          void queryClient.invalidateQueries({ queryKey: qk.keyManager.all });
        },
      });

      handle.result.then(
        (data) => {
          inFlight.current = false;
          setIsPending(false);
          opts?.onSuccess?.(data);
        },
        () => {
          // The error toast (and, for a field-attributed fault, the inline
          // banner via `onFieldFault` above) already surfaced the failure.
          inFlight.current = false;
          setIsPending(false);
        },
      );
    },
    [queryClient],
  );

  return { launch, isPending };
}
