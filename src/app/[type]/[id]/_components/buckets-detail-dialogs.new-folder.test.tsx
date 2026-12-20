/**
 * NewFolderDialog — the Name hint states what the folder name is held to: no
 * slash (the dialog's own rule) and the object-key length the gateway enforces
 * on the folder's full path.
 */
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { NewFolderDialog } from "./buckets-detail-dialogs";

describe("NewFolderDialog — name hint", () => {
  it("says where the folder lands, that a slash is not allowed, and the path length limit", () => {
    render(
      <NewFolderDialog
        open
        bucket="project-assets"
        prefix="images/"
        existingFolders={[]}
        onClose={vi.fn()}
        onSubmit={vi.fn()}
      />,
    );
    expect(screen.getByLabelText(/Name/)).toHaveAccessibleDescription(
      "Created inside images/. No slashes, and the full path is 1024 bytes or fewer.",
    );
  });

  it("names the bucket root when the folder is created at the top level", () => {
    render(
      <NewFolderDialog
        open
        bucket="project-assets"
        prefix=""
        existingFolders={[]}
        onClose={vi.fn()}
        onSubmit={vi.fn()}
      />,
    );
    expect(screen.getByLabelText(/Name/)).toHaveAccessibleDescription(
      "Created inside project-assets/. No slashes, and the full path is 1024 bytes or fewer.",
    );
  });
});
