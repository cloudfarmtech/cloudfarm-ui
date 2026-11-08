/**
 * @vitest-environment node
 */
import { describe, expect, it, vi } from "vitest";
import { copyToClipboard } from "./clipboard";

describe("copyToClipboard", () => {
  it("writes the value via navigator.clipboard", () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    copyToClipboard("abc-123");
    expect(writeText).toHaveBeenCalledWith("abc-123");
    vi.unstubAllGlobals();
  });

  it("does not throw when the clipboard API is unavailable", () => {
    vi.stubGlobal("navigator", {});
    expect(() => copyToClipboard("abc")).not.toThrow();
    vi.unstubAllGlobals();
  });
});
