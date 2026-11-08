import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { renderHook, act } from "@testing-library/react";

import { useCreateScrollSpy } from "./use-create-scroll-spy";

/**
 * Builds a `<main>` with three `#grp-<id>` sections and stubs
 * `getBoundingClientRect` so the hook's 140px-threshold math is
 * deterministic under jsdom (which never lays out real geometry).
 */
function mountSections(tops: Record<string, number>, mainTop = 0) {
  const main = document.createElement("main");
  main.getBoundingClientRect = () => ({ top: mainTop }) as DOMRect;
  main.scrollTop = 0;
  main.scrollTo = vi.fn();
  for (const [id, top] of Object.entries(tops)) {
    const el = document.createElement("div");
    el.id = "grp-" + id;
    el.getBoundingClientRect = () => ({ top }) as DOMRect;
    main.appendChild(el);
  }
  document.body.appendChild(main);
  return main;
}

describe("useCreateScrollSpy", () => {
  beforeEach(() => {
    document.body.innerHTML = "";
  });
  afterEach(() => {
    document.body.innerHTML = "";
  });

  it("defaults active to the first section id", () => {
    mountSections({ general: 0, source: 400, advanced: 800 });
    const { result } = renderHook(() => useCreateScrollSpy(["general", "source", "advanced"]));
    expect(result.current.active).toBe("general");
  });

  it("activates the section whose top has crossed the 140px threshold", async () => {
    const main = mountSections({ general: -300, source: 130, advanced: 900 });
    const { result } = renderHook(() => useCreateScrollSpy(["general", "source", "advanced"]));
    await act(async () => {
      main.dispatchEvent(new Event("scroll"));
      await new Promise((resolve) => requestAnimationFrame(resolve));
    });
    // "general" (-300) and "source" (130, <= 140) have crossed; "advanced" (900) has not.
    expect(result.current.active).toBe("source");
  });

  it("does not activate a section whose top is still beyond the threshold", async () => {
    const main = mountSections({ general: 0, source: 500, advanced: 900 });
    const { result } = renderHook(() => useCreateScrollSpy(["general", "source", "advanced"]));
    await act(async () => {
      main.dispatchEvent(new Event("scroll"));
      await new Promise((resolve) => requestAnimationFrame(resolve));
    });
    expect(result.current.active).toBe("general");
  });

  it("goTo smooth-scrolls the target section into view under the scroll container", async () => {
    const main = mountSections({ general: 0, source: 500 });
    const { result } = renderHook(() => useCreateScrollSpy(["general", "source"]));
    await act(async () => {
      result.current.goTo("source");
      await new Promise((resolve) => requestAnimationFrame(resolve));
    });
    expect(main.scrollTo).toHaveBeenCalledWith(
      expect.objectContaining({ top: 0 + (500 - 0) - 16, behavior: "smooth" }),
    );
  });
});
