"use client";

/**
 * use-login.ts — TanStack Query mutations for the auth flow (CONTRIBUTING.md,
 * "API and transport").
 *
 * Thin wrappers over the single `auth.ts` module: the login screen binds the
 * mutation `isPending` to its loading state and reads thrown
 * `ApiError`s to map "auth" vs "unavailable" UI states. No network
 * lives here — everything goes through `auth.ts` → `api.ts`.
 */

import { useMutation } from "@tanstack/react-query";
import {
  login,
  switchProject,
  type Credentials,
  type Profile,
} from "@/lib/auth";
import type { ApiError } from "@/lib/api";

/** Sign in with Keystone credentials; resolves to a scoped `Profile`. */
export function useLoginMutation() {
  return useMutation<Profile, ApiError, Credentials>({
    mutationFn: login,
  });
}

/** Re-scope the active session to the chosen project id (multi-project flow). */
export function useSwitchProjectMutation() {
  return useMutation<Profile, ApiError, string>({
    mutationFn: switchProject,
  });
}
