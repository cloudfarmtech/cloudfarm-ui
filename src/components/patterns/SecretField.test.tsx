import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { SecretField } from "./SecretField";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("SecretField — mask → reveal → hide", () => {
  it("masks the value by default (fixed dot run, value hidden)", () => {
    render(<SecretField value="wJ8xY2pQ7rN4bV6mZ0sL9" label="Secret key" maskLength={20} />); // gitleaks:allow — substring of the invented Ec2CredentialsSection secret, not a credential for any system
    expect(screen.queryByText("wJ8xY2pQ7rN4bV6mZ0sL9")).not.toBeInTheDocument();
    expect(screen.getByText("•".repeat(20))).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /reveal secret key/i }),
    ).toBeInTheDocument();
  });

  it("reveals the value on toggle, then offers Hide", () => {
    const onReveal = vi.fn();
    render(<SecretField value="wJ8xY2pQ7rN4bV6mZ0sL9" label="Secret key" onReveal={onReveal} />); // gitleaks:allow — substring of the invented Ec2CredentialsSection secret, not a credential for any system
    fireEvent.click(screen.getByRole("button", { name: /reveal secret key/i }));
    expect(screen.getByText("wJ8xY2pQ7rN4bV6mZ0sL9")).toBeInTheDocument();
    expect(onReveal).toHaveBeenCalledWith(true);
    expect(screen.getByRole("button", { name: /hide secret key/i })).toBeInTheDocument();
  });
});

describe("SecretField — copy", () => {
  it("copies the value and flips to the Copied affordance", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });
    render(<SecretField value="AKIA7F3K9QODCLOUDFARM" label="Secret key" />);
    fireEvent.click(screen.getByRole("button", { name: /copy secret key/i }));
    expect(writeText).toHaveBeenCalledWith("AKIA7F3K9QODCLOUDFARM");
    expect(await screen.findByRole("button", { name: "Copied" })).toBeInTheDocument();
  });

  it("does not claim Copied when the clipboard refuses the write", async () => {
    const writeText = vi.fn().mockRejectedValue(new Error("denied"));
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    render(<SecretField value="AKIA7F3K9QODCLOUDFARM" label="Secret key" />);
    fireEvent.click(screen.getByRole("button", { name: /copy secret key/i }));
    await act(async () => {});
    expect(screen.queryByRole("button", { name: "Copied" })).not.toBeInTheDocument();
  });

  it("drops the pending Copied revert when it unmounts", async () => {
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: vi.fn().mockResolvedValue(undefined) },
    });
    vi.useFakeTimers();
    try {
      const { unmount } = render(<SecretField value="AKIA7F3K9QODCLOUDFARM" label="Secret key" />);
      fireEvent.click(screen.getByRole("button", { name: /copy secret key/i }));
      // The revert timer starts once the clipboard write lands.
      await act(async () => {});
      expect(vi.getTimerCount()).toBe(1);
      unmount();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("SecretField — non-secret access key (revealable=false)", () => {
  it("always shows the value with no reveal toggle", () => {
    render(<SecretField value="AKIA7F3K9QODCLOUDFARM" label="Access key" revealable={false} />);
    expect(screen.getByText("AKIA7F3K9QODCLOUDFARM")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /reveal/i })).not.toBeInTheDocument();
    // copy stays available
    expect(screen.getByRole("button", { name: /copy access key/i })).toBeInTheDocument();
  });
});

/**
 * `valueName` and `multiline` serve the Key Manager payload section, where the
 * surrounding accordion already names the field and the material can be a PEM.
 */
describe("SecretField — naming the value without a visible caption", () => {
  it("valueName supplies the control names when no label is rendered", () => {
    render(<SecretField value="dsdsd" valueName="payload" />);

    expect(screen.getByRole("button", { name: "Reveal payload" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Copy payload" })).toBeInTheDocument();
    // The caption itself stays absent — that is the point of the prop.
    expect(screen.queryByText("payload")).not.toBeInTheDocument();
  });

  it("a string label still wins over valueName", () => {
    render(<SecretField value="dsdsd" label="Secret key" valueName="payload" />);

    expect(screen.getByRole("button", { name: "Reveal Secret key" })).toBeInTheDocument();
  });

  it("falls back to the generic name when given neither", () => {
    render(<SecretField value="dsdsd" />);

    expect(screen.getByRole("button", { name: "Reveal value" })).toBeInTheDocument();
  });
});

describe("SecretField — multiline material", () => {
  const PEM = "-----BEGIN KEY-----\nMIIB\n-----END KEY-----";

  it("keeps the value's own line breaks once revealed", () => {
    render(<SecretField value={PEM} valueName="payload" revealable={false} multiline />);

    // `getByText` collapses whitespace, which is exactly what this prop
    // exists to stop — so the newlines are asserted on `textContent` itself.
    const el = screen.getByText(PEM, { normalizer: (s) => s });
    expect(el.textContent).toBe(PEM);
    expect(el.getAttribute("data-multiline")).toBe("");
    expect(el.style.maxHeight).toBe("220px");
  });

  // The mask is a fixed dot run; letting it inherit the taller, pre-wrapped
  // box would leak how many lines the hidden value has.
  it("does not apply while the value is masked", () => {
    render(<SecretField value={PEM} valueName="payload" multiline />);

    const el = screen.getByText("•".repeat(20));
    expect(el.getAttribute("data-multiline")).toBeNull();
    expect(el.style.maxHeight).toBe("");
  });
});

/*
 * Width is a per-call-site decision, and the two call sites want opposites: a
 * table cell (the EC2 credentials rows) wants the box to hug its value, while
 * a field that is a section's whole content wants the section's width — hugging
 * leaves it a short box in a wide accordion body, and a MASKED field hugs a
 * fixed dot run, a width that says nothing about the value under it.
 */
describe("SecretField — width", () => {
  /** The marker the CSS module hangs `width: 100%` off. */
  const root = (v: string) => screen.getByText(v).closest("[class*='root']");

  it("hugs its value by default, for a value inside a row", () => {
    render(<SecretField value="AKIAIOSFODNN7" revealable={false} />);
    expect(root("AKIAIOSFODNN7")).not.toHaveAttribute("data-full");
  });

  it("takes its parent's width when asked", () => {
    render(<SecretField value="AKIAIOSFODNN7" revealable={false} fullWidth />);
    expect(root("AKIAIOSFODNN7")).toHaveAttribute("data-full", "");
  });

  // The masked state is the one that needs it most, so it must not be skipped
  // by the same branch that suppresses `multiline` under the mask.
  it("keeps the full width while masked", () => {
    render(<SecretField value="AKIAIOSFODNN7" valueName="payload" fullWidth />);
    expect(root("•".repeat(20))).toHaveAttribute("data-full", "");
  });
});
