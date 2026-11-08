/**
 * cells.tsx — the shared cross-link cell renderer (`ResourceLink`/`MonoLink`)
 * used by every sub-resource table (routers/ports/networks/security-groups/
 * servers). Locks the contract:
 *   - linked branch: font-heading / --fw-link (500) / 14px, wearing the shared
 *     `.cf-resource-link` treatment (src/styles/resource-link.css).
 *   - unlinked (present-but-unroutable) branch: font-heading / --fw-semibold
 *     (600) / 14px / --text-heading — never the muted "—" (that's reserved for
 *     an absent value).
 * NEITHER branch carries a native `title`. Titling every clip-prone cell
 * whether or not it clips would give a value that fits a browser tooltip
 * repeating text already on screen — and no keyboard could reach it. The full
 * value reveals through the shared clip tooltip, and only when the geometry
 * says it does not fit.
 * A per-screen fork of the cell style is drift; every call site must route
 * through this component.
 */
import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { ResourceLink, MonoLink, MonoLinkButton } from "./cells";

describe("ResourceLink", () => {
  it("renders an untitled anchor on the shared link treatment when a detail route exists", () => {
    render(<ResourceLink href="/subnets/1" name="web-sub" />);
    const a = screen.getByRole("link", { name: "web-sub" });
    expect(a).toHaveAttribute("href", "/subnets/1");
    expect(a).not.toHaveAttribute("title");
    expect(a.className).toContain("cf-resource-link");
  });

  it("degrades to STRONG heading text (never muted, never a fake href) with no route — the unlinked-subnet form", () => {
    render(<ResourceLink name="web-sub" />);
    expect(screen.queryByRole("link")).toBeNull();
    const el = screen.getByText("web-sub");
    expect(el.tagName).toBe("SPAN");
    expect(el).not.toHaveAttribute("title");
    // Never the muted absent-value tone.
    expect(el.className).not.toMatch(/muted/i);
  });
});

describe("MonoLink", () => {
  it("renders an untitled mono anchor when a route exists — the value is its own accessible name", () => {
    render(<MonoLink href="/floating-ips" title="Open floating IP 10.0.0.5">10.0.0.5</MonoLink>);
    const a = screen.getByRole("link", { name: "10.0.0.5" });
    expect(a).toHaveAttribute("href", "/floating-ips");
    expect(a).not.toHaveAttribute("title");
    expect(a.className).toContain("cf-resource-link");
  });

  it("renders plain mono text with no route", () => {
    render(<MonoLink>10.0.0.5</MonoLink>);
    expect(screen.queryByRole("link")).toBeNull();
    expect(screen.getByText("10.0.0.5")).toBeInTheDocument();
  });

  // A floating IP is a cross-link to the `/floating-ips` collection route AND
  // still carries the copy affordance on every screen — link and copy button
  // coexist, never one replacing the other.
  it("keeps the copy affordance alongside the link — link and copy coexist", () => {
    render(
      <MonoLink href="/floating-ips" title="Open floating IP 10.20.0.5" copyable>
        10.20.0.5
      </MonoLink>,
    );
    const a = screen.getByRole("link", { name: "10.20.0.5" });
    expect(a).toHaveAttribute("href", "/floating-ips");
    expect(screen.getByRole("button", { name: "Copy 10.20.0.5" })).toBeInTheDocument();
  });
});

// The dialog-target twin: a table identity whose detail surface is a ViewDialog
// rather than a route (a flavor, a key pair — neither has a detail route
// anywhere in the product). Same relationship `ValueLinkButton` has to
// `ValueLink` one tier up, but MONO, because a table identity column is mono
// whether or not it is clickable.
describe("MonoLinkButton", () => {
  it("renders a button carrying the shared link treatment and the mono cell face", () => {
    render(<MonoLinkButton onClick={() => {}}>m1.large</MonoLinkButton>);
    const b = screen.getByRole("button", { name: "m1.large" });
    expect(b).toHaveAttribute("type", "button");
    expect(b.className).toContain("cf-resource-link");
    // Not an anchor: there is no route to navigate to, so no href may be faked.
    expect(screen.queryByRole("link")).toBeNull();
  });

  it("fires its handler — the dialog is the navigation", async () => {
    const onClick = vi.fn();
    render(<MonoLinkButton onClick={onClick}>m1.large</MonoLinkButton>);
    await userEvent.click(screen.getByRole("button", { name: "m1.large" }));
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it("carries no native title — the value IS its accessible name", () => {
    render(<MonoLinkButton onClick={() => {}}>m1.large</MonoLinkButton>);
    expect(screen.getByRole("button", { name: "m1.large" })).not.toHaveAttribute("title");
  });
});
