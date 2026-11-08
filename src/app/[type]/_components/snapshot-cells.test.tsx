import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { ProgressCell, SnapshotStatusCell } from "./snapshot-cells";
import type { SnapshotRow } from "./snapshot-config";

/**
 * An unrecognized/unmapped Cinder snapshot status renders the NEUTRAL grey-dot
 * treatment (docs/UI-CONVENTIONS.md, "Status, chips and values"): never a
 * spinner (claims ongoing work) and never a green success dot. Mapped statuses
 * keep their treatment.
 */
describe("SnapshotStatusCell — unknown status ⇒ neutral grey dot (never spinner / never success)", () => {
  it("renders the neutral dot, no spinner, and no success dot for an unmapped status", () => {
    const { container } = render(<SnapshotStatusCell status="frobnicated" progress={0} />);
    expect(container.querySelector('[class*="dotNeutral"]')).not.toBeNull();
    expect(container.querySelector('[class*="spinner"]')).toBeNull();
    expect(container.querySelector('[class*="dotSuccess"]')).toBeNull();
  });

  it("echoes the raw status verbatim as the label (never Title-cased, never blank)", () => {
    const { container } = render(<SnapshotStatusCell status="frobnicated" progress={0} />);
    expect(container.textContent).toContain("frobnicated");
  });
});

describe("SnapshotStatusCell — mapped statuses keep their treatment", () => {
  it("available ⇒ success dot (no spinner)", () => {
    const { container } = render(<SnapshotStatusCell status="available" progress={100} />);
    expect(container.querySelector('[class*="dotSuccess"]')).not.toBeNull();
    expect(container.querySelector('[class*="spinner"]')).toBeNull();
  });

  it("creating ⇒ spinner (progress)", () => {
    const { container } = render(<SnapshotStatusCell status="creating" progress={47} />);
    expect(container.querySelector('[class*="spinner"]')).not.toBeNull();
    expect(container.querySelector('[class*="dotNeutral"]')).toBeNull();
  });

  it("error ⇒ error dot (no spinner, no neutral)", () => {
    const { container } = render(<SnapshotStatusCell status="error" progress={0} />);
    expect(container.querySelector('[class*="dotError"]')).not.toBeNull();
    expect(container.querySelector('[class*="spinner"]')).toBeNull();
    expect(container.querySelector('[class*="dotNeutral"]')).toBeNull();
  });
});

/**
 * Progress is an optional column and an extension field: it renders a bar only
 * while a snapshot is `creating` AND Cinder actually reported a figure. An
 * unreported one is the em-dash, never a 0% bar the service never sent.
 */
describe("ProgressCell — a bar only for a figure the service sent", () => {
  const ROW = { status: "creating", progress: 47 } as unknown as SnapshotRow;

  it("draws the bar and the percentage while creating", () => {
    const { container } = render(<ProgressCell row={ROW} />);
    expect(container.textContent).toBe("47%");
  });

  it("renders the em-dash when the progress attribute was not served", () => {
    const { container } = render(
      <ProgressCell row={{ ...ROW, progress: null } as unknown as SnapshotRow} />,
    );
    expect(container.textContent).toBe("—");
  });

  it("renders the em-dash in any status but creating", () => {
    const { container } = render(
      <ProgressCell row={{ ...ROW, status: "available" } as unknown as SnapshotRow} />,
    );
    expect(container.textContent).toBe("—");
  });
});
