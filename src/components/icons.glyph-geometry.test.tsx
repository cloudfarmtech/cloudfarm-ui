import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { Glyph, GlobeIcon, RouterGlyph, VolumeGlyph } from "@/components/icons";

/**
 * Pins the exact geometry of named `Glyph` marks. A name-level check ("some icon
 * renders") would pass on drifted geometry too — only comparing the actual `d`
 * attributes catches it.
 */

/** Every `<path>`'s `d` attribute, in document order. */
function pathData(container: HTMLElement): string[] {
  const svg = container.querySelector("svg");
  expect(svg).not.toBeNull();
  return Array.from(svg!.querySelectorAll("path")).map((p) => p.getAttribute("d") ?? "");
}

describe("Pause action glyph", () => {
  it("draws circle-pause (outer circle + two bars), not the bare two-bar mark", () => {
    const d = pathData(render(<Glyph name="pause" />).container);
    expect(d).toEqual(["M2 12a10 10 0 1 0 20 0a10 10 0 1 0 -20 0", "M10 15V9", "M14 15V9"]);
  });
});

describe("Shelve action glyph", () => {
  it("draws the 4-path open-rack, not the Heroicons archive-box", () => {
    const d = pathData(render(<Glyph name="shelve" />).container);
    expect(d).toEqual(["M3 4v16", "M3 8h16a2 2 0 0 1 2 2v3", "M3 20h16a2 2 0 0 0 2-2v-3", "M17 8v12"]);
  });
});

const UNPLUG = [
  "m19 5 3-3M2 22l3-3M6.3 20.3a2.4 2.4 0 0 0 3.4 0L12 18l-6-6-2.3 2.3a2.4 2.4 0 0 0 0 3.4Z",
  "m7.5 13.5 2-2M10.5 16.5l2-2M12 18l6-6M12 6l6 6 2.3-2.3a2.4 2.4 0 0 0 0-3.4l-2.6-2.6a2.4 2.4 0 0 0-3.4 0Z",
];

describe("Detach / Disassociate glyph", () => {
  it("Glyph name=\"unplug\" draws the 2-path mark, not the 1-path Lucide Unlink2 override", () => {
    const d = pathData(render(<Glyph name="unplug" />).container);
    expect(d).toEqual(UNPLUG);
  });

  it("VolumeGlyph icon=\"detach\" draws the SAME mark as Glyph name=\"unplug\" — one Detach glyph everywhere", () => {
    const d = pathData(render(<VolumeGlyph icon="detach" />).container);
    expect(d).toEqual(UNPLUG);
  });
});

const GLOBE = [
  "M2 12a10 10 0 1 0 20 0a10 10 0 1 0 -20 0",
  "M2 12h20",
  "M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z",
];

describe("Globe geometry", () => {
  it("GlobeIcon draws the 15.3-ellipse-meridian mark, not lucide-react's 14.5-arc Globe", () => {
    const d = pathData(render(<GlobeIcon />).container);
    expect(d).toEqual(GLOBE);
  });

  it("RouterGlyph name=\"globe\" draws the SAME mark as GlobeIcon — one geometry for the concept", () => {
    const d = pathData(render(<RouterGlyph name="globe" />).container);
    expect(d).toEqual(GLOBE);
  });
});
