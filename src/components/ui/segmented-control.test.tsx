import { afterEach, describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import * as motionReact from "motion/react";

import { SegmentedControl } from "./segmented-control";

// `useReducedMotion` resolves `prefers-reduced-motion` once at module scope
// (see src/test/setup.ts), so a local `matchMedia` override never reaches it.
// Mocking the hook is the seam — same one button-press.test.ts uses.
vi.mock("motion/react", async (importOriginal) => {
  const actual = await importOriginal<typeof motionReact>();
  return { ...actual, useReducedMotion: vi.fn(() => false) };
});

afterEach(() => {
  vi.mocked(motionReact.useReducedMotion).mockReturnValue(false);
});

// Contract for the primitive, not for its consumers: the sliding pill is a
// visual layer, so the thing worth pinning is that it does not cost the
// control its tab semantics, its selection callback, or its keyboard reach.

const OPTIONS = [
  { label: "Image", value: "image" },
  { label: "Volume", value: "volume" },
];

describe("SegmentedControl", () => {
  it("exposes a tablist whose selected tab tracks `value`", () => {
    const { rerender } = render(
      <SegmentedControl aria-label="Boot source" options={OPTIONS} value="image" />,
    );

    expect(screen.getByRole("tablist", { name: "Boot source" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Image" })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("tab", { name: "Volume" })).toHaveAttribute("aria-selected", "false");

    rerender(
      <SegmentedControl aria-label="Boot source" options={OPTIONS} value="volume" />,
    );

    expect(screen.getByRole("tab", { name: "Image" })).toHaveAttribute("aria-selected", "false");
    expect(screen.getByRole("tab", { name: "Volume" })).toHaveAttribute("aria-selected", "true");
  });

  it("reports the picked value on click", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(
      <SegmentedControl
        aria-label="Boot source"
        options={OPTIONS}
        value="image"
        onChange={onChange}
      />,
    );

    await user.click(screen.getByRole("tab", { name: "Volume" }));
    expect(onChange).toHaveBeenCalledWith("volume");
  });

  it("stays reachable and selectable from the keyboard", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(
      <SegmentedControl
        aria-label="Boot source"
        options={OPTIONS}
        value="image"
        onChange={onChange}
      />,
    );

    await user.tab();
    expect(screen.getByRole("tab", { name: "Image" })).toHaveFocus();
    await user.tab();
    expect(screen.getByRole("tab", { name: "Volume" })).toHaveFocus();

    await user.keyboard("{Enter}");
    expect(onChange).toHaveBeenCalledWith("volume");
  });

  it("stays inert while disabled", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(
      <SegmentedControl
        aria-label="Boot source"
        options={OPTIONS}
        value="image"
        disabled
        onChange={onChange}
      />,
    );

    await user.click(screen.getByRole("tab", { name: "Volume" }));
    expect(onChange).not.toHaveBeenCalled();
  });

  it("still lifts the selected segment under prefers-reduced-motion", () => {
    vi.mocked(motionReact.useReducedMotion).mockReturnValue(true);
    render(
      <SegmentedControl aria-label="Boot source" options={OPTIONS} value="volume" />,
    );

    // The pill drops its shared layoutId rather than animating a duration of
    // zero, so the lifted surface must still MOUNT on the selected segment.
    const selected = screen.getByRole("tab", { name: "Volume" });
    const other = screen.getByRole("tab", { name: "Image" });
    expect(selected.querySelector("span[aria-hidden='true']")).not.toBeNull();
    expect(other.querySelector("span[aria-hidden='true']")).toBeNull();
  });

  it("keeps two controls on one screen independent", async () => {
    const user = userEvent.setup();
    const onOuter = vi.fn();
    const onInner = vi.fn();
    render(
      <>
        <SegmentedControl
          aria-label="Boot source"
          options={OPTIONS}
          value="image"
          onChange={onOuter}
        />
        <SegmentedControl
          aria-label="IP mode"
          options={OPTIONS}
          value="image"
          onChange={onInner}
        />
      </>,
    );

    const second = screen.getByRole("tablist", { name: "IP mode" });
    await user.click(within(second).getByRole("tab", { name: "Volume" }));

    expect(onInner).toHaveBeenCalledWith("volume");
    expect(onOuter).not.toHaveBeenCalled();
  });
});
