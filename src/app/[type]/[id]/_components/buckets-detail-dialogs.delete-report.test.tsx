/**
 * DeleteReportDialog — the per-key reason a multi-delete gives for a key it
 * did not delete. The store's own message wins; a bare code reads through the
 * S3 sentence table; a raw code enum never reaches the screen.
 */
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { DeleteReportDialog } from "./buckets-detail-dialogs";

function renderReport(failed: Array<{ key: string; code: string; message: string }>) {
  render(
    <DeleteReportDialog
      open
      bucket="photos"
      outcome={{ deleted: ["kept.txt"], failed }}
      onClose={vi.fn()}
    />,
  );
}

describe("DeleteReportDialog — per-key note", () => {
  it("shows the store's own message when it sent one", () => {
    renderReport([{ key: "a.txt", code: "AccessDenied", message: "Object is locked." }]);
    expect(screen.getByText("Object is locked.")).toBeInTheDocument();
  });

  it("maps a bare code to its sentence", () => {
    renderReport([{ key: "a.txt", code: "AccessDenied", message: "" }]);
    expect(screen.getByText("You don’t have permission to do that.")).toBeInTheDocument();
    expect(screen.queryByText("AccessDenied")).not.toBeInTheDocument();
  });

  it("falls back to a plain sentence for a code it has no sentence for", () => {
    renderReport([{ key: "a.txt", code: "SlowDown", message: "" }]);
    expect(screen.getByText("The object store refused to delete this object.")).toBeInTheDocument();
    expect(screen.queryByText("SlowDown")).not.toBeInTheDocument();
  });
});
