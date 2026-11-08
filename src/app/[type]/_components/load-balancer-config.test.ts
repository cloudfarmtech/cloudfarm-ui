/**
 * @vitest-environment node
 */
/**
 * load-balancer-config.test.ts — unit tests for the Load Balancers list
 * config's pure logic.
 *
 * Two conventions anchor the status mapping, both matching the ACTIVE→success
 * mapping of Networks/Routers/FloatingIps:
 *  - provisioning ACTIVE → `success` (kind), not `neutral`: a settled, healthy
 *    control plane. `DELETED` is the neutral/terminal-grey bucket.
 *  - PENDING_CREATE/UPDATE/DELETE get their OWN verb labels (Creating/Updating/
 *    Deleting), not a single generic "Working" — as Volumes gives each
 *    transitional state (creating/deleting/attaching/…) a distinct label, never
 *    one generic bucket word.
 */

import { describe, it, expect } from "vitest";

import {
  isPendingProvisioning,
  isImmutableProvisioning,
  lbDeleteEligible,
  lbDeleteMenuState,
  lbOperatingLabel,
  lbProvisioningLabel,
  LB_OPERATING_STATUS,
  LB_PROVISIONING_STATUS,
  loadBalancersConfig,
  type LoadBalancerRow,
} from "./load-balancer-config";

function row(provisioningStatus: string): LoadBalancerRow {
  return {
    id: "lb1",
    name: "lb-prod-web",
    operatingStatus: "ONLINE",
    provisioningStatus,
    vip: "10.0.4.40",
    provider: "amphora",
    createdAt: "2026-06-12T09:20:00Z",
    listenerCount: 2,
    poolCount: 2,
    az: "fra1-a",
  };
}

/* ===========================================================================
 * 1. Operating status (health scan).
 *    NO_MONITOR and DRAINING/OFFLINE are steady/config states, NEVER error.
 * ========================================================================= */

describe("LB_OPERATING_STATUS / lbOperatingLabel", () => {
  it("maps ONLINE to success", () => {
    expect(LB_OPERATING_STATUS.ONLINE.kind).toBe("success");
    expect(lbOperatingLabel("ONLINE")).toBe("Online");
  });

  it("maps DEGRADED to warning", () => {
    expect(LB_OPERATING_STATUS.DEGRADED.kind).toBe("warning");
  });

  it("maps DRAINING and OFFLINE to neutral (steady, not a fault)", () => {
    expect(LB_OPERATING_STATUS.DRAINING.kind).toBe("neutral");
    expect(LB_OPERATING_STATUS.OFFLINE.kind).toBe("neutral");
  });

  it("maps NO_MONITOR to neutral — NEVER error (no health monitor is a config choice)", () => {
    expect(LB_OPERATING_STATUS.NO_MONITOR.kind).toBe("neutral");
    expect(LB_OPERATING_STATUS.NO_MONITOR.kind).not.toBe("error");
  });

  it("maps ERROR to error", () => {
    expect(LB_OPERATING_STATUS.ERROR.kind).toBe("error");
  });

  it("falls back to the raw value for an unknown status — never throws", () => {
    expect(() => lbOperatingLabel("FROBNICATING")).not.toThrow();
    expect(lbOperatingLabel("FROBNICATING")).toBe("FROBNICATING");
  });
});

/* ===========================================================================
 * 2. Provisioning status (control-plane lifecycle).
 * ========================================================================= */

describe("LB_PROVISIONING_STATUS / lbProvisioningLabel", () => {
  it("maps ACTIVE to success — a settled, healthy control-plane, distinct from terminal DELETED", () => {
    expect(LB_PROVISIONING_STATUS.ACTIVE.kind).toBe("success");
    expect(lbProvisioningLabel("ACTIVE")).toBe("Active");
  });

  it("gives each PENDING_* state its own verb label, not one generic bucket word", () => {
    expect(LB_PROVISIONING_STATUS.PENDING_CREATE.label).toBe("Creating");
    expect(LB_PROVISIONING_STATUS.PENDING_UPDATE.label).toBe("Updating");
    expect(LB_PROVISIONING_STATUS.PENDING_DELETE.label).toBe("Deleting");
  });

  it("maps every PENDING_* state to the progress kind (drives the spinner + polling)", () => {
    expect(LB_PROVISIONING_STATUS.PENDING_CREATE.kind).toBe("progress");
    expect(LB_PROVISIONING_STATUS.PENDING_UPDATE.kind).toBe("progress");
    expect(LB_PROVISIONING_STATUS.PENDING_DELETE.kind).toBe("progress");
  });

  it("maps ERROR to error and DELETED to neutral (terminal, muted)", () => {
    expect(LB_PROVISIONING_STATUS.ERROR.kind).toBe("error");
    expect(LB_PROVISIONING_STATUS.DELETED.kind).toBe("neutral");
  });
});

