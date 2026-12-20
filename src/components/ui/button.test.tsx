import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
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

describe("Button — reason", () => {
  const REASON = "Wait for the server to finish building";

  it("is aria-disabled, not natively disabled, and a Tab stop", async () => {
    const user = userEvent.setup();
    render(<Button reason={REASON}>Save</Button>);
    const btn = screen.getByRole("button", { name: "Save" });

    expect(btn).toHaveAttribute("aria-disabled", "true");
    expect(btn).not.toHaveAttribute("disabled");
    await user.tab();
    expect(btn).toHaveFocus();
  });

  it("describes the button by its reason and keeps its name", () => {
    render(<Button reason={REASON}>Save</Button>);
    const btn = screen.getByRole("button");

    expect(btn).toHaveAccessibleName("Save");
    expect(btn).toHaveAccessibleDescription(REASON);
  });

  it("shows the reason in a tooltip on focus", async () => {
    const user = userEvent.setup();
    render(<Button reason={REASON}>Save</Button>);

    await user.tab();
    expect(await screen.findByRole("tooltip")).toHaveTextContent(REASON);
    expect(screen.getByRole("button")).toHaveAccessibleDescription(REASON);
  });

  it("swallows click, Enter and Space", async () => {
    const user = userEvent.setup();
    const onClick = vi.fn();
    render(
      <Button reason={REASON} onClick={onClick}>
        Save
      </Button>,
    );

    await user.click(screen.getByRole("button"));
    await user.keyboard("{Enter}");
    await user.keyboard(" ");
    expect(onClick).not.toHaveBeenCalled();
  });

  it("forwards keys other than Enter and Space", async () => {
    const user = userEvent.setup();
    const onKeyDown = vi.fn();
    render(
      <Button reason={REASON} onKeyDown={onKeyDown}>
        Save
      </Button>,
    );

    await user.tab();
    await user.keyboard("{ArrowDown}{Enter}");
    expect(onKeyDown).toHaveBeenCalledTimes(1);
    expect(onKeyDown.mock.calls[0]![0].key).toBe("ArrowDown");
  });

  it("blocks submit, including implicit submission", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn((event: React.FormEvent) => event.preventDefault());
    render(
      <form onSubmit={onSubmit}>
        <input aria-label="Name" />
        <Button type="submit" reason={REASON}>
          Save
        </Button>
      </form>,
    );

    await user.click(screen.getByRole("button"));
    await user.type(screen.getByLabelText("Name"), "x{Enter}");
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("honours aria-disabled without a reason", async () => {
    const user = userEvent.setup();
    const onClick = vi.fn();
    render(
      <Button aria-disabled onClick={onClick}>
        Save
      </Button>,
    );
    const btn = screen.getByRole("button");

    await user.click(btn);
    await user.tab();
    await user.keyboard("{Enter}");
    expect(onClick).not.toHaveBeenCalled();
    expect(btn).not.toHaveAttribute("aria-describedby");
    expect(screen.queryByRole("tooltip")).not.toBeInTheDocument();
  });

  it("wins over disabled and title", () => {
    render(
      <Button reason={REASON} disabled title="Native tip">
        Save
      </Button>,
    );
    const btn = screen.getByRole("button");

    expect(btn).not.toHaveAttribute("disabled");
    expect(btn).not.toHaveAttribute("title");
  });

  it("merges a caller's aria-describedby", () => {
    render(
      <>
        <p id="extra">Extra context</p>
        <Button reason={REASON} aria-describedby="extra">
          Save
        </Button>
      </>,
    );

    expect(screen.getByRole("button")).toHaveAccessibleDescription(`Extra context ${REASON}`);
  });

  it("an empty reason renders an enabled button with no aria-disabled", async () => {
    const user = userEvent.setup();
    const onClick = vi.fn();
    render(
      <Button reason="" onClick={onClick}>
        Save
      </Button>,
    );
    const btn = screen.getByRole("button");

    expect(btn).not.toHaveAttribute("aria-disabled");
    expect(btn).not.toHaveAttribute("aria-describedby");
    await user.click(btn);
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it("does not animate on press", async () => {
    render(<Button reason={REASON}>Save</Button>);
    const btn = screen.getByRole("button");

    fireEvent.pointerDown(btn, POINTER_DOWN);
    await new Promise((r) => setTimeout(r, 50));
    expect(btn.getAttribute("style") ?? "").not.toContain("scale");
  });

  it("carries the aria-disabled treatment", () => {
    render(
      <Button variant="primary" reason={REASON}>
        Save
      </Button>,
    );
    const cls = screen.getByRole("button").className;

    expect(cls).toContain("aria-disabled:opacity-50");
    expect(cls).toContain("aria-disabled:cursor-not-allowed");
    expect(cls).toContain("aria-disabled:hover:bg-primary");
  });

  it("forwards its ref to the button", () => {
    const ref = vi.fn();
    render(
      <Button ref={ref} reason={REASON}>
        Save
      </Button>,
    );
    expect(ref).toHaveBeenCalledWith(expect.any(HTMLButtonElement));
  });
});
