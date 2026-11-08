import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { SettingsNav, type SettingsNavItem } from "./SettingsNav";

const items: SettingsNavItem[] = [
  { id: "a", label: "Alpha", panel: <div>Alpha panel</div> },
  { id: "b", label: "Beta", panel: <div>Beta panel</div> },
  { id: "c", label: "Gamma", panel: <div>Gamma panel</div> },
];

describe("SettingsNav — tab switching (uncontrolled)", () => {
  it("selects the first item and shows its panel by default", () => {
    render(<SettingsNav items={items} />);
    expect(screen.getByRole("tab", { name: "Alpha" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(screen.getByText("Alpha panel")).toBeInTheDocument();
    expect(screen.queryByText("Beta panel")).not.toBeInTheDocument();
  });

  it("switches the panel and fires onValueChange when a tab is clicked", () => {
    const onValueChange = vi.fn();
    render(<SettingsNav items={items} onValueChange={onValueChange} />);
    fireEvent.click(screen.getByRole("tab", { name: "Beta" }));
    expect(onValueChange).toHaveBeenCalledWith("b");
    expect(screen.getByText("Beta panel")).toBeInTheDocument();
    expect(screen.queryByText("Alpha panel")).not.toBeInTheDocument();
  });

  it("only the selected tab is tabbable (roving tabindex)", () => {
    render(<SettingsNav items={items} />);
    expect(screen.getByRole("tab", { name: "Alpha" })).toHaveAttribute("tabindex", "0");
    expect(screen.getByRole("tab", { name: "Beta" })).toHaveAttribute("tabindex", "-1");
  });
});

describe("SettingsNav — keyboard navigation", () => {
  it("ArrowDown moves selection to the next tab and activates it", () => {
    render(<SettingsNav items={items} />);
    const alpha = screen.getByRole("tab", { name: "Alpha" });
    alpha.focus();
    fireEvent.keyDown(alpha, { key: "ArrowDown" });
    expect(screen.getByRole("tab", { name: "Beta" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(screen.getByText("Beta panel")).toBeInTheDocument();
  });

  it("ArrowUp from the first tab wraps to the last", () => {
    render(<SettingsNav items={items} />);
    const alpha = screen.getByRole("tab", { name: "Alpha" });
    alpha.focus();
    fireEvent.keyDown(alpha, { key: "ArrowUp" });
    expect(screen.getByRole("tab", { name: "Gamma" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
  });

  it("End jumps to the last tab, Home back to the first", () => {
    render(<SettingsNav items={items} />);
    const alpha = screen.getByRole("tab", { name: "Alpha" });
    alpha.focus();
    fireEvent.keyDown(alpha, { key: "End" });
    expect(screen.getByRole("tab", { name: "Gamma" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    fireEvent.keyDown(screen.getByRole("tab", { name: "Gamma" }), { key: "Home" });
    expect(screen.getByRole("tab", { name: "Alpha" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
  });
});

describe("SettingsNav — routing (getHref)", () => {
  it("renders triggers as deep-linkable anchors and intercepts plain clicks", () => {
    const onValueChange = vi.fn();
    render(
      <SettingsNav
        items={items}
        value="a"
        getHref={(id) => `/settings/${id}`}
        onValueChange={onValueChange}
      >
        <div>Controlled panel</div>
      </SettingsNav>,
    );
    const beta = screen.getByRole("tab", { name: "Beta" });
    expect(beta.tagName).toBe("A");
    expect(beta).toHaveAttribute("href", "/settings/b");
    fireEvent.click(beta);
    expect(onValueChange).toHaveBeenCalledWith("b");
  });

  it("wires the panel to the active tab via ARIA", () => {
    render(<SettingsNav items={items} />);
    const panel = screen.getByRole("tabpanel");
    expect(panel).toHaveAttribute("aria-labelledby", "settingsnav-tab-a");
    expect(panel).toHaveAttribute("id", "settingsnav-panel-a");
  });
});
