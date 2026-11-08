import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { DialogShell } from "./DialogShell";

describe("DialogShell", () => {
  it("renders the header title", () => {
    render(
      <DialogShell open onOpenChange={() => {}} title="Shell title">
        body
      </DialogShell>,
    );
    expect(screen.getByText("Shell title")).toBeInTheDocument();
  });

  it("renders children in the body", () => {
    render(
      <DialogShell open onOpenChange={() => {}} title="t">
        <div data-testid="shell-body">body content</div>
      </DialogShell>,
    );
    expect(screen.getByTestId("shell-body")).toBeInTheDocument();
  });

  it("renders the actions slot", () => {
    render(
      <DialogShell open onOpenChange={() => {}} title="t" actions={<button>Footer action</button>}>
        body
      </DialogShell>,
    );
    expect(screen.getByRole("button", { name: "Footer action" })).toBeInTheDocument();
  });

  it("renders no footer band at all when neither slot is filled", () => {
    const { baseElement } = render(
      <DialogShell open onOpenChange={() => {}} title="t">
        body
      </DialogShell>,
    );
    expect(baseElement.querySelectorAll("button")).toHaveLength(1); // the header X only
  });

  it("calls onOpenChange(false) when the close button is clicked", () => {
    const onOpenChange = vi.fn();
    render(
      <DialogShell open onOpenChange={onOpenChange} title="t">
        body
      </DialogShell>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("does not wrap content in a form when onSubmit is omitted", () => {
    const { baseElement } = render(
      <DialogShell open onOpenChange={() => {}} title="t">
        body
      </DialogShell>,
    );
    expect(baseElement.querySelector("form")).toBeNull();
  });

  it("wraps body+footer in a form and fires onSubmit when provided", () => {
    const onSubmit = vi.fn((e: React.FormEvent) => e.preventDefault());
    const { baseElement } = render(
      <DialogShell
        open
        onOpenChange={() => {}}
        title="t"
        onSubmit={onSubmit}
        actions={<button type="submit">Submit</button>}
      >
        body
      </DialogShell>,
    );
    const form = baseElement.querySelector("form");
    expect(form).not.toBeNull();
    fireEvent.submit(form as HTMLFormElement);
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });
});

// The header title never wraps: past MID_CLIP_MIN it clips in the MIDDLE, so
// the tail of a resource name — the half that tells two rows apart — survives.
// These are the shell's contract, not each role's: ConfirmDialog, FormDialog
// and ViewDialog all reach the header only through here.
describe("DialogShell — the middle-clipped title", () => {
  const LONG = "a-very-long-resource-name-that-overflows-the-panel-suffix";
  const SHORT = "Delete database instance repl";

  it("keeps the COMPLETE title as the heading's accessible name", () => {
    render(
      <DialogShell open onOpenChange={() => {}} title={LONG}>
        body
      </DialogShell>,
    );
    expect(screen.getByRole("heading", { name: LONG })).toBeInTheDocument();
    // Radix labels the dialog BY the heading, so the panel's own name rides on
    // the same fix — the split would corrupt it too, not just the heading's.
    expect(screen.getByRole("dialog", { name: LONG })).toBeInTheDocument();
  });

  it("leaks no ellipsis into the DOM — truncation is CSS only", () => {
    render(
      <DialogShell open onOpenChange={() => {}} title={LONG}>
        body
      </DialogShell>,
    );
    const heading = screen.getByRole("heading", { name: LONG });
    expect(heading.textContent).toBe(LONG);
    expect(heading.textContent).not.toContain("\u2026");
  });

  // MidClip moves a boundary space to the START of the tail and
  // `.midClipTail`'s `white-space: pre` renders it, so the tail leading with a
  // real word-separating space is the correct outcome. A space left at the END
  // of the head span would collapse and paint "Rebuild instance" as
  // "Rebuildinstance".
  it("keeps the boundary space instead of silently dropping it", () => {
    const SPACED = "Delete the database instance repl-32";
    const { baseElement } = render(
      <DialogShell open onOpenChange={() => {}} title={SPACED}>
        body
      </DialogShell>,
    );
    const heading = baseElement.querySelector("[data-slot='dialog-title']") as HTMLElement;
    const parts = Array.from(heading.querySelectorAll("span span")).map((n) => n.textContent);
    expect(parts.join("")).toBe(SPACED);
    expect(parts[1]).toBe(" repl-32");
  });

  it("names the heading outright, so the split point cannot corrupt the name", () => {
    // A title split across a space would otherwise announce as "…objectstorage".
    const SPACED = "Set up the EC2 key for object storage";
    render(
      <DialogShell open onOpenChange={() => {}} title={SPACED}>
        body
      </DialogShell>,
    );
    expect(screen.getByRole("heading", { name: SPACED })).toHaveAttribute("aria-label", SPACED);
  });

  it("carries the full text on `title`, so a clipped header reads on hover", () => {
    render(
      <DialogShell open onOpenChange={() => {}} title={LONG}>
        body
      </DialogShell>,
    );
    expect(screen.getByRole("heading", { name: LONG })).toHaveAttribute("title", LONG);
  });

  it("splits the title into a clipping head and a whole tail", () => {
    const { baseElement } = render(
      <DialogShell open onOpenChange={() => {}} title={LONG}>
        body
      </DialogShell>,
    );
    const heading = baseElement.querySelector("[data-slot='dialog-title']") as HTMLElement;
    const parts = Array.from(heading.querySelectorAll("span span")).map((n) => n.textContent);
    expect(parts).toHaveLength(2);
    expect(parts.join("")).toBe(LONG);
    // The tail is what disambiguates, so it is the half that must stay whole.
    expect(parts[1]).toBe(LONG.slice(-8));
  });

  it("adds no tooltip to a title too short for any panel to truncate", () => {
    // MidClip renders it un-split, so nothing can be hidden and a native
    // tooltip would only repeat a fully visible heading.
    render(
      <DialogShell open onOpenChange={() => {}} title="Rebuild">
        body
      </DialogShell>,
    );
    const heading = screen.getByRole("heading", { name: "Rebuild" });
    expect(heading).not.toHaveAttribute("title");
    expect(heading).not.toHaveAttribute("aria-label");
  });

  it("clips a SHORT title on the same path — length is not a proxy for width", () => {
    // In a compact (440) header carrying an icon and a `kind` eyebrow, a title
    // this length already wraps to two lines. No threshold, therefore, or the
    // band under it keeps doing the one forbidden thing.
    render(
      <DialogShell open onOpenChange={() => {}} title={SHORT}>
        body
      </DialogShell>,
    );
    const heading = screen.getByRole("heading", { name: SHORT });
    expect(heading.textContent).toBe(SHORT);
    expect(heading).toHaveAttribute("title", SHORT);
    expect(heading.className).toContain("titleClipped");
  });

  it("passes a non-string title straight through", () => {
    render(
      <DialogShell
        open
        onOpenChange={() => {}}
        title={<span data-testid="composed-title">Composed by the screen</span>}
      >
        body
      </DialogShell>,
    );
    expect(screen.getByTestId("composed-title")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Composed by the screen" })).toBeInTheDocument();
  });
});

// The in-flight lock and the one-time-secret interlock. Both lock the SAME affordances, so the
// tests assert them together: if a future edit locks only the X, this fails.
describe("DialogShell — the lock", () => {
  it("pending disables the X, sets aria-busy and ignores a dismiss", () => {
    const onOpenChange = vi.fn();
    render(
      <DialogShell open onOpenChange={onOpenChange} title="t" pending>
        body
      </DialogShell>,
    );
    const close = screen.getByRole("button", { name: "Close" });
    expect(close).toBeDisabled();
    expect(screen.getByRole("dialog")).toHaveAttribute("aria-busy", "true");
    close.click();
    expect(onOpenChange).not.toHaveBeenCalled();
  });

  it("dismissible={false} disables the X and ignores a dismiss, without aria-busy", () => {
    const onOpenChange = vi.fn();
    render(
      <DialogShell open onOpenChange={onOpenChange} title="t" dismissible={false}>
        body
      </DialogShell>,
    );
    const close = screen.getByRole("button", { name: "Close" });
    expect(close).toBeDisabled();
    expect(screen.getByRole("dialog")).not.toHaveAttribute("aria-busy");
    close.click();
    expect(onOpenChange).not.toHaveBeenCalled();
  });

  it("is dismissible by default", () => {
    const onOpenChange = vi.fn();
    render(
      <DialogShell open onOpenChange={onOpenChange} title="t">
        body
      </DialogShell>,
    );
    screen.getByRole("button", { name: "Close" }).click();
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });
});

describe("DialogShell — focus on open", () => {
  it("lands on the first control in the BODY, not on the header X", async () => {
    render(
      <DialogShell open onOpenChange={() => {}} title="t" actions={<button>Delete</button>}>
        <input aria-label="first field" />
      </DialogShell>,
    );
    expect(await screen.findByLabelText("first field")).toHaveFocus();
  });

  it("falls back to the dismiss action when the body has no control", async () => {
    render(
      <DialogShell
        open
        onOpenChange={() => {}}
        title="t"
        actions={
          <>
            <button data-dialog-dismiss="">Cancel</button>
            <button>Delete</button>
          </>
        }
      >
        plain text only
      </DialogShell>,
    );
    expect(await screen.findByRole("button", { name: "Cancel" })).toHaveFocus();
  });
});
