import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { CopyButton } from "./CopyButton";

describe("CopyButton", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("announces the accessible name from the label, lower case", () => {
    render(<CopyButton value="ssh-rsa AAAA..." label="public key" />);
    expect(screen.getByRole("button", { name: "Copy public key" })).toBeInTheDocument();
  });

  it("defaults the label to 'command'", () => {
    render(<CopyButton value="ls -la" />);
    expect(screen.getByRole("button", { name: "Copy command" })).toBeInTheDocument();
  });

  it("strips a leading 'Copy ' from the label so the accessible name never doubles up", () => {
    render(<CopyButton value="openssl pkcs12 -export ..." label="Copy the OpenSSL command" />);
    expect(screen.getByRole("button", { name: "Copy the OpenSSL command" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Copy Copy/ })).not.toBeInTheDocument();
  });

  it("copies the value and shows Copied for 1.4s", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.assign(navigator, { clipboard: { writeText } });
    render(<CopyButton value="ls -la" label="command" />);

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Copy command" }));
      await Promise.resolve();
    });
    expect(writeText).toHaveBeenCalledWith("ls -la");
    expect(screen.getByRole("button", { name: "Copied command" })).toBeInTheDocument();

    await act(async () => {
      vi.advanceTimersByTime(1400);
    });
    expect(screen.getByRole("button", { name: "Copy command" })).toBeInTheDocument();
  });
});
