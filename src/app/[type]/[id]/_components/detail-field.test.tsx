import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { DetailField } from "./detail-field";

// DetailField's Edit button routes its reason through ReasonTooltip. The ResizeObserver stub its
// TooltipContent Arrow needs is global (src/test/setup.ts), so no per-file stub is required.

describe("DetailField — ghost-pencil edit affordance (OverviewGrid card)", () => {
  it("plain field: label span + value, no edit pencil", () => {
    render(<DetailField label="Created">05 Jun 2026</DetailField>);
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.getByText("Created").className).toContain("ovLabel");
  });
  it("editable field: icon-only pencil, accessible name is `Edit {label}`, and — nothing to explain — carries no ReasonTooltip wrapper at all", () => {
    render(<DetailField label="Description" onEdit={() => {}}>x</DetailField>);
    // Icon-only ghost pencil — accessible name comes from aria-label, not text.
    const b = screen.getByRole("button", { name: "Edit Description" });
    expect(b).not.toHaveAttribute("title");
    // No visible "Edit" text label.
    expect(b.textContent).not.toContain("Edit");
    // An always-enabled pencil with nothing to explain gets no extra tab
    // stop: ReasonTooltip renders `children` unwrapped when `reason` is
    // undefined, so its `tabIndex={0}`/`inline-flex` wrapper span never
    // appears — the button's direct parent is `ovLabelRow`, not that span.
    expect(b.parentElement).not.toHaveClass("inline-flex");
  });
  it("editLabel overrides the noun in the accessible name, still no ReasonTooltip wrapper when enabled (Server editKey)", () => {
    render(<DetailField label="Metadata" editLabel="metadata" onEdit={() => {}}>x</DetailField>);
    const b = screen.getByRole("button", { name: "Edit metadata" });
    expect(b).not.toHaveAttribute("title");
    expect(b.parentElement).not.toHaveClass("inline-flex");
  });
  it("editTitle carries the tooltip reason, but the accessible name stays the plain verb phrase (Images/Networks/Volumes reason parity) — real disabled-button case", async () => {
    render(<DetailField label="Tags" editTitle="Editing is unavailable while the network is in error" editDisabled onEdit={() => {}}>x</DetailField>);
    const b = screen.getByRole("button", { name: "Edit Tags" });
    expect(b).toBeDisabled();
    expect(b).not.toHaveAttribute("title");
    // The button itself is disabled, so ReasonTooltip's own wrapper span —
    // not the button — is the focusable trigger that surfaces the tooltip.
    const trigger = b.closest("[tabindex]") as HTMLElement;
    expect(trigger).not.toBeNull();
    fireEvent.focus(trigger);
    expect(
      await screen.findByText("Editing is unavailable while the network is in error"),
    ).toBeInTheDocument();
  });
  it("blocked shows the standing reason via tooltip and disables (gated → disabled, not hidden), name stays the plain verb phrase — real disabled-button case", async () => {
    render(<DetailField label="Description" blocked onEdit={() => {}}>x</DetailField>);
    const b = screen.getByRole("button", { name: "Edit Description" });
    expect(b).toBeDisabled();
    expect(b).not.toHaveAttribute("title");
    const trigger = b.closest("[tabindex]") as HTMLElement;
    expect(trigger).not.toBeNull();
    fireEvent.focus(trigger);
    expect(await screen.findByText("Editing isn’t available yet")).toBeInTheDocument();
  });
  it("never sets a title attribute anywhere in the rendered output", () => {
    const { container } = render(
      <DetailField label="Description" blocked onEdit={() => {}}>
        x
      </DetailField>,
    );
    expect(container.querySelector("[title]")).toBeNull();
  });
});

describe("DetailField — DOM structure (ovField/ovLabelRow/ovLabel/ovValue) parity", () => {
  it("no-edit field: ovField > bare ovLabel span + ovValue div, no ovLabelRow wrapper", () => {
    const { container } = render(<DetailField label="Created">05 Jun 2026</DetailField>);
    const root = container.firstElementChild as HTMLElement;
    expect(root.className).toContain("ovField");
    expect(root.querySelector('[class*="ovLabelRow"]')).toBeNull();
    const label = root.querySelector('[class*="ovLabel"]');
    expect(label).not.toBeNull();
    expect(label?.tagName).toBe("SPAN");
    expect(label?.textContent).toBe("Created");
    const value = root.querySelector('[class*="ovValue"]');
    expect(value?.tagName).toBe("DIV");
    expect(value?.textContent).toBe("05 Jun 2026");
  });

  it("edit field: ovField > ovLabelRow(ovLabel + pencil button) + ovValue, same structure across all editing variants", () => {
    const { container } = render(
      <DetailField label="Description" onEdit={() => {}}>x</DetailField>,
    );
    const root = container.firstElementChild as HTMLElement;
    const head = root.querySelector('[class*="ovLabelRow"]');
    expect(head).not.toBeNull();
    expect(head?.querySelector('[class*="ovLabel"]')).not.toBeNull();
    expect(head?.querySelector("button")).not.toBeNull();
    expect(root.querySelector('[class*="ovValue"]')).not.toBeNull();
  });
});

