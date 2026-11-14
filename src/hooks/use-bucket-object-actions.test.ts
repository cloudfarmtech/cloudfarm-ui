/**
 * @vitest-environment node
 */
import { describe, it, expect, vi } from "vitest";

import * as swift from "@/lib/openstack/swift";
import type { BrowserEntry } from "@/hooks/use-bucket-objects";
import { expandDeleteSelection } from "./use-bucket-object-actions";

vi.mock("@/lib/openstack/swift", async (orig) => {
  const actual = await orig<typeof import("@/lib/openstack/swift")>();
  return { ...actual, listAllObjectNames: vi.fn() };
});

const entry = (over: Partial<BrowserEntry>): BrowserEntry =>
  ({ id: "x", label: "x", kind: "object", name: "x", bytes: null, ...over }) as BrowserEntry;

describe("expandDeleteSelection", () => {
  it("expands a folder of ~200k objects without overflowing the call stack", async () => {
    const under = Array.from({ length: 200_000 }, (_, i) => `big/obj-${i}`);
    vi.mocked(swift.listAllObjectNames).mockResolvedValueOnce(under);

    const expansion = await expandDeleteSelection(
      "docs",
      [entry({ id: "top.txt", name: "top.txt" })],
      [entry({ id: "big/", kind: "folder", name: "", prefix: "big/" })],
    );

    expect(swift.listAllObjectNames).toHaveBeenCalledWith("docs", "big/");
    expect(expansion.names).toHaveLength(200_001);
    expect(expansion.names[0]).toBe("top.txt");
    expect(expansion.names.at(-1)).toBe("big/obj-199999");
    expect(expansion).toMatchObject({ folderCount: 1, objectCount: 1 });
  });

  it("counts a path reached twice once", async () => {
    vi.mocked(swift.listAllObjectNames).mockResolvedValueOnce(["report", "report/a"]);

    const expansion = await expandDeleteSelection(
      "docs",
      [entry({ id: "report", name: "report" })],
      [entry({ id: "report/", kind: "folder", name: "", prefix: "report/" })],
    );

    expect(expansion.names).toEqual(["report", "report/a"]);
  });
});
