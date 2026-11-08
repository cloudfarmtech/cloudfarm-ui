/**
 * The "Associated with" cell's four renders. The one that matters is the third
 * and fourth being different: a cloud that does not inline `port_forwardings`
 * gives the list no basis for the word "Free", so the cell does not say it for
 * a row with no `port_id`.
 *
 * The two free/not-attached renders carry their explanation in Radix's
 * `TooltipContent`, which is not in the DOM until the trigger is focused or
 * hovered (see `src/components/patterns/reason-tooltip.test.tsx`), so
 * those two assertions focus the trigger and `findByText` before reading the
 * reason, and also confirm `aria-describedby` resolves to that same text —
 * the accessible-name half, not just "some node contains this string".
 */
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { AssociatedWithCell } from "./floating-ip-cells";

const NO_FORWARDINGS = { count: 0, pair: null };
const KNOWN = { forwardsPorts: false, forwarding: NO_FORWARDINGS, forwardingsKnown: true };

/** One rule, named in full — the shape the inlined array carries for a
 *  single-port forwarding. */
const ONE_NAMED = {
  forwardsPorts: true,
  forwarding: { count: 1, pair: "TCP 8080 → 10.0.0.5:80" },
  forwardingsKnown: true,
};

describe("AssociatedWithCell", () => {
  it("names and links the attached instance", () => {
    render(
      <AssociatedWithCell
        assoc={{ name: "web-01", instanceId: "server-1", fixedIp: "10.0.0.5" }}
        {...KNOWN}
      />,
    );
    expect(screen.getByRole("link", { name: "web-01" })).toHaveAttribute(
      "href",
      "/servers/server-1",
    );
  });

  // A list row is the only place an operator sees the address WITHOUT also
  // seeing what it forwards, so the cell names the rule rather than the state.
  it("names the one rule in full, and never reads as free", () => {
    render(<AssociatedWithCell assoc={null} {...ONE_NAMED} />);
    expect(
      screen.getByText("Port Forwarding: TCP 8080 → 10.0.0.5:80"),
    ).toBeInTheDocument();
    expect(screen.queryByText("—")).not.toBeInTheDocument();
  });

  it("counts instead of naming when there is more than one rule", () => {
    render(
      <AssociatedWithCell
        assoc={null}
        forwardsPorts
        forwarding={{ count: 3, pair: null }}
        forwardingsKnown
      />,
    );
    expect(screen.getByText("Port Forwarding: 3 rules")).toBeInTheDocument();
  });

  // A range rule reaches the list with no port numbers at all — Neutron emits
  // the singular ports only when a side's range start equals its end, and the
  // inlined array carries no range attributes to fall back to.
  it("counts the single rule it cannot name, rather than printing a gap", () => {
    render(
      <AssociatedWithCell
        assoc={null}
        forwardsPorts
        forwarding={{ count: 1, pair: null }}
        forwardingsKnown
      />,
    );
    expect(screen.getByText("Port Forwarding: 1 rule")).toBeInTheDocument();
  });

  it("claims free-ness only where the cloud inlines the forwardings", async () => {
    render(<AssociatedWithCell assoc={null} {...KNOWN} />);
    const dash = screen.getByText("—");
    expect(dash).toBeInTheDocument();

    const trigger = dash.closest("[tabindex]") as HTMLElement;
    fireEvent.focus(trigger);
    expect(await screen.findByText("Free: not attached to any port")).toBeInTheDocument();

    const describedBy = trigger.getAttribute("aria-describedby");
    expect(describedBy).toBeTruthy();
    expect(document.getElementById(describedBy!)?.textContent).toContain(
      "Free: not attached to any port",
    );
  });

  it("drops the claim when the extension is absent, because it is unprovable", async () => {
    render(
      <AssociatedWithCell
        assoc={null}
        forwardsPorts={false}
        forwarding={NO_FORWARDINGS}
        forwardingsKnown={false}
      />,
    );
    const dash = screen.getByText("—");
    expect(dash).toBeInTheDocument();

    const trigger = dash.closest("[tabindex]") as HTMLElement;
    fireEvent.focus(trigger);
    expect(await screen.findByText("Not attached to any port")).toBeInTheDocument();
    expect(screen.queryByText(/^Free:/)).not.toBeInTheDocument();

    const describedBy = trigger.getAttribute("aria-describedby");
    expect(describedBy).toBeTruthy();
    expect(document.getElementById(describedBy!)?.textContent).toContain(
      "Not attached to any port",
    );
  });
});