describe("DetailField — className passthrough (SecurityGroups span4 parity)", () => {
  it("merges an extra wrapper class onto the ovField root without dropping ovField", () => {
    const { container } = render(
      <DetailField label="Project" className="span4-marker">
        proj-1
      </DetailField>,
    );
    const root = container.firstElementChild as HTMLElement;
    expect(root.className).toContain("ovField");
    expect(root.className).toContain("span4-marker");
  });
});

describe("DetailField — value content parity (mono values, custom value nodes)", () => {
  it("renders a mono-styled value node verbatim (Volumes Size/Volume type parity)", () => {
    render(
      <DetailField label="Size">
        <span className="mono-value" data-testid="mono-size">40 GiB</span>
      </DetailField>,
    );
    const value = screen.getByTestId("mono-size");
    expect(value.className).toBe("mono-value");
    expect(value.textContent).toBe("40 GiB");
    expect(value.closest('[class*="ovValue"]')).not.toBeNull();
  });

  it("renders an arbitrary custom value node verbatim (Routers/SecurityGroups children parity)", () => {
    render(
      <DetailField label="Shared">
        <span data-testid="status-chip">Shared</span>
      </DetailField>,
    );
    const chip = screen.getByTestId("status-chip");
    expect(chip.closest('[class*="ovValue"]')).not.toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("renders plain string children verbatim, unwrapped", () => {
    render(<DetailField label="Encrypted">Yes (LUKS)</DetailField>);
    expect(screen.getByText("Yes (LUKS)")).toBeTruthy();
  });
});

describe("DetailField — editDisabled without blocked (Networks gate-failed parity, non-preview)", () => {
  it("disables the button and uses editTitle as the tooltip reason, not the blocked standing reason", async () => {
    render(
      <DetailField
        label="Description"
        editTitle="Editing is unavailable while the network is in error"
        editDisabled
        onEdit={() => {}}
      >
        x
      </DetailField>,
    );
    const b = screen.getByRole("button");
    expect(b).toBeDisabled();
    expect(b).not.toHaveAttribute("title");
    const trigger = b.closest("[tabindex]") as HTMLElement;
    fireEvent.focus(trigger);
    expect(
      await screen.findByText("Editing is unavailable while the network is in error"),
    ).toBeInTheDocument();
    expect(screen.queryByText("Editing isn’t available yet")).toBeNull();
  });
});

describe("DetailField — blocked takes precedence over editDisabled/editTitle", () => {
  it("shows the standing blocked reason even when editTitle and editDisabled are also set", async () => {
    render(
      <DetailField label="Description" editTitle="some other reason" editDisabled blocked onEdit={() => {}}>
        x
      </DetailField>,
    );
    const b = screen.getByRole("button");
    expect(b).toBeDisabled();
    expect(b).not.toHaveAttribute("title");
    const trigger = b.closest("[tabindex]") as HTMLElement;
    fireEvent.focus(trigger);
    expect(await screen.findByText("Editing isn’t available yet")).toBeInTheDocument();
    expect(screen.queryByText("some other reason")).toBeNull();
  });
});

/* -------------------------------------------------------------------------- *
 * hint — "what does this mean", beside the label                             *
 * -------------------------------------------------------------------------- */

// A term whose name does not define itself (a cluster's Auto-scaling /
// Auto-healing) carries its explanation on the label, through the same
// accessible carrier the blocked-edit reason uses — so it is reachable by
// keyboard, which a native `title` is not.
describe("DetailField — hint", () => {
  it("renders no hint affordance when none is given", () => {
    render(<DetailField label="Workers">3</DetailField>);
    expect(screen.queryByRole("img")).toBeNull();
  });

  it("opens the label row for a hint even with no Edit action, and names it after the field", async () => {
    render(
      <DetailField label="Auto-scaling" hint="Adjusts capacity with demand.">
        Enabled
      </DetailField>,
    );
    // No pencil: a hint must not imply the field became editable.
    expect(screen.queryByRole("button", { name: /^Edit/ })).toBeNull();
    // Focus, not hover — the file's own idiom for this tooltip, and it is the
    // reachability that matters: a native `title` is never reached by keyboard.
    const marker = screen.getByRole("img", { name: "About Auto-scaling" });
    const trigger = marker.closest("[tabindex]") as HTMLElement;
    expect(trigger).not.toBeNull();
    fireEvent.focus(trigger);
    expect(await screen.findByText("Adjusts capacity with demand.")).toBeInTheDocument();
  });

  it("keeps both affordances when a field is hinted AND editable", () => {
    render(
      <DetailField label="Description" hint="What this is for." onEdit={() => {}}>
        text
      </DetailField>,
    );
    expect(screen.getByRole("img", { name: "About Description" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Edit Description" })).toBeInTheDocument();
  });
});
