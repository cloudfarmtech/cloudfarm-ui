import { render } from "@testing-library/react";
import { describe, it, expect } from "vitest";
import { Badge } from "./badge";

describe("Badge mono", () => {
  it("uses the heading face by default", () => {
    const { container } = render(<Badge>ok</Badge>);
    const cls = container.firstElementChild!.className;
    expect(cls).toContain("font-[family-name:var(--font-heading)]");
    expect(cls).not.toContain("font-[family-name:var(--font-mono)]");
  });
  it("swaps to the mono face when mono is set", () => {
    const { container } = render(<Badge mono>ab:cd</Badge>);
    const cls = container.firstElementChild!.className;
    expect(cls).toContain("font-[family-name:var(--font-mono)]");
    expect(cls).not.toContain("font-[family-name:var(--font-heading)]");
  });
});

describe("Badge size scale", () => {
  it("defaults to the md step (4px 10px / 0.75rem)", () => {
    const { container } = render(<Badge>ok</Badge>);
    const cls = container.firstElementChild!.className;
    expect(cls).toContain("px-[10px]");
    expect(cls).toContain("py-[4px]");
    expect(cls).toContain("text-[0.75rem]");
  });
  it("the sm step is 2px 8px / 0.6875rem, not a bespoke smaller box", () => {
    const { container } = render(<Badge size="sm">ok</Badge>);
    const cls = container.firstElementChild!.className;
    expect(cls).toContain("px-2");
    expect(cls).toContain("py-[2px]");
    expect(cls).toContain("text-[0.6875rem]");
    expect(cls).not.toContain("px-[9px]");
    expect(cls).not.toContain("py-[3px]");
  });
});

describe("Badge uppercase", () => {
  it("is normal case by default", () => {
    const { container } = render(<Badge>ok</Badge>);
    const cls = container.firstElementChild!.className;
    expect(cls).not.toContain("uppercase");
  });
  it("opts into uppercase + wide tracking when uppercase is set", () => {
    const { container } = render(<Badge uppercase>ok</Badge>);
    const cls = container.firstElementChild!.className;
    expect(cls).toContain("uppercase");
    expect(cls).toContain("tracking-[var(--ls-wide)]");
  });
});
