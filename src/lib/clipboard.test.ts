/**
 * @vitest-environment node
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { copyToClipboard } from "./clipboard";

describe("copyToClipboard", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("writes the value via navigator.clipboard and resolves true", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    await expect(copyToClipboard("abc-123")).resolves.toBe(true);
    expect(writeText).toHaveBeenCalledWith("abc-123");
  });

  it("resolves false when the clipboard API is unavailable (non-secure context)", async () => {
    vi.stubGlobal("navigator", {});
    await expect(copyToClipboard("abc")).resolves.toBe(false);
  });

  it("resolves false when the write is refused", async () => {
    vi.stubGlobal("navigator", { clipboard: { writeText: vi.fn().mockRejectedValue(new Error("denied")) } });
    await expect(copyToClipboard("abc")).resolves.toBe(false);
  });

  it("resolves false when the API throws synchronously", async () => {
    vi.stubGlobal("navigator", {
      clipboard: {
        writeText: () => {
          throw new Error("boom");
        },
      },
    });
    await expect(copyToClipboard("abc")).resolves.toBe(false);
  });
});
