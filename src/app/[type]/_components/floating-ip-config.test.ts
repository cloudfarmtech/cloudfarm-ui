/**
 * floating-ip-config.test.ts — unit tests for the Floating IPs list
 * config's pure logic. No render, no network.
 *
 *  - isFree           which menu is OFFERED is `port_id`-driven (NOT status):
 *      Associate is offered iff `port_id == null`, Disassociate iff `port_id`
 *      is set. Whether the offered Associate is ENABLED is `isFree`
 *      (port_id == null AND !forwardsPorts) — a forwarding address still
 *      offers Associate but disables it, never Disassociate. Edit is offered
 *      and enabled in any state, including ERROR.
 *  - canRelease       whether Release is ENABLED (`!forwardsPorts`); Release
 *      is offered in any state but a forwarding address disables it — the
 *      same 409 `FipInUseByPortForwarding` blocks both Associate and Release.
 *  - fipStatusLabel   Neutron status → display label (unknown → raw label)
 *
 * Expectations are transcribed from the documented contracts on each function
 * and the rowActions gate in FloatingIpListView.
 */

import { createElement } from "react";
import { render } from "@testing-library/react";
import { describe, it, expect } from "vitest";

import { isFree, canRelease, fipStatusLabel, floatingIpsConfig } from "./floating-ip-config";
import { RouterLinkCell } from "./floating-ip-cells";

/* ---------------------------------- isFree -------------------------------- */

describe("isFree — the enablement gate, not the offer gate", () => {
  it("is TRUE for a free FIP (port_id == null)", () => {
    expect(isFree({ port_id: null, forwardsPorts: false })).toBe(true);
  });

  it("is FALSE for an attached FIP (port_id set)", () => {
    expect(isFree({ port_id: "p-101", forwardsPorts: false })).toBe(false);
  });

  it("is gated by port_id, NOT by status — a free ERROR FIP is still free", () => {
    // ERROR + free → Associate offered, Disassociate not.
    expect(isFree({ port_id: null, forwardsPorts: false })).toBe(true);
    // ERROR + attached → Disassociate offered, Associate not.
    expect(isFree({ port_id: "p-err", forwardsPorts: false })).toBe(false);
  });

  it("a forwarding-only address is NOT free — Neutron refuses to associate it", () => {
    // No port_id, but `port_forwardings` is non-empty: Neutron answers the
    // Associate PUT with 409 FipInUseByPortForwarding, so the list must not
    // render this row as free.
    expect(isFree({ port_id: null, forwardsPorts: true })).toBe(false);
  });

  it("an address with neither a port nor a forwarding is free", () => {
    expect(isFree({ port_id: null, forwardsPorts: false })).toBe(true);
  });

  it("an attached address is not free, forwardings or not", () => {
    expect(isFree({ port_id: "p-101", forwardsPorts: false })).toBe(false);
    expect(isFree({ port_id: "p-101", forwardsPorts: true })).toBe(false);
  });
});

describe("canRelease — the forwarding block, which is not the attachment block", () => {
  it("a bound address may be released — Neutron disassociates and frees it in one step", () => {
    // Attachment is a CONSEQUENCE the confirm dialog warns about, never a block.
    expect(canRelease({ forwardsPorts: false })).toBe(true);
  });

  it("a forwarding address may not — Neutron answers 409 FipInUseByPortForwarding", () => {
    expect(canRelease({ forwardsPorts: true })).toBe(false);
  });
});

describe("action gating derived from the row (rowActions contract)", () => {
  // Mirrors FloatingIpListView.renderRowActions: the Associate/Disassociate
  // SPLIT is `port_id`, not `isFree` — a forwarding-only row holds no port, so
  // offering it Disassociate would offer an action with nothing to detach.
  // Enablement within that split is `isFree` / `canRelease`.
  function menu(port_id: string | null, forwardsPorts: boolean) {
    return {
      shows: port_id ? "Disassociate" : "Associate",
      associateEnabled: isFree({ port_id, forwardsPorts }),
      releaseEnabled: canRelease({ forwardsPorts }),
    };
  }

  it("free → Associate, both actions live", () => {
    expect(menu(null, false)).toEqual({
      shows: "Associate",
      associateEnabled: true,
      releaseEnabled: true,
    });
  });

  it("forwarding only → still Associate, but both are blocked by the 409", () => {
    expect(menu(null, true)).toEqual({
      shows: "Associate",
      associateEnabled: false,
      releaseEnabled: false,
    });
  });

  it("attached → Disassociate, and Release is live: Neutron frees a bound address", () => {
    expect(menu("p-101", false)).toEqual({
      shows: "Disassociate",
      associateEnabled: false,
      releaseEnabled: true,
    });
  });

  it("attached AND forwarding → Disassociate, Release blocked", () => {
    expect(menu("p-101", true)).toEqual({
      shows: "Disassociate",
      associateEnabled: false,
      releaseEnabled: false,
    });
  });
});

