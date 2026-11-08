/**
 * transfer-list.test.tsx — the shared TransferList contract.
 *
 * One pattern contract test rather than one per consumer (security groups,
 * AZ hints, database grants, …): every consumer gets this behaviour for
 * free, so it only needs proving once. Motion's own animation timing is
 * skipped globally in tests (src/test/setup.ts sets
 * `MotionGlobalConfig.skipAnimations`), so these assertions exercise the
 * move/count contract, not the shared-layout flight itself — that is
 * verified in the browser.
 */

import * as React from "react";

import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { TransferList } from "./transfer-list";

const OPTIONS: Array<[string, string]> = [
  ["sg-web", "Web servers"],
  ["sg-db", "Databases"],
];

function Controlled({
  onChangeSpy,
}: {
  onChangeSpy?: (next: Record<string, boolean>) => void;
}) {
  const [value, setValue] = React.useState<Record<string, boolean>>({});
  return (
    <TransferList
      options={OPTIONS}
      value={value}
      onChange={(next) => {
        setValue(next);
        onChangeSpy?.(next);
      }}
    />
  );
}

describe("TransferList", () => {
  it("moves an option from Available to Attached on click, and updates both counts", () => {
    render(<Controlled />);
    expect(screen.getByText("2")).toBeInTheDocument(); // Available count
    expect(screen.getByText("0")).toBeInTheDocument(); // Attached count

    fireEvent.click(screen.getByText("sg-web"));

    // Available drops to 1, Attached rises to 1 — both counts read "1" now.
    expect(screen.getAllByText("1")).toHaveLength(2);
  });

  it("moves an attached option back to Available on a second click", () => {
    const onChangeSpy = vi.fn();
    render(<Controlled onChangeSpy={onChangeSpy} />);

    fireEvent.click(screen.getByText("sg-web"));
    fireEvent.click(screen.getByText("sg-web"));

    expect(onChangeSpy).toHaveBeenLastCalledWith({ "sg-web": false });
    expect(screen.getAllByText("2")).toHaveLength(1); // back to Available: 2, Attached: 0
  });

  it("renders the empty-state copy for an empty column", () => {
    render(
      <TransferList
        options={OPTIONS}
        value={{}}
        attachedEmpty="No groups — add at least one"
      />,
    );
    expect(screen.getByText("No groups — add at least one")).toBeInTheDocument();
  });
});

