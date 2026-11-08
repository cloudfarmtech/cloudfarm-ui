import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { BackupStatusCell, IncrementalCell } from "./backup-cells";

/**
 * Backup Type: the type must read as GLYPH + TEXT (never colour alone — an
 * incremental depends on a base), and a bespoke bordered chip hand-rolled per
 * screen would drift. The shared Badge with its `icon` slot is the one cell both
 * the /backups list and the Volumes-detail sub-table render.
 */
describe("IncrementalCell — Backup Type is the shared Badge, glyph + text", () => {
  it("renders 'Full' / 'Incremental' through the shared Badge — soft neutral tint, no border, mono", () => {
    // The Badge is wrapped in a ReasonTooltip (accessible focusable span), so
    // the query for the Badge itself is scoped by its distinctive classes
    // rather than "the first span in the tree".
    const { container: full } = render(<IncrementalCell incremental={false} />);
    const fullBadge = full.querySelector('span[class*="rounded-full"]')!;
    expect(fullBadge.textContent).toBe("Full");
    expect(fullBadge.className).toContain("bg-[var(--color-neutral-tint)]");
    expect(fullBadge.className).toContain("rounded-full");
    expect(fullBadge.className).toContain("font-[family-name:var(--font-mono)]");
    expect(fullBadge.className).not.toContain("border");

    const { container: incr } = render(<IncrementalCell incremental />);
    expect(incr.querySelector('span[class*="rounded-full"]')!.textContent).toBe("Incremental");
  });

  it("carries a leading glyph on BOTH values — meaning never rests on colour alone", () => {
    const { container: full } = render(<IncrementalCell incremental={false} />);
    expect(full.querySelector("svg")).not.toBeNull();

    const { container: incr } = render(<IncrementalCell incremental />);
    expect(incr.querySelector("svg")).not.toBeNull();
  });

  it("keeps both values on the same neutral tone — Full and Incremental are peers, not a good state and a worse one", () => {
    const { container: full } = render(<IncrementalCell incremental={false} />);
    const { container: incr } = render(<IncrementalCell incremental />);
    expect(full.querySelector('span[class*="rounded-full"]')!.className).toContain("bg-[var(--color-neutral-tint)]");
    expect(incr.querySelector('span[class*="rounded-full"]')!.className).toContain("bg-[var(--color-neutral-tint)]");
  });
});

/**
 * An unrecognized/unmapped Cinder backup status must render the NEUTRAL
 * grey-dot treatment: never a spinner (claims ongoing work) and never a green
 * success dot. Mapped statuses keep their treatment.
 */
describe("BackupStatusCell — unknown status ⇒ neutral grey dot (never spinner / never success)", () => {
  it("renders the neutral dot, no spinner, and no success dot for an unmapped status", () => {
    const { container } = render(<BackupStatusCell status="frobnicated" failReason="" />);
    expect(container.querySelector('[class*="dotNeutral"]')).not.toBeNull();
    expect(container.querySelector('[class*="spinner"]')).toBeNull();
    expect(container.querySelector('[class*="dotSuccess"]')).toBeNull();
  });

  it("echoes the raw status verbatim as the label (never Title-cased, never blank)", () => {
    const { container } = render(<BackupStatusCell status="frobnicated" failReason="" />);
    expect(container.textContent).toContain("frobnicated");
  });
});

describe("BackupStatusCell — mapped statuses keep their treatment", () => {
  it("available ⇒ success dot (no spinner)", () => {
    const { container } = render(<BackupStatusCell status="available" failReason="" />);
    expect(container.querySelector('[class*="dotSuccess"]')).not.toBeNull();
    expect(container.querySelector('[class*="spinner"]')).toBeNull();
  });

  it("creating ⇒ spinner (progress)", () => {
    const { container } = render(<BackupStatusCell status="creating" failReason="" />);
    expect(container.querySelector('[class*="spinner"]')).not.toBeNull();
    expect(container.querySelector('[class*="dotNeutral"]')).toBeNull();
  });

  it("error ⇒ error dot (no spinner, no neutral)", () => {
    const { container } = render(<BackupStatusCell status="error" failReason="disk full" />);
    expect(container.querySelector('[class*="dotError"]')).not.toBeNull();
    expect(container.querySelector('[class*="spinner"]')).toBeNull();
    expect(container.querySelector('[class*="dotNeutral"]')).toBeNull();
  });
});

/**
 * Full and Incremental are PEERS. The glyph shape (and the word beside it)
 * carries the distinction; colour does not. An information hue on the
 * incremental glyph would make one of the two look like a state the other was
 * not in — the exact reading the neutral badge tone avoids.
 */
describe("IncrementalCell — both glyphs wear the same muted tone", () => {
  function glyphColor(node: HTMLElement): string | undefined {
    const wrapper = node.querySelector('span[aria-hidden="true"]') as HTMLElement | null;
    return wrapper?.style.color;
  }

  it("gives Incremental the same glyph colour as Full", () => {
    const { container: full } = render(<IncrementalCell incremental={false} />);
    const { container: incr } = render(<IncrementalCell incremental />);
    expect(glyphColor(incr)).toBe("var(--text-muted)");
    expect(glyphColor(incr)).toBe(glyphColor(full));
  });
});
