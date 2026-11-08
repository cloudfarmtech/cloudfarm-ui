import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { TransferTray } from "./TransferTray";

describe("TransferTray", () => {
  it("renders nothing when closed", () => {
    const { container } = render(<TransferTray open={false} />);

    expect(container).toBeEmptyDOMElement();
  });

  it("shows the aggregate rail and the transferred-of-total figure", () => {
    render(<TransferTray percent={42} meta="512 MiB of 1.2 GiB" title="Uploading 3 files" />);

    expect(screen.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "42");
    expect(screen.getByText("512 MiB of 1.2 GiB")).toBeInTheDocument();
  });

  it("opens the detail view, which is where per-file control lives", async () => {
    const onView = vi.fn();
    render(<TransferTray onView={onView} />);

    await userEvent.click(screen.getByRole("button", { name: "View transfers" }));
    expect(onView).toHaveBeenCalledOnce();
  });

  describe("in flight", () => {
    it("offers Cancel all", () => {
      render(<TransferTray state="uploading" onCancelAll={vi.fn()} />);

      expect(screen.getByRole("button", { name: "Cancel all" })).toBeInTheDocument();
    });

    it("offers NO dismiss — an in-flight transfer can only be cancelled", () => {
      // A dismiss here would imply the transfer stops with the tray.
      render(<TransferTray state="uploading" onDismiss={vi.fn()} />);

      expect(screen.queryByRole("button", { name: "Dismiss transfers" })).not.toBeInTheDocument();
    });
  });

  describe("at rest", () => {
    it("offers a dismiss once nothing is moving", async () => {
      const onDismiss = vi.fn();
      render(<TransferTray state="done" onDismiss={onDismiss} />);

      await userEvent.click(screen.getByRole("button", { name: "Dismiss transfers" }));
      expect(onDismiss).toHaveBeenCalledOnce();
    });

    it("withdraws Cancel all, because there is nothing to cancel", () => {
      render(<TransferTray state="done" onCancelAll={vi.fn()} />);

      expect(screen.queryByRole("button", { name: "Cancel all" })).not.toBeInTheDocument();
    });
  });

  it("names the failures in words", () => {
    // A summary that only shows a rail lets a failed upload pass as finished.
    render(<TransferTray state="partial" failedNote="2 files didn’t upload." />);

    expect(screen.getByText("2 files didn’t upload.")).toBeInTheDocument();
  });

  it.each(["uploading", "partial", "failed", "done", "cancelled"] as const)(
    "draws a rail in the %s state",
    (state) => {
      render(<TransferTray state={state} percent={50} />);

      expect(screen.getByRole("progressbar")).toBeInTheDocument();
    },
  );

  it("keeps the fill it reached after a failure", () => {
    // A transfer that stopped at 60% did not lose that 60%.
    render(<TransferTray state="failed" percent={60} />);

    expect(screen.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "60");
  });
});
