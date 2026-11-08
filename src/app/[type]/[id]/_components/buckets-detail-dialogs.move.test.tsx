import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { MoveObjectDialog } from "./buckets-detail-dialogs";
import type { BrowserEntry } from "@/hooks/use-bucket-objects";

/**
 * Move — the two READ-ONLY fields either side of the picker.
 *
 * They are labelled fields, not a muted summary card, and each label has to
 * reach its input: a `<label>` wired to nothing leaves the value unnamed to a
 * screen reader (axe `label`, critical) while looking correct on screen.
 */
const TARGET: BrowserEntry = {
  id: "releases/2026-08/checksums.txt",
  label: "checksums.txt",
  kind: "object",
  name: "releases/2026-08/checksums.txt",
  bytes: 12,
  modified: null,
  contentType: null,
  etag: null,
};

function renderMove(destination: string) {
  return render(
    <MoveObjectDialog
      open
      bucket="project-assets"
      prefix="releases/2026-08/"
      target={TARGET}
      destination={destination}
      folders={[]}
      onDestinationChange={vi.fn()}
      onClose={vi.fn()}
      onSubmit={vi.fn()}
    />,
  );
}

describe("MoveObjectDialog", () => {
  it("names the object being moved by its label, at its full current key", () => {
    renderMove("releases/2026-08/");

    expect(screen.getByLabelText("Object")).toHaveValue("releases/2026-08/checksums.txt");
  });

  it("names the resulting key by its label, and restates it as the browse moves", () => {
    const { rerender } = renderMove("releases/2026-08/");
    expect(screen.getByLabelText("New object path")).toHaveValue(
      "project-assets/releases/2026-08/checksums.txt",
    );

    rerender(
      <MoveObjectDialog
        open
        bucket="project-assets"
        prefix="releases/2026-08/"
        target={TARGET}
        destination=""
        folders={[]}
        onDestinationChange={vi.fn()}
        onClose={vi.fn()}
        onSubmit={vi.fn()}
      />,
    );
    expect(screen.getByLabelText("New object path")).toHaveValue(
      "project-assets/checksums.txt",
    );
  });

  it("holds the submit closed until the browse has actually left the folder", () => {
    // Opening in the object's CURRENT folder is the point: seeding the root
    // would arm a copy-then-delete on the first click.
    renderMove("releases/2026-08/");

    expect(screen.getByRole("button", { name: /Move object/ })).toBeDisabled();
  });

  it("opens the submit once the destination differs", () => {
    renderMove("images/");

    expect(screen.getByRole("button", { name: /Move object/ })).toBeEnabled();
  });
});