/* ===========================================================================
 * 3. Pending-action-lock predicate — Octavia 409s any mutation of an in-flight
 *    load balancer while it is PENDING_*.
 * ========================================================================= */

describe("isPendingProvisioning", () => {
  it("is true for every PENDING_* state", () => {
    expect(isPendingProvisioning("PENDING_CREATE")).toBe(true);
    expect(isPendingProvisioning("PENDING_UPDATE")).toBe(true);
    expect(isPendingProvisioning("PENDING_DELETE")).toBe(true);
  });

  it("is false for settled/terminal states", () => {
    expect(isPendingProvisioning("ACTIVE")).toBe(false);
    expect(isPendingProvisioning("ERROR")).toBe(false);
    expect(isPendingProvisioning("DELETED")).toBe(false);
  });
});

/* Octavia refuses edits on a FAILED load balancer too — a PUT against one is
   answered `Load Balancer <id> is immutable and cannot be updated.` (409). The
   tree lock has to match that, while Delete and Fail over — the documented ways
   out of ERROR — must stay reachable, so they keep the narrower predicate. */
describe("isImmutableProvisioning", () => {
  it("covers every PENDING_* state, like the narrower predicate", () => {
    expect(isImmutableProvisioning("PENDING_CREATE")).toBe(true);
    expect(isImmutableProvisioning("PENDING_UPDATE")).toBe(true);
    expect(isImmutableProvisioning("PENDING_DELETE")).toBe(true);
  });

  it("also covers ERROR, which isPendingProvisioning deliberately does not", () => {
    expect(isImmutableProvisioning("ERROR")).toBe(true);
    expect(isPendingProvisioning("ERROR")).toBe(false);
  });

  it("leaves a healthy load balancer mutable", () => {
    expect(isImmutableProvisioning("ACTIVE")).toBe(false);
  });
});

describe("lbDeleteEligible", () => {
  it("Delete is eligible for a settled load balancer", () => {
    expect(lbDeleteEligible({ provisioningStatus: "ACTIVE" })).toBe(true);
    expect(lbDeleteEligible({ provisioningStatus: "ERROR" })).toBe(true);
  });

  it("Delete is locked (409) while PENDING_*", () => {
    expect(lbDeleteEligible({ provisioningStatus: "PENDING_UPDATE" })).toBe(false);
  });
});

/* ===========================================================================
 * 3b. Delete row-action decision (glyph + disabled state + hint).
 *     The padlock means OWNERSHIP only: it turns on `!editable` ALONE, never on
 *     the transient PENDING_* eligibility gate. A transient lock is label-only —
 *     obvious transient states carry no trailing hint on any sibling row menu
 *     (volume-actions.menuReason / MENU_KEEP_REASONS). Ownership OUTRANKS the
 *     transient lock (mirrors vm-actions "locked wins over operation in
 *     progress").
 * ========================================================================= */

