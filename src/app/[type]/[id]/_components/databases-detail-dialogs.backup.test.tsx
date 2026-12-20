/**
 * BackupNowDialog — the name follows Trove's `non_empty_string` rule, the same
 * one the project-wide Create backup dialog applies: at most 255 characters
 * and at least one letter or digit.
 */

import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { BackupNowDialog } from "./databases-detail-dialogs";
import { emptyDatabaseDetailView } from "./databases-detail-view";

function renderDialog(onSubmit = vi.fn()) {
  render(
    <BackupNowDialog
      view={{ ...emptyDatabaseDetailView("i1"), name: "appdb" }}
      open
      onClose={vi.fn()}
      onSubmit={onSubmit}
    />,
  );
  return onSubmit;
}

const submitButton = () => screen.getByRole("button", { name: "Back up" });

async function replaceName(value: string) {
  const user = userEvent.setup();
  const input = screen.getByLabelText(/^Backup name/);
  await user.clear(input);
  if (value) await user.click(input);
  await user.paste(value);
}

describe("BackupNowDialog", () => {
  it("accepts the default name", () => {
    renderDialog();
    expect(submitButton()).toBeEnabled();
  });

  it("refuses a name over 255 characters and shows the rule's text on the field", async () => {
    renderDialog();
    await replaceName("a".repeat(256));
    expect(submitButton()).toBeDisabled();
    expect(screen.getByLabelText(/^Backup name/)).toHaveAccessibleDescription("Name must be 255 characters or fewer");
    expect(screen.getByRole("button", { name: "Back up" })).toHaveAccessibleDescription(/255 characters or fewer/);
  });

  it("refuses a name with no letter or digit", async () => {
    renderDialog();
    await replaceName("---");
    expect(submitButton()).toBeDisabled();
    expect(screen.getByLabelText(/^Backup name/)).toHaveAccessibleDescription("Name must contain a letter or a number");
  });

  it("still refuses a blank name", async () => {
    renderDialog();
    await replaceName("   ");
    expect(submitButton()).toBeDisabled();
  });
});
