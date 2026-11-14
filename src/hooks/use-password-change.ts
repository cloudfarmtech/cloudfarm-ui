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
import { trackOperation } from "@/lib/notifications";

export interface ChangePasswordInput {
  currentPassword: string;
  newPassword: string;
}

/**
 * Change the password under one tracked toast: "Changing password" →
 * "Changed password" | "Failed to change password".
 *
 * Titles are VERB-FIRST to match the system-wide toast grammar
 * (VERBS.change.past = "Changed"), with the property noun in SENTENCE case.
 * This is the one account-scoped property edit in the console: the
 * `<Verb> <Property> on <Type> <Name>` grammar has no owner to fill, so it
 * degrades to the bare verb + property. Every RESOURCE-scoped property toast
 * keeps verb-first Title Case ("Changed Password on Instance web-1").
 *
 * The error toast carries Keystone's VERBATIM reason and its "(HTTP N)" code,
 * never the friendlier, field-scoped copy the form shows next to the blocking
 * field.
 */
async function changeOwnPassword({ currentPassword, newPassword }: ChangePasswordInput): Promise<void> {
  await trackOperation<void>({
    title: "Changing password",
    run: async () => {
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
    successTitle: "Changed password",
    successDescription: "Your password was changed.",
    errorTitle: "Failed to change password",
  }).result;
}

export function usePasswordChange(): UseMutationResult<
  void,
  unknown,
  ChangePasswordInput
> {
  return useMutation<void, unknown, ChangePasswordInput>({
    mutationFn: changeOwnPassword,
  });
}
