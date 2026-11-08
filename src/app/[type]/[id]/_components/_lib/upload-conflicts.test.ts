/**
 * @vitest-environment node
 */
import { describe, it, expect } from "vitest";

import { applyResolution, keepBothName } from "./upload-conflicts";

describe("keepBothName", () => {
  it("puts the suffix BEFORE the extension", () => {
    // `hero.png-1` stops being a PNG to every tool that reads the extension.
    expect(keepBothName("hero.png", ["hero.png"])).toBe("hero-1.png");
  });

  it("climbs until it finds a free name", () => {
    // Otherwise a third copy silently overwrites the second.
    expect(keepBothName("hero.png", ["hero.png", "hero-1.png", "hero-2.png"])).toBe("hero-3.png");
  });

  it("handles a name with no extension", () => {
    expect(keepBothName("README", ["README"])).toBe("README-1");
  });

  it("treats a dotfile's leading dot as part of the name, not an extension", () => {
    expect(keepBothName(".env", [".env"])).toBe(".env-1");
  });

  it("splits on the LAST dot", () => {
    expect(keepBothName("app.tar.gz", ["app.tar.gz"])).toBe("app.tar-1.gz");
  });
});

describe("applyResolution", () => {
  const candidates = [
    { relativePath: "hero.png", size: 10 },
    { relativePath: "fresh.txt", size: 20 },
  ];
  const conflicts = new Set(["hero.png"]);
  const existing = ["hero.png"];

  it("leaves a non-conflicting file alone under every resolution", () => {
    for (const resolution of ["replace", "keep", "skip"] as const) {
      const out = applyResolution(candidates, conflicts, resolution, existing);
      expect(out.find((r) => r.candidate.relativePath === "fresh.txt")?.targetPath).toBe(
        "fresh.txt",
      );
    }
  });

  it("replace writes over the existing key", () => {
    const out = applyResolution(candidates, conflicts, "replace", existing);

    expect(out[0].targetPath).toBe("hero.png");
  });

  it("skip assigns NO target, so nothing is sent for it", () => {
    const out = applyResolution(candidates, conflicts, "skip", existing);

    expect(out[0].targetPath).toBeUndefined();
  });

  it("keep renames the incoming file", () => {
    const out = applyResolution(candidates, conflicts, "keep", existing);

    expect(out[0].targetPath).toBe("hero-1.png");
  });

  it("does not collapse two incoming files onto the same renamed key", () => {
    // Both would otherwise resolve to hero-1.png and quietly become one object.
    const two = [
      { relativePath: "hero.png", size: 1 },
      { relativePath: "hero.png", size: 2 },
    ];
    const out = applyResolution(two, conflicts, "keep", existing);

    expect(out[0].targetPath).toBe("hero-1.png");
    expect(out[1].targetPath).toBe("hero-2.png");
  });

  it("reserves a non-conflicting name too, so a later rename cannot take it", () => {
    const two = [
      { relativePath: "hero-1.png", size: 1 },
      { relativePath: "hero.png", size: 2 },
    ];
    const out = applyResolution(two, new Set(["hero.png"]), "keep", ["hero.png"]);

    expect(out[0].targetPath).toBe("hero-1.png");
    expect(out[1].targetPath).toBe("hero-2.png");
  });
});
