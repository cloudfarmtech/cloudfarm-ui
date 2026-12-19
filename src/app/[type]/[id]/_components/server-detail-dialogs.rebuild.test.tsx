import { fireEvent, render } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { ServerConfirm } from "./server-detail-dialogs";

/**
 * Rebuild replaces the whole root disk. The dialog therefore supplies NO
 * default image: an operator who types the confirmation name and presses the
 * primary button must have chosen the image themselves.
 *
 * An auto-selected "first compatible" image could be a rescue ISO with
 * `min_disk 0`, which would silently mean "boot a rescue CD".
 */
const IMAGES = {
  options: [
    { value: "img-rescue", label: "rescue-cd", minDisk: 0 },
    { value: "img-ubuntu", label: "Ubuntu Noble Numbat x86_64", minDisk: 10 },
  ],
  isLoading: false,
  isError: false,
  isEmpty: false,
};

function renderRebuild() {
  return render(
    <ServerConfirm
      config={{ kind: "rebuild", targets: [{ id: "srv-1", name: "web-01" }] }}
      rebuildImages={IMAGES}
      bootVolGb={10}
      rootDevice="/dev/vda"
      onClose={vi.fn()}
      onConfirm={vi.fn()}
    />,
  );
}

describe("Rebuild image default", () => {
  it("selects no image when the dialog opens", () => {
    const view = renderRebuild();
    expect(view.getByRole("button", { name: /^Rebuild$/ })).toBeDisabled();
  });

  it("does not fall back to the first compatible image", () => {
    const view = renderRebuild();
    expect(view.queryByRole("option", { selected: true })).toBeNull();
  });

  // The dialog's opening focus lands on the image field (`DialogShell`'s
  // `handleOpenAutoFocus`); a combobox that opened its panel on focus would
  // paint the option list over the confirm gate and both footer buttons and
  // make the Rebuild button unclickable. The panel must open only on the
  // operator's own action.
  it("does not open the image list on mount", () => {
    const view = renderRebuild();
    expect(view.getByRole("combobox", { name: /Rebuild from image/i })).toHaveAttribute(
      "aria-expanded",
      "false",
    );
  });

  // Focus alone never opens a Combobox — not the dialog's opening auto-focus,
  // not a Tab. The operator opens the list by clicking, typing or ArrowDown.
  it("keeps the image list closed on focus and opens it on a click", () => {
    const view = renderRebuild();
    const field = view.getByRole("combobox", { name: /Rebuild from image/i });
    fireEvent.focus(field);
    expect(field).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(field);
    expect(field).toHaveAttribute("aria-expanded", "true");
  });
});
