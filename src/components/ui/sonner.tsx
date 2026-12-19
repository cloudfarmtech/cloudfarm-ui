"use client";

/**
 * sonner.tsx — the single adapter over `sonner`. ALL toast presentation
 * in the app flows through here: the global operation notifications (via
 * `<OperationToaster/>`) and the one-shot `toast.*` facade (`./toast`) both
 * render through this `<Toaster>`.
 *
 * Visual styling is NOT hand-rolled here — it lives in `sonner-theme.css`,
 * imported in `src/app/layout.tsx`. That file targets sonner's real DOM
 * hooks (`[data-sonner-toast][data-type]`, `[data-icon]`, `[data-button]`,
 * `[data-close-button]`). This module only sets the `<Toaster>` config and
 * supplies the icon set; restyles land in the CSS.
 */

import type { CSSProperties } from "react";
import { Toaster as SonnerToaster, toast } from "sonner";

export { toast };

/* ----------------------------- semantic icons ----------------------------- */
// Bare status glyphs (color comes from sonner-theme.css `[data-type] [data-icon]`)
// + the CloudFarm info-blue loading spinner.

function Glyph({ d }: { d: string }) {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path fillRule="evenodd" clipRule="evenodd" d={d} />
    </svg>
  );
}

const SuccessIcon = (
  <Glyph d="M2.25 12c0-5.385 4.365-9.75 9.75-9.75s9.75 4.365 9.75 9.75-4.365 9.75-9.75 9.75S2.25 17.385 2.25 12Zm13.36-1.814a.75.75 0 1 0-1.22-.872l-3.236 4.53L9.53 12.22a.75.75 0 0 0-1.06 1.06l2.25 2.25a.75.75 0 0 0 1.14-.094l3.75-5.25Z" />
);
const WarningIcon = (
  <Glyph d="M9.401 3.003c1.155-2 4.043-2 5.197 0l7.355 12.748c1.154 2-.29 4.5-2.599 4.5H4.645c-2.309 0-3.753-2.5-2.599-4.5L9.4 3.003ZM12 8.25a.75.75 0 0 1 .75.75v3.75a.75.75 0 0 1-1.5 0V9a.75.75 0 0 1 .75-.75Zm0 8.25a.75.75 0 1 0 0-1.5.75.75 0 0 0 0 1.5Z" />
);
const ErrorIcon = (
  <Glyph d="M12 2.25c-5.385 0-9.75 4.365-9.75 9.75s4.365 9.75 9.75 9.75 9.75-4.365 9.75-9.75S17.385 2.25 12 2.25Zm-1.72 6.97a.75.75 0 1 0-1.06 1.06L10.94 12l-1.72 1.72a.75.75 0 1 0 1.06 1.06L12 13.06l1.72 1.72a.75.75 0 1 0 1.06-1.06L13.06 12l1.72-1.72a.75.75 0 1 0-1.06-1.06L12 10.94l-1.72-1.72Z" />
);

/**
 * Info-blue loading spinner. The track uses `--color-info-muted`; the arc
 * inherits `currentColor` (set to `--color-info` by `[data-type="loading"]
 * [data-icon]` in the theme). `.cf-toast-spin` is animated by the theme.
 */
const LoadingIcon = (
  <svg
    width="18"
    height="18"
    viewBox="0 0 24 24"
    fill="none"
    aria-hidden="true"
    className="cf-toast-spin"
  >
    <circle cx="12" cy="12" r="9" style={{ stroke: "var(--color-info-muted)", strokeWidth: 2.5 }} />
    <path
      d="M12 3a9 9 0 0 1 9 9"
      style={{ stroke: "currentColor", strokeWidth: 2.5, strokeLinecap: "round" }}
    />
  </svg>
);

/* -------------------------------- toaster --------------------------------- */

/**
 * Sonner host. Mount exactly once near the app root (in `Providers`,
 * alongside `<OperationToaster/>`). All visual styling is in `sonner-theme.css`.
 */
export function Toaster() {
  return (
    <SonnerToaster
      position="bottom-right"
      expand={false}
      visibleToasts={3}
      gap={12}
      offset={20}
      closeButton
      theme="light"
      icons={{
        success: SuccessIcon,
        warning: WarningIcon,
        error: ErrorIcon,
        loading: LoadingIcon,
      }}
      toastOptions={{ duration: 4500 }}
      style={{ "--width": "360px" } as CSSProperties}
    />
  );
}
