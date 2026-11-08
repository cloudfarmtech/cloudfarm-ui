/**
 * RenameObjectDialog — reset-on-open coverage.
 *
 * This is the "editing-reused" shape: the same dialog instance is retargeted
 * to a different row's "Rename" click without necessarily closing first (a
 * fast double-click on two different rows), so the key has to fold in the
 * target's id, not just the open edge — see useDialogResetKey's doc comment.
 */
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { RenameObjectDialog } from "./buckets-detail-dialogs";
import type { BrowserEntry } from "@/hooks/use-bucket-objects";

function entry(id: string, label: string): BrowserEntry {
  return {
    id,
    label,
    kind: "object",
    name: id,
    bytes: 12,
    modified: null,
    contentType: null,
    etag: null,
  };
}

const A = entry("a.txt", "a.txt");
const B = entry("b.txt", "b.txt");

describe("RenameObjectDialog — reset on open/target", () => {
  it("seeds the field with the target's own label, not a leftover value", () => {
    const { unmount } = render(
      <RenameObjectDialog open target={A} siblingNames={[]} onClose={vi.fn()} onSubmit={vi.fn()} />,
    );
    expect(screen.getByLabelText(/Name/)).toHaveValue("a.txt");
    unmount();
  });

  it("re-seeds from the new target when retargeted without closing", () => {
    const { rerender } = render(
      <RenameObjectDialog open target={A} siblingNames={[]} onClose={vi.fn()} onSubmit={vi.fn()} />,
    );
    expect(screen.getByLabelText(/Name/)).toHaveValue("a.txt");

    rerender(<RenameObjectDialog open target={B} siblingNames={[]} onClose={vi.fn()} onSubmit={vi.fn()} />);
    expect(screen.getByLabelText(/Name/)).toHaveValue("b.txt");
  });
});
