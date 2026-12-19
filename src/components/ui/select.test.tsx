import { describe, it, expect } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { Select } from "./select";

describe("Select — readOnly vs disabled", () => {
  it("stays focusable (not disabled) and announces aria-readonly when readOnly", () => {
    render(
      <Select readOnly value="a" onChange={() => {}} aria-label="readonly-select">
        <option value="a">A</option>
        <option value="b">B</option>
      </Select>,
    );
    const select = screen.getByLabelText("readonly-select");
    expect(select).not.toBeDisabled();
    expect(select).toHaveAttribute("aria-readonly", "true");
  });

  it("prevents mousedown (which would open the dropdown) when readOnly", () => {
    render(
      <Select readOnly value="a" onChange={() => {}} aria-label="readonly-select">
        <option value="a">A</option>
        <option value="b">B</option>
      </Select>,
    );
    const select = screen.getByLabelText("readonly-select");
    expect(fireEvent.mouseDown(select)).toBe(false);
  });

  it("prevents keydown (which would change the value) when readOnly", () => {
    render(
      <Select readOnly value="a" onChange={() => {}} aria-label="readonly-select">
        <option value="a">A</option>
        <option value="b">B</option>
      </Select>,
    );
    const select = screen.getByLabelText("readonly-select");
    expect(fireEvent.keyDown(select, { key: "ArrowDown" })).toBe(false);
  });

  it("still allows Tab to move focus through a readOnly select", () => {
    render(
      <Select readOnly value="a" onChange={() => {}} aria-label="readonly-select">
        <option value="a">A</option>
      </Select>,
    );
    const select = screen.getByLabelText("readonly-select");
    expect(fireEvent.keyDown(select, { key: "Tab" })).toBe(true);
  });

  it("renders disabled with the dimmed opacity ramp and no aria-readonly, distinct from readOnly", () => {
    render(
      <Select disabled aria-label="disabled-select">
        <option value="a">A</option>
      </Select>,
    );
    const select = screen.getByLabelText("disabled-select");
    expect(select).toBeDisabled();
    expect(select.className).toContain("disabled:opacity-70");
    expect(select).not.toHaveAttribute("aria-readonly");
  });
});

