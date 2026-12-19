import { act, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { transfersStore } from "@/lib/transfers-store";
import { TransferTrayHost } from "./TransferTrayHost";

describe("TransferTrayHost — a failure stays on screen", () => {
  afterEach(() => {
    act(() => transfersStore.clearAll());
    vi.useRealTimers();
  });

  it("keeps a failed upload's tray up however long it sits, until the operator dismisses it", () => {
    vi.useFakeTimers();
    act(() => {
      transfersStore.add({ id: "t1", name: "report.pdf", destination: "bucket-a", bytes: 1024 });
      transfersStore.patch("t1", { status: "failed", error: "Network error" });
    });
    render(<TransferTrayHost />);
    expect(screen.getByText(/didn’t upload/)).toBeInTheDocument();

    act(() => vi.advanceTimersByTime(60 * 60 * 1000));
    expect(screen.getByText(/didn’t upload/)).toBeInTheDocument();
  });
});