describe("lbDeleteMenuState", () => {
  type Gate = Parameters<typeof lbDeleteMenuState>[1];
  const owned: Gate = { editable: true };
  const lockedNotOwned: Gate = { editable: false, lockReason: "not-owned" };

  it("owned + eligible (settled) → enabled trash, no hint", () => {
    expect(lbDeleteMenuState(true, owned)).toEqual({ glyph: "trash", disabled: false });
  });

  it("owned + PENDING_* (ineligible) → DISABLED but still the TRASH glyph, label only (never a padlock, no hint)", () => {
    expect(lbDeleteMenuState(false, owned)).toEqual({ glyph: "trash", disabled: true });
  });

  it("ownership-locked + settled → padlock + the ownership short-reason", () => {
    expect(lbDeleteMenuState(true, lockedNotOwned)).toEqual({
      glyph: "lock",
      disabled: true,
      hint: "owned by another project",
    });
  });

  it("locked AND transitioning → ownership WINS (padlock + ownership reason)", () => {
    expect(lbDeleteMenuState(false, lockedNotOwned)).toEqual({
      glyph: "lock",
      disabled: true,
      hint: "owned by another project",
    });
  });

  it("carries each ownership lock's own short reason from the shared lexicon", () => {
    expect(lbDeleteMenuState(true, { editable: false, lockReason: "shared" }).hint).toBe("shared read-only");
    expect(lbDeleteMenuState(true, { editable: false, lockReason: "protected" }).hint).toBe("protected resource");
    expect(lbDeleteMenuState(true, { editable: false, lockReason: "role" }).hint).toBe("needs a project-admin role");
  });

  it("a lock with no resolved reason falls back to the not-owned copy", () => {
    expect(lbDeleteMenuState(true, { editable: false }).hint).toBe("owned by another project");
  });
});

/* ===========================================================================
 * 4. Config surface — columns / filter fields.
 * ========================================================================= */

describe("loadBalancersConfig", () => {
  it("locks Name, Operating status, and Provisioning status; VIP/Provider/Created stay hideable defaults", () => {
    const byKey = Object.fromEntries(loadBalancersConfig.columns.map((c) => [c.key, c]));
    expect(byKey.name.colClass).toBe("locked");
    expect(byKey.operatingStatus.colClass).toBe("locked");
    expect(byKey.provisioningStatus.colClass).toBe("locked");
    expect(byKey.vip.colClass).toBe("default");
    expect(byKey.provider.colClass).toBe("default");
    expect(byKey.created.colClass).toBe("default");
  });

  it("Listener count / Pool count / Availability zone are optional (off by default)", () => {
    const byKey = Object.fromEntries(loadBalancersConfig.columns.map((c) => [c.key, c]));
    expect(byKey.listenerCount.colClass).toBe("optional");
    expect(byKey.poolCount.colClass).toBe("optional");
    expect(byKey.az.colClass).toBe("optional");
  });

  it("every column carries a sortAccessor", () => {
    for (const c of loadBalancersConfig.columns) {
      expect(c.sortable).toBe(true);
      expect(typeof c.sortAccessor).toBe("function");
    }
  });

  it("exposes Operating status, Provisioning status, and Provider facets plus free-text Name", () => {
    const keys = loadBalancersConfig.filterFields.map((f) => f.key);
    expect(keys).toEqual(
      expect.arrayContaining(["name", "operatingStatus", "provisioningStatus", "provider"]),
    );
    const name = loadBalancersConfig.filterFields.find((f) => f.key === "name");
    expect(name?.freeText).toBe(true);
  });

  it("the provisioning-status facet collapses every PENDING_* value into one 'In progress' option", () => {
    const prov = loadBalancersConfig.filterFields.find((f) => f.key === "provisioningStatus");
    expect(prov?.getValue?.(row("PENDING_CREATE"))).toBe("PENDING");
    expect(prov?.getValue?.(row("PENDING_DELETE"))).toBe("PENDING");
    expect(prov?.getValue?.(row("ACTIVE"))).toBe("ACTIVE");
  });
});

/**
 * The list toolbar declares NO polling cue (no "Polling · N updating" text): it
 * reads as debug output. The polling itself is unaffected —
 * `isPendingProvisioning` still gates row actions and drives the refetch.
 */
describe("loadBalancersConfig — no toolbar polling cue", () => {
  it("declares no refreshLead slot", () => {
    expect("refreshLead" in loadBalancersConfig).toBe(false);
  });

  it("keeps the PENDING_* bucket — no cue, but the polling stays", () => {
    // Auto-refresh is not config-gated: the shared toolbar renders the
    // Off/10s/30s/60s control on every list (asserted in
    // ResourceListClient.flags.test.tsx). The transition bucket below is what
    // still drives this resource's own always-on poll.
    expect(isPendingProvisioning("PENDING_UPDATE")).toBe(true);
    expect(isPendingProvisioning("ACTIVE")).toBe(false);
  });
});
