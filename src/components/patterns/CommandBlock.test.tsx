import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { CommandBlock } from "./CommandBlock";

describe("CommandBlock", () => {
  it("renders the command verbatim, with no prompt character", () => {
    render(<CommandBlock value="openstack image save img-1" />);
    expect(screen.getByText("openstack image save img-1")).toBeInTheDocument();
    expect(screen.queryByText(/^\$/)).not.toBeInTheDocument();
  });

  it("mounts a copy action defaulting to the label 'command'", () => {
    render(<CommandBlock value="openstack image save img-1" />);
    expect(screen.getByRole("button", { name: "Copy command" })).toBeInTheDocument();
  });

  it("copies the verbatim value to the clipboard", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.assign(navigator, { clipboard: { writeText } });
    render(<CommandBlock value="openstack coe cluster config demo" copyLabel="config command" />);
    fireEvent.click(screen.getByRole("button", { name: "Copy config command" }));
    expect(writeText).toHaveBeenCalledWith("openstack coe cluster config demo");
  });

  it("omits the copy action when copyable is false", () => {
    render(<CommandBlock value="openstack image save img-1" copyable={false} />);
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });
});
