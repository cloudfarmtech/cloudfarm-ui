import { describe, it, expect } from "vitest";
import { findUnreferencedAssets } from "./lint-public-assets.mjs";

const sources = (entries) => new Map(Object.entries(entries));
const asset = (name) => `public/${name}`;

describe("findUnreferencedAssets", () => {
  it("an asset named by basename is referenced", () => {
    const result = findUnreferencedAssets({
      assets: [asset("login-bg.webp")],
      sources: sources({ "login.tsx": 'const bg = "login-bg.webp";' }),
    });
    expect(result).toEqual([]);
  });

  it("an asset named by /path is referenced", () => {
    const result = findUnreferencedAssets({
      assets: [asset("login-bg.webp")],
      sources: sources({ "login.tsx": '<img src="/login-bg.webp" alt="" />' }),
    });
    expect(result).toEqual([]);
  });

  it("an asset named nowhere is reported", () => {
    const result = findUnreferencedAssets({
      assets: [asset("globe.svg"), asset("login-bg.webp")],
      sources: sources({ "login.tsx": '<img src="/login-bg.webp" alt="" />' }),
    });
    expect(result).toEqual([asset("globe.svg")]);
  });

  it("a CSS url() counts", () => {
    const result = findUnreferencedAssets({
      assets: [asset("images/hero.png")],
      sources: sources({ "hero.css": ".hero { background: url(/images/hero.png); }" }),
    });
    expect(result).toEqual([]);
  });

  it("a nested asset named only by basename is referenced", () => {
    const result = findUnreferencedAssets({
      assets: [asset("images/hero.png")],
      sources: sources({ "hero.css": ".hero { background: url(hero.png); }" }),
    });
    expect(result).toEqual([]);
  });

  it("reports the unreferenced assets in sorted order", () => {
    const result = findUnreferencedAssets({
      assets: [asset("window.svg"), asset("file.svg")],
      sources: sources({}),
    });
    expect(result).toEqual([asset("file.svg"), asset("window.svg")]);
  });
});
