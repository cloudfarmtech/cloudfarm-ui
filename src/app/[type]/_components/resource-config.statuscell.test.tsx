import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";

import { StatusCell } from "./resource-config";

/**
 * The `attention` bucket is shared by VERIFY_RESIZE and RESCUE. Labels are
 * per raw state: verify_resize → "Confirm resize", rescue → "Rescue". This locks
 * the kind-aware split so the resize label can never mislabel a rescued server.
 */
describe("StatusCell — attention bucket label is resize/rescue aware", () => {
  it("VERIFY_RESIZE (attention) shows 'Confirm resize'", () => {
    render(<StatusCell bucket="attention" rawLabel="VERIFY_RESIZE" taskState={null} />);
    expect(screen.getByText("Confirm resize")).toBeInTheDocument();
    expect(screen.queryByText("Rescue")).not.toBeInTheDocument();
  });

  it("RESCUE (same attention bucket) shows 'Rescue' (its own label), not the resize label", () => {
    render(<StatusCell bucket="attention" rawLabel="RESCUE" taskState={null} />);
    expect(screen.getByText("Rescue")).toBeInTheDocument();
    expect(screen.queryByText("Confirm resize")).not.toBeInTheDocument();
  });
});
