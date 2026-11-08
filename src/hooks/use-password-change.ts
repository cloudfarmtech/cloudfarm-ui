"use client";

/**
 * use-password-change.ts — the mutation behind the /settings → Password
 * section: the logged-in user rotating their OWN Keystone password.
 *
 * Transport: DIRECT to Keystone (no skyline `/extension/*` write path exists):
 *   POST identity/v3/users/{user_id}/password { user: { original_password, password } } → 204
 *
 * `user_id` comes from the stored session (`getSession().user.id`) — no extra
 * profile fetch. The call flows through a TanStack Query mutation (no raw
 * fetch; CONTRIBUTING.md, "API and transport"): `isPending` gates the submit
 * button and drives the saving state; `error`/`isError` let the form classify a
 * rejection to the field it's attributable to (see `classifyPasswordChangeError`
 * in `@/lib/openstack/keystone`) and show a short, stable, field-level line. On
 * EITHER terminal outcome a tracked toast is emitted through the global
 * operation-notification store — the app-wide way every mutation confirms/fails
 * (`docs/UI-CONVENTIONS.md`, "Notifications": the error toast carries Keystone's
 * fault VERBATIM, deliberately not the field's friendlier copy — two surfaces,
 * two jobs, and the field message must not cross-reference the transient
 * toast). On success the caller also clears the form.
 */

import { useMutation, type UseMutationResult } from "@tanstack/react-query";

import { getSession } from "@/lib/auth";
import { changePassword } from "@/lib/openstack/keystone";
import { useOperationsStore } from "@/lib/notifications";
import { parseOpenStackError } from "@/lib/openstack/errors";

export interface ChangePasswordInput {
  currentPassword: string;
  newPassword: string;
}

/**
 * Emit the one-shot success toast via the global store. Title is VERB-FIRST
 * ("Changed password") to match the system-wide toast grammar
 * (VERBS.change.past = "Changed").
 *
 * The property noun is SENTENCE case. This is the one
 * account-scoped property edit in the console: the `<Verb> <Property> on <Type>
 * <Name>` grammar has no owner to fill, so it degrades to the bare verb +
 * property. Every RESOURCE-scoped property toast keeps verb-first Title Case
 * ("Changed Password on Instance web-1").
 */
function emitSuccessToast(): void {
  const store = useOperationsStore.getState();
  const id = store.start({ title: "Changed password" });
  store.succeed(id, { description: "Your password was changed." });
}

/**
 * The tracked-toast fault for a rejected password change — Keystone's
 * VERBATIM reason (same as every mutation), never the friendlier,
 * field-scoped copy the form shows next to the blocking field. The toaster
 * renders `errorCode` as its own muted "(HTTP N)" suffix, so it's passed
 * separately rather than baked into the message.
 */
function emitErrorToast(err: unknown): void {
  const store = useOperationsStore.getState();
  const fault = parseOpenStackError(err);
  const id = store.start({ title: "Changing password" });
  store.fail(id, fault.message, fault.code !== undefined ? { errorCode: fault.code } : undefined);
}

export function usePasswordChange(): UseMutationResult<
  void,
  unknown,
  ChangePasswordInput
> {
  return useMutation<void, unknown, ChangePasswordInput>({
    mutationFn: async ({ currentPassword, newPassword }) => {
      const userId = getSession()?.user.id;
      if (!userId) {
        // No session → nothing to authenticate the change with. Surfaced inline
        // like any other failure (should be unreachable behind the auth guard).
        throw new Error("Your session has expired. Sign in again to continue.");
      }
      await changePassword(userId, {
        original_password: currentPassword,
        password: newPassword,
      });
    },
    onSuccess: () => {
      emitSuccessToast();
    },
    onError: (err) => {
      emitErrorToast(err);
    },
  });
}
