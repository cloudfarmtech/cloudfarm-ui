import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { Box, Boxes, Package, ShipWheel } from "lucide-react";

import {
  BucketIcon,
  KubernetesIcon,
  SecretContainerIcon,
  SingleBucketIcon,
} from "@/components/icons";

/**
 * Pins the two entity marks:
 *
 *   Kubernetes     `ship-wheel`  — the helm, Kubernetes' own emblem, naming what
 *                                  steers the cluster rather than its payload.
 *   Object Storage `boxes`       — a bucket holds many objects, and the stack
 *                                  says so.
 *
 * Compared against Lucide's own components rather than transcribed path data:
 * the claim is "this IS ship-wheel", and a hand-copied `d` string would pass a
 * later upstream correction it should have caught. The shape comparison
 * deliberately ignores the wrapper's own attributes (size, stroke width), which
 * `LucideEntity` sets and this test has no opinion about.
 *
 * Every cluster and bucket surface — sidebar, list header, empty state, detail
 * header — draws through these two, so pinning them here covers the system.
 */

/** The mark's geometry: every child element's tag plus its shape attributes. */
function shape(container: HTMLElement): string[] {
  const svg = container.querySelector("svg");
  expect(svg).not.toBeNull();
  return Array.from(svg!.children).map((el) => {
    const attrs = Array.from(el.attributes)
      .filter((a) => ["d", "cx", "cy", "r", "x", "y", "width", "height", "points"].includes(a.name))
      .map((a) => `${a.name}=${a.value}`)
      .sort()
      .join(" ");
    return `${el.tagName.toLowerCase()} ${attrs}`;
  });
}

describe("Kubernetes entity glyph", () => {
  it("is Lucide ship-wheel", () => {
    expect(shape(render(<KubernetesIcon />).container)).toEqual(
      shape(render(<ShipWheel />).container),
    );
  });

  it("is not the boxes stack, which belongs to Object Storage", () => {
    expect(shape(render(<KubernetesIcon />).container)).not.toEqual(
      shape(render(<Boxes />).container),
    );
  });
});

describe("Object Storage entity glyph", () => {
  it("is Lucide boxes", () => {
    expect(shape(render(<BucketIcon />).container)).toEqual(
      shape(render(<Boxes />).container),
    );
  });

  it("is not the single box", () => {
    expect(shape(render(<BucketIcon />).container)).not.toEqual(
      shape(render(<Box />).container),
    );
  });
});

describe("Object Storage's two tiers", () => {
  it("gives ONE bucket the single box", () => {
    expect(shape(render(<SingleBucketIcon />).container)).toEqual(
      shape(render(<Box />).container),
    );
  });

  it("keeps the store's stack and a bucket's box apart", () => {
    // The whole point of the split: the detail page must not draw the mark for
    // the collection the reader has just left.
    expect(shape(render(<SingleBucketIcon />).container)).not.toEqual(
      shape(render(<BucketIcon />).container),
    );
  });
});

describe("one glyph per concept", () => {
  it("keeps the three container-ish marks distinct from one another", () => {
    // Secret Containers draws `Package`; none of the three may collide with another.
    const marks = [
      shape(render(<KubernetesIcon />).container),
      shape(render(<BucketIcon />).container),
      shape(render(<SecretContainerIcon />).container),
    ].map((s) => s.join("|"));
    expect(new Set(marks).size).toBe(marks.length);
    expect(marks[2]).toBe(shape(render(<Package />).container).join("|"));
  });
});
