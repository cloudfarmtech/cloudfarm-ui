import { describe, it, expect, vi } from "vitest";
import { render, fireEvent, waitFor } from "@testing-library/react";
import { Button } from "./button";

const POINTER_DOWN = {
  pointerId: 1,
  pointerType: "mouse",
  isPrimary: true,
  button: 0,
  buttons: 1,
} as const;
const POINTER_UP = { ...POINTER_DOWN, buttons: 0 };

describe("Button", () => {
  it("renders a native button, defaulting to type=button", () => {
    const { getByRole } = render(<Button>Save</Button>);
    expect(getByRole("button", { name: "Save" }).getAttribute("type")).toBe("button");
  });

  it("forwards the ref to the underlying button element", () => {
    const ref = vi.fn();
    render(<Button ref={ref}>Save</Button>);
    expect(ref).toHaveBeenCalledWith(expect.any(HTMLButtonElement));
  });

  it("still fires onClick and passes through disabled", () => {
    const onClick = vi.fn();
    const { getByRole, rerender } = render(<Button onClick={onClick}>Save</Button>);
    fireEvent.click(getByRole("button"));
    expect(onClick).toHaveBeenCalledTimes(1);

    rerender(
      <Button onClick={onClick} disabled>
        Save
      </Button>,
    );
    expect(getByRole("button").hasAttribute("disabled")).toBe(true);
  });

  it("renders iconLeft before children and iconRight after", () => {
    const { container } = render(
      <Button iconLeft={<span data-testid="left" />} iconRight={<span data-testid="right" />}>
        Save
      </Button>,
    );
    const kids = Array.from(container.querySelector("button")!.childNodes);
    expect((kids[0] as HTMLElement).dataset.testid).toBe("left");
    expect(kids[1]!.textContent).toBe("Save");
    expect((kids[2] as HTMLElement).dataset.testid).toBe("right");
  });

  it("keeps each variant's active: background alongside its hover: background", () => {
    const { getByRole, rerender } = render(<Button variant="primary">Save</Button>);
    expect(getByRole("button").className).toContain("active:bg-[var(--color-primary-hover)]");

    rerender(
      <Button variant="danger" disabled>
        Delete
      </Button>,
    );
    expect(getByRole("button").className).toContain("active:bg-[var(--color-danger-strong)]");
  });

  it("strips the link variant's box model while keeping the size's font step", () => {
    const { getByRole } = render(
      <Button variant="link" size="sm">
        Add pool
      </Button>,
    );
    const classes = getByRole("button").className.split(" ");
    expect(classes).toEqual(expect.arrayContaining(["p-0", "min-h-0", "text-[13px]"]));
    expect(classes).toContain("font-[family-name:var(--font-body)]");
    expect(classes.filter((c) => /^(px|py)-|^min-h-\[|^font-\[family-name:var\(--font-heading/.test(c))).toEqual([]);
  });

  it("applies the regular scale+y press feedback while held, then clears it", async () => {
    const { getByRole } = render(<Button>Save</Button>);
    const btn = getByRole("button");

    fireEvent.pointerDown(btn, POINTER_DOWN);
    await waitFor(() => expect(btn.style.transform).toContain("scale(0.98)"));
    expect(btn.style.transform).toContain("translateY(1px)");

    fireEvent.pointerUp(btn, POINTER_UP);
    await waitFor(() => expect(btn.style.transform).not.toContain("0.98"));
  });

  it("does not animate a disabled button on press", async () => {
    const { getByRole } = render(<Button disabled>Save</Button>);
    const btn = getByRole("button");

    fireEvent.pointerDown(btn, POINTER_DOWN);
    await new Promise((r) => setTimeout(r, 50));
    expect(btn.getAttribute("style") ?? "").not.toContain("scale");
  });
});
