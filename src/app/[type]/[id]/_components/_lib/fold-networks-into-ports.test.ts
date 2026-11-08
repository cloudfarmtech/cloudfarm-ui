import { describe, expect, it } from "vitest";

import { foldNetworksIntoPortPicker } from "./fold-networks-into-ports";

/**
 * The Assign-floating-IP target-port picker blocks on the NETWORKS section's
 * read as well as its own, because the "already carries a floating IP" filter
 * has no input without it. The block is fail-safe and deliberate.
 */
describe("foldNetworksIntoPortPicker", () => {
  const ready = { isLoading: false, isError: false, isEmpty: false, options: [] };

  it("leaves a settled port picker alone when the Networks read has settled too", () => {
    const folded = foldNetworksIntoPortPicker(ready, { isLoading: false, isError: false });
    expect(folded).toMatchObject({ isLoading: false, isError: false });
  });

  it("reports loading while the Networks section is still loading", () => {
    const folded = foldNetworksIntoPortPicker(ready, { isLoading: true, isError: false });
    expect(folded.isLoading).toBe(true);
  });

  it("reports an error when the Networks section failed, even though the ports read succeeded", () => {
    const folded = foldNetworksIntoPortPicker(ready, { isLoading: false, isError: true });
    expect(folded.isError).toBe(true);
  });

  it("still reports the port picker's own error when the Networks section is fine", () => {
    const folded = foldNetworksIntoPortPicker(
      { ...ready, isError: true },
      { isLoading: false, isError: false },
    );
    expect(folded.isError).toBe(true);
  });

  it("carries the rest of the picker through untouched", () => {
    const folded = foldNetworksIntoPortPicker(
      { ...ready, isEmpty: true, options: [{ value: "p1", label: "10.0.0.5" }] },
      { isLoading: false, isError: false },
    );
    expect(folded.isEmpty).toBe(true);
    expect(folded.options).toEqual([{ value: "p1", label: "10.0.0.5" }]);
  });
});
