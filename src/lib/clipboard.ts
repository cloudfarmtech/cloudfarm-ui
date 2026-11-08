/**
 * Fire-and-forget clipboard write. Swallows unavailability (non-secure
 * context, denied permission, jsdom) — the copy affordance is best-effort.
 */
export function copyToClipboard(value: string): void {
  try {
    void navigator.clipboard?.writeText(value);
  } catch {
    /* clipboard unavailable */
  }
}
