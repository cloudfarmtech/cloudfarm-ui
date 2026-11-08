/**
 * flavor-cells / server-group-cells — the neutrality guard for the two
 * attribute markers (composed from `src/components/patterns/AttributeMarker`).
 *
 * Every categorical marker is neutral: the label (and, where one exists, a
 * glyph) carries the distinction, never a per-value hue (docs/UI-CONVENTIONS.md,
 * "Status, chips and values — the tier contract"). The five flavor categories and
 * the four server-group policies therefore share one visual signature, and the
 * soft-affinity marker has no dashed border.
 *
 * No lint catches a per-value class added inside an existing file, so the guard
 * is a render assertion: the marker's class list must not vary with the value.
 * The test is written against that behaviour, not against the markup.
 */

import { describe, it, expect, afterEach } from "vitest";
import { render, cleanup } from "@testing-library/react";

import { CategoryChip, type FlavorCategory } from "./flavor-cells";
import { PolicyBadge } from "./server-group-cells";

afterEach(cleanup);

const CATEGORIES: FlavorCategory[] = ["general", "compute", "memory", "highclock", "gpu"];
const POLICIES = ["anti-affinity", "affinity", "soft-anti-affinity", "soft-affinity"];

/**
 * The rendered chip's full visual signature: its class list (order-independent)
 * plus its inline style. Reading `className` alone leaves the cheapest bypass
 * open — a per-value hue reintroduced as `style={{ color: TONE[category] }}` is
 * idiomatic React and touches no class at all.
 */
function signatureOf(node: Element | null): string[] {
  const classes = (node?.className ?? "").split(/\s+/).filter(Boolean);
  const inline = node?.getAttribute("style");
  return [...classes, ...(inline ? [`style:${inline}`] : [])].sort();
}

describe("CategoryChip — is neutral", () => {
  it("renders every category through one identical class list", () => {
    const seen = CATEGORIES.map((category) => {
      const { container } = render(<CategoryChip category={category} />);
      const chip = container.firstElementChild;
      expect(chip, `${category} rendered nothing`).not.toBeNull();
      return signatureOf(chip);
    });

    // Any per-category class — a tone, a hue, a fill — shows up here as a class
    // list that differs between two categories.
    for (const classes of seen) expect(classes).toEqual(seen[0]);
  });

  it("keeps the size prop as the only thing that changes the chip", () => {
    const { container: sm } = render(<CategoryChip category="gpu" size="sm" />);
    const { container: md } = render(<CategoryChip category="gpu" size="md" />);
    expect(signatureOf(sm.firstElementChild)).not.toEqual(signatureOf(md.firstElementChild));
  });

  it("renders the friendly label, never the raw family id", () => {
    const { container } = render(<CategoryChip category="highclock" />);
    expect(container.textContent).toBe("High clock speed");
  });
});

describe("PolicyBadge — is neutral", () => {
  it("renders every policy through one identical class list", () => {
    const seen = POLICIES.map((policy) => {
      const { container } = render(<PolicyBadge policy={policy} />);
      const chip = container.firstElementChild;
      expect(chip, `${policy} rendered nothing`).not.toBeNull();
      return signatureOf(chip);
    });

    // This is also the dashed-border guard: a border style that differs between
    // the affinity pair and the soft pair lands here.
    for (const classes of seen) expect(classes).toEqual(seen[0]);
  });

  it("distinguishes the four policies by label and glyph, not by class", () => {
    const labels = POLICIES.map((policy) => {
      const { container } = render(<PolicyBadge policy={policy} />);
      expect(container.querySelector("svg"), `${policy} drew no glyph`).not.toBeNull();
      return container.textContent;
    });
    expect(new Set(labels).size).toBe(POLICIES.length);
  });
});