describe("Select — no faked open state", () => {
  // The shared colour transition is pinned across the whole field family in
  // field-motion.test.ts. What is select-specific is what must NOT move: the
  // native popup is the browser's, so there is nothing here to animate, and
  // the two gestures that would fake one are both wrong.
  it("does not turn the chevron or scale the field — focus is not open", () => {
    const { container } = render(
      <Select aria-label="y">
        <option value="a">A</option>
      </Select>,
    );
    const select = screen.getByRole("combobox");
    const chevron = container.querySelector("svg");
    expect(select.className).not.toMatch(/active:scale|focus:scale|scale-\[/);
    expect(chevron?.getAttribute("class") ?? "").not.toMatch(/rotate/);
  });
});

describe("Select — aria-invalid destructive border", () => {
  it("carries the aria-invalid destructive-border variant, matching Input", () => {
    render(
      <Select aria-label="x">
        <option value="a">A</option>
      </Select>,
    );
    const select = screen.getByRole("combobox");
    expect(select.className).toContain("aria-[invalid=true]:border-destructive");
    expect(select.className).toContain("aria-[invalid=true]:focus-visible:ring-0");
  });
});

// The chevron must be an inline svg reading `currentColor` (so it can inherit
// the `--text-muted` token), never a CSS background-image data-URI (whose
// `stroke` is a baked-in string literal that can never be a token). The test
// pins the delivery mechanism and the path (`m6 9 6 6 6-6`).
describe("Select — chevron color delivery", () => {
  it("renders the chevron as an inline svg using currentColor, not a background-image", () => {
    render(
      <Select aria-label="x">
        <option value="a">A</option>
      </Select>,
    );
    const select = screen.getByRole("combobox");
    // No CSS background-image chevron left on the control itself.
    expect(select.style.backgroundImage).toBe("");
    const svg = select.parentElement!.querySelector("svg");
    expect(svg).not.toBeNull();
    expect(svg!.getAttribute("stroke")).toBe("currentColor");
    expect(svg!.querySelector("path")!.getAttribute("d")).toBe("m6 9 6 6 6-6");
  });

  it("the chevron's color comes from the --text-muted token, not a hex literal", () => {
    render(
      <Select aria-label="x">
        <option value="a">A</option>
      </Select>,
    );
    const svg = screen.getByRole("combobox").parentElement!.querySelector("svg")!;
    expect(svg.getAttribute("class") ?? "").toContain("text-[var(--text-muted)]");
  });
});

// A placeholder shows ONLY while the value is empty, via CONDITIONAL RENDERING,
// never a disabled/hidden option and never a permanent "—" row. A native
// <select value=""> with no option matching "" silently renders as its first
// real option while state still says empty — the bug this guards against.
describe("Select — placeholder", () => {
  it("renders the placeholder as the selected option while value is empty", () => {
    render(
      <Select aria-label="x" value="" placeholder="Select algorithm" onChange={() => {}}>
        <option value="aes">AES</option>
        <option value="des">DES</option>
      </Select>,
    );
    const select = screen.getByRole("combobox") as HTMLSelectElement;
    expect(select.value).toBe("");
    expect(screen.getByText("Select algorithm")).toBeInTheDocument();
  });

  it("never renders the placeholder option once a real value is set — no permanent no-choice row", () => {
    render(
      <Select aria-label="x" value="aes" placeholder="Select algorithm" onChange={() => {}}>
        <option value="aes">AES</option>
        <option value="des">DES</option>
      </Select>,
    );
    expect(screen.queryByText("Select algorithm")).not.toBeInTheDocument();
    expect((screen.getByRole("combobox") as HTMLSelectElement).value).toBe("aes");
  });

  it("omitting placeholder renders no blank option at all — a select with a real default has no blank state", () => {
    render(
      <Select aria-label="x" value="opaque" onChange={() => {}}>
        <option value="opaque">Opaque</option>
        <option value="passphrase">Passphrase</option>
      </Select>,
    );
    expect(screen.getByRole("combobox").querySelectorAll("option")).toHaveLength(2);
  });

  it("a value the new option list no longer offers re-shows the placeholder rather than snapping to the first option (applyAlgorithmChange's clear-to-\"\" path)", () => {
    // Bit length cleared back to "" by an algorithm switch must re-show its
    // placeholder, not silently render as whatever option happens to be first.
    const { rerender } = render(
      <Select aria-label="x" value="256" placeholder="Select bit length" onChange={() => {}}>
        <option value="256">256</option>
        <option value="384">384</option>
      </Select>,
    );
    expect(screen.queryByText("Select bit length")).not.toBeInTheDocument();

    rerender(
      <Select aria-label="x" value="" placeholder="Select bit length" onChange={() => {}}>
        <option value="2048">2048</option>
        <option value="3072">3072</option>
        <option value="4096">4096</option>
      </Select>,
    );
    const select = screen.getByRole("combobox") as HTMLSelectElement;
    expect(select.value).toBe("");
    expect(screen.getByText("Select bit length")).toBeInTheDocument();
  });
});

describe("Select — leading icon", () => {
  it("draws the glyph hidden from assistive tech and keeps the label as the name", () => {
    render(
      <Select icon={<svg data-testid="glyph" />} aria-label="Project" defaultValue="a">
        <option value="a">Alpha</option>
      </Select>,
    );
    const select = screen.getByRole("combobox", { name: "Project" });
    expect(select.className).toContain("pl-10");
    expect(screen.getByTestId("glyph").parentElement).toHaveAttribute("aria-hidden", "true");
  });

  it("passes style through to the native select", () => {
    render(
      <Select aria-label="Styled" defaultValue="a" style={{ minWidth: "12rem" }}>
        <option value="a">A</option>
      </Select>,
    );
    expect(screen.getByRole("combobox", { name: "Styled" }).style.minWidth).toBe("12rem");
  });

  it("adds no start padding without an icon", () => {
    render(
      <Select aria-label="Plain" defaultValue="a">
        <option value="a">A</option>
      </Select>,
    );
    expect(screen.getByRole("combobox", { name: "Plain" }).className).not.toContain("pl-10");
  });
});
