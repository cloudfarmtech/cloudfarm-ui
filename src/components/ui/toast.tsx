"use client";

/**
 * toast.tsx — thin sonner-backed facade for ONE-SHOT, fire-and-forget
 * notifications ("Copied", "List refreshed", "Action failed"). All toast
 * presentation lives in the single branded `./sonner` adapter, mounted once
 * via `<Toaster/>` in `Providers`; the toaster is global, so no page mounts its
 * own viewport.
 *
 * For tracking an operation's LIFECYCLE (create/delete/update with a
 * pending→success|error progression), use `useTrackedMutation` /
 * the operations store from `@/lib/notifications` instead — this facade is only
 * for stateless one-shots.
 *
 * The arg order is `(title, description?, opts?)`; `duration: 0` keeps a toast
 * until dismissed (mapped to sonner's `Infinity`).
 */

import { toast as sonner } from "@/components/ui/sonner";

export interface ToastOptions {
  /** Stable id to dedupe / update a toast in place. */
  id?: string | number;
  /** Auto-dismiss after N ms (sonner default ~4s). `0` keeps it until dismissed. */
  duration?: number;
  /** Optional action button (e.g. a create-success deep-link — "Open volume"). */
  action?: { label: string; onClick: () => void };
}

/** Translate the facade's `duration` (0 = persist) to sonner's option. */
function sonnerOpts(description?: string, opts?: ToastOptions) {
  const duration =
    opts?.duration === 0 ? Infinity : opts?.duration ?? undefined;
  return { id: opts?.id, description, duration, action: opts?.action };
}

export const toast = {
  success: (title: string, description?: string, opts?: ToastOptions) =>
    sonner.success(title, sonnerOpts(description, opts)),
  warning: (title: string, description?: string, opts?: ToastOptions) =>
    sonner.warning(title, sonnerOpts(description, opts)),
  error: (title: string, description?: string, opts?: ToastOptions) =>
    sonner.error(title, sonnerOpts(description, opts)),
  loading: (title: string, description?: string, opts?: ToastOptions) =>
    sonner.loading(title, sonnerOpts(description, opts)),
  dismiss: (id?: string | number) => sonner.dismiss(id),
};
