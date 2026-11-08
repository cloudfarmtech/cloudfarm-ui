import { describe, it, expect } from "vitest";
import { render } from "@testing-library/react";
import { Textarea } from "./textarea";

describe("Textarea — aria-invalid destructive border", () => {
  it("carries the aria-invalid destructive-border variant, matching Input", () => {
    const { getByRole } = render(<Textarea aria-label="x" />);
    expect(getByRole("textbox").className).toContain(
      "aria-[invalid=true]:border-destructive",
    );
    expect(getByRole("textbox").className).toContain(
      "aria-[invalid=true]:focus-visible:ring-0",
    );
  });
});

describe("Textarea — monospace font", () => {
  it("applies the monospace font family only when mono is set", () => {
    const { rerender, getByRole } = render(<Textarea aria-label="x" />);
    expect(getByRole("textbox").className).not.toContain("font-[family-name:var(--font-mono)]");
    rerender(<Textarea aria-label="x" mono />);
    expect(getByRole("textbox").className).toContain("font-[family-name:var(--font-mono)]");
  });
});