/* ------------------ "Associated with" sort + filter (assoc) --------------- */

describe("assoc column sortAccessor — mirrors what the cell renders", () => {
  const assocColumn = floatingIpsConfig.columns.find((c) => c.key === "assoc");
  if (!assocColumn?.sortAccessor) {
    throw new Error("assoc column or its sortAccessor is missing");
  }
  const sortAccessor = assocColumn.sortAccessor;

  it("an associated row sorts by the instance name", () => {
    expect(
      sortAccessor({
        assoc: { name: "web-01", fixedIp: "10.0.0.5" },
        forwardsPorts: false,
      } as never),
    ).toBe("web-01");
  });

  // The column sorts by exactly the words it renders — one function feeds both,
  // so a forwarding row cannot sort under a label the cell stopped showing.
  it("a forwarding-only row sorts under the text its cell shows", () => {
    expect(
      sortAccessor({
        assoc: null,
        forwardsPorts: true,
        forwarding: { count: 1, pair: "TCP 8080 → 10.0.0.5:80" },
      } as never),
    ).toBe("Port Forwarding: TCP 8080 → 10.0.0.5:80");

    expect(
      sortAccessor({
        assoc: null,
        forwardsPorts: true,
        forwarding: { count: 4, pair: null },
      } as never),
    ).toBe("Port Forwarding: 4 rules");
  });

  it("a genuinely free row keeps the '~' sentinel, sorting first in ascending order", () => {
    expect(
      sortAccessor({ assoc: null, forwardsPorts: false } as never),
    ).toBe("~");
  });
});

describe("assoc filter field — three states, not two", () => {
  const assocFilter = floatingIpsConfig.filterFields.find((f) => f.key === "assoc");
  if (!assocFilter?.getValue) {
    throw new Error("assoc filter field or its getValue is missing");
  }
  const getValue = assocFilter.getValue;

  it("labels the three options Associated / Forwarding ports / Free", () => {
    expect(assocFilter.options).toEqual([
      { value: "yes", label: "Associated" },
      { value: "forwarding", label: "Forwarding ports" },
      { value: "no", label: "Free" },
    ]);
  });

  it("an associated row is 'yes'", () => {
    expect(
      getValue({
        assoc: { name: "web-01", fixedIp: "10.0.0.5" },
        forwardsPorts: false,
      } as never),
    ).toBe("yes");
  });

  it("a forwarding-only row is 'forwarding', not 'no' — it is not free either", () => {
    expect(getValue({ assoc: null, forwardsPorts: true } as never)).toBe(
      "forwarding",
    );
  });

  it("a genuinely free row is 'no'", () => {
    expect(getValue({ assoc: null, forwardsPorts: false } as never)).toBe("no");
  });
});

/* ------------------------------- RouterLinkCell --------------------------- */

// The Router cell must DEEP-LINK to the specific router
// (`/routers/{routerId}`), mirroring the "Associated with" instance cross-link
// (`/servers/{instanceId}`), not point every row at the `/routers` list.
describe("RouterLinkCell — deep-links to the specific router", () => {
  it("links to /routers/{routerId} when the FIP routes through a router", () => {
    const { container } = render(
      createElement(RouterLinkCell, { name: "prod-router", routerId: "r-prod-1" }),
    );
    const link = container.querySelector("a");
    expect(link).not.toBeNull();
    expect(link?.getAttribute("href")).toBe("/routers/r-prod-1");
  });

  it("falls back to the /routers list when the name is present but the id is not", () => {
    const { container } = render(
      createElement(RouterLinkCell, { name: "prod-router", routerId: null }),
    );
    expect(container.querySelector("a")?.getAttribute("href")).toBe("/routers");
  });

  it("renders the em-dash (no link) when the FIP has no router", () => {
    const { container } = render(
      createElement(RouterLinkCell, { name: null, routerId: null }),
    );
    expect(container.querySelector("a")).toBeNull();
    expect(container.textContent).toContain("—");
  });
});

/* ------------------------------- fipStatusLabel --------------------------- */

describe("fipStatusLabel", () => {
  it("maps the known Neutron FIP statuses", () => {
    expect(fipStatusLabel("ACTIVE")).toBe("Active");
    expect(fipStatusLabel("DOWN")).toBe("Down");
    expect(fipStatusLabel("ERROR")).toBe("Error");
  });

  it("falls back to the raw label for an unknown status", () => {
    expect(fipStatusLabel("PENDING_CREATE")).toBe("PENDING_CREATE");
    expect(fipStatusLabel("")).toBe("");
  });
});
