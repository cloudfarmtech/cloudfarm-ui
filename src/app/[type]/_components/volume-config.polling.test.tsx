/**
 * volume-config.polling.test.tsx — the volumes list declares NO toolbar polling
 * cue.
 *
 * A `refreshLead` badge pairing a spinner with a "Polling" label while any row
 * is mid-transition would read as debug output, not an operator signal, so the
 * config must not declare one — auto-refresh and transition polling run
 * silently.
 *
 * An absence test: `isProgress` drives the per-row status spinner and the
 * refetch, so "a row is transitioning" is a live concept that a future change
 * could easily re-surface in the toolbar.
 */

import { describe, it, expect } from "vitest";

import { volumesConfig } from "./volume-config";
import { isProgress } from "./volume-actions";

describe("volumesConfig — no toolbar polling cue", () => {
  it("declares no refreshLead slot", () => {
    expect("refreshLead" in volumesConfig).toBe(false);
  });

  it("keeps the transition bucket that drives the always-on poll", () => {
    // Auto-refresh is not config-gated: the shared toolbar renders the
    // Off/10s/30s/60s control on every list (asserted in
    // ResourceListClient.flags.test.tsx). The transition bucket below is what
    // drives this resource's own always-on poll.
    expect(isProgress("creating")).toBe(true);
    expect(isProgress("available")).toBe(false);
  });
});
