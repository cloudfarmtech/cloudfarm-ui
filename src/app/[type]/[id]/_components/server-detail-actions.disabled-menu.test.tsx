import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { ActionBar } from "./server-detail-actions";
import { emptyView } from "./server-detail-view";

/**
 * A state-gated row in the More menu is ONE focus target: the row itself. It
 * carries its reason once, through `aria-describedby`, and holds no second
 * focusable element — a nested tooltip wrapper would add a silent first stop
 * and read the reason twice.
 */
async function openMoreWithDeleteFrozen() {
  const user = userEvent.setup();
  const onConfirm = vi.fn();
  render(
    <ActionBar
      view={{ ...emptyView("srv-1"), status: "transitioning" }}
      session={{ projectId: "proj-1", isAdmin: true }}
      onAction={() => {}}
      onConfirm={onConfirm}
      onDialog={() => {}}
      onEditTags={() => {}}
      onConsole={() => {}}
    />,
  );
  await user.click(screen.getByText("More"));
  return { user, onConfirm, row: screen.getByRole("menuitem", { name: "Delete" }) };
}

describe("More menu — a frozen Delete row", () => {
  it("is the single focus target, named by its label and described by its reason", async () => {
    const { row } = await openMoreWithDeleteFrozen();

    expect(row).toHaveAttribute("aria-disabled", "true");
    expect(row).toHaveAttribute("tabindex", "0");
    expect(row.querySelectorAll("[tabindex]")).toHaveLength(0);
    expect(document.getElementById(row.getAttribute("aria-describedby")!)).toHaveTextContent(
      "Wait for the current operation to finish",
    );
  });

  it("takes focus from a click on its label and never opens the confirm", async () => {
    const { user, onConfirm, row } = await openMoreWithDeleteFrozen();

    await user.click(screen.getByText("Delete"));
    await user.keyboard("{Enter}");
    await user.keyboard(" ");

    expect(row).toHaveFocus();
    expect(onConfirm).not.toHaveBeenCalled();
    expect(screen.getByRole("menu")).toBeInTheDocument();
  });
});
