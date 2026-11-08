/**
 * PickerSurface.test.tsx — the loading branch must reserve the shape the READY
 * branch will draw, and no more of it.
 *
 * A plain Select (Availability zone, Image, Flavor, Boot volume type, Server
 * group, SSH key pair…) must not wait as two stacked fields and resolve to one.
 * The count is a consequence of `shape`, and the only shape allowed to move off
 * its default is `cards`, whose length cannot be known while the list is still
 * loading.
 *
 * One test at the pattern, not one per consumer (CONTRIBUTING.md, "Verification":
 * shared pattern behaviour). The repo-wide half of the rule — that no call site
 * hand-picks a multi-bar stack for a single control — is a source scan, and lives
 * in `picker-surface-rows-guard.test.ts` beside this file.
 */
import { render, screen, cleanup } from "@testing-library/react";
import { describe, it, expect, afterEach } from "vitest";
import { PickerSurface } from "./PickerSurface";

afterEach(cleanup);

/** The skeleton bars inside the loading branch, whatever their shape class.
 *  `.skel` is `skeleton.module.css`'s shared shimmer, composed onto every one
 *  of them; matched as a hashed module class, the way the corpus does. */
const bars = (container: HTMLElement) => Array.from(container.querySelectorAll('[class*="skel"]'));

describe("PickerSurface loading geometry", () => {
  it("draws ONE bar for a control — the default shape", () => {
    const { container } = render(
      <PickerSurface state="loading">
        <select aria-label="Availability zone" />
      </PickerSurface>,
    );
    expect(bars(container)).toHaveLength(1);
  });

  it("marks the wait with aria-busy", () => {
    const { container } = render(
      <PickerSurface state="loading">
        <select aria-label="Availability zone" />
      </PickerSurface>,
    );
    expect(container.querySelector('[aria-busy="true"]')).not.toBeNull();
  });

  it("draws ONE block for a panel — a transfer tray is not a stack of fields", () => {
    const { container } = render(
      <PickerSurface state="loading" shape="panel">
        <div />
      </PickerSurface>,
    );
    expect(bars(container)).toHaveLength(1);
  });

  it("draws two bars for a card list, whose length is unknowable while loading", () => {
    const { container } = render(
      <PickerSurface state="loading" shape="cards">
        <div />
      </PickerSurface>,
    );
    expect(bars(container)).toHaveLength(2);
  });

  it("honours an explicit row count", () => {
    const { container } = render(
      <PickerSurface state="loading" shape="cards" rows={4}>
        <div />
      </PickerSurface>,
    );
    expect(bars(container)).toHaveLength(4);
  });

  it("sizes each shape from its own content, not from one shared bar", () => {
    const seen = new Set<string>();
    for (const shape of ["control", "cards", "panel"] as const) {
      const { container } = render(
        <PickerSurface state="loading" shape={shape}>
          <div />
        </PickerSurface>,
      );
      const bar = bars(container)[0];
      expect(bar).toBeDefined();
      seen.add(bar.className);
      cleanup();
    }
    expect(seen.size).toBe(3);
  });

  it("renders the children once ready, with no placeholder left behind", () => {
    const { container } = render(
      <PickerSurface state="ready">
        <select aria-label="Availability zone" />
      </PickerSurface>,
    );
    expect(screen.getByLabelText("Availability zone")).toBeInTheDocument();
    expect(bars(container)).toHaveLength(0);
  });
});
