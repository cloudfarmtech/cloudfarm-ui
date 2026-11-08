import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { FolderPicker } from "./folder-picker";

const ENTRIES = [{ name: "reports" }, { name: "images" }];

function picker(props: Partial<React.ComponentProps<typeof FolderPicker>> = {}) {
  return render(
    <FolderPicker
      bucket="docs"
      path=""
      onPathChange={props.onPathChange ?? vi.fn()}
      entries={ENTRIES}
      {...props}
    />,
  );
}

describe("FolderPicker", () => {
  it("descends into a folder, handing back the FULL prefix", async () => {
    const onPathChange = vi.fn();
    picker({ onPathChange });

    await userEvent.click(screen.getByRole("button", { name: /reports/ }));
    expect(onPathChange).toHaveBeenCalledWith("reports/");
  });

  it("builds the next prefix from the level it is already in", async () => {
    const onPathChange = vi.fn();
    picker({ path: "a/b/", onPathChange, entries: [{ name: "c" }] });

    await userEvent.click(screen.getByRole("button", { name: /^c$/ }));
    expect(onPathChange).toHaveBeenCalledWith("a/b/c/");
  });

  it("offers no way up at the bucket root, because there is nowhere above it", () => {
    picker({ path: "" });

    expect(screen.queryByRole("button", { name: /Up one level/ })).not.toBeInTheDocument();
  });

  it("goes up exactly one level", async () => {
    const onPathChange = vi.fn();
    picker({ path: "a/b/c/", onPathChange });

    await userEvent.click(screen.getByRole("button", { name: /Up one level/ }));
    expect(onPathChange).toHaveBeenCalledWith("a/b/");
  });

  it("goes up from the first level to the bucket root, not to a stray prefix", async () => {
    const onPathChange = vi.fn();
    picker({ path: "a/", onPathChange });

    await userEvent.click(screen.getByRole("button", { name: /Up one level/ }));
    expect(onPathChange).toHaveBeenCalledWith("");
  });

  it("keeps the ascend control in the trail, never as a row in the level", () => {
    // "Up" is navigation, not a folder. Rendered among the entries it reads as
    // a folder called "..", and select-all-style reasoning starts counting it.
    picker({ path: "a/", entries: [{ name: "b" }, { name: "c" }] });

    const up = screen.getByRole("button", { name: "Up one level" });
    expect(up).not.toHaveTextContent(/\S/);
    expect(up.closest("[class*='trail']")).not.toBeNull();
  });

  describe("the trail", () => {
    it("returns to the bucket root from the bucket crumb", async () => {
      const onPathChange = vi.fn();
      picker({ path: "a/b/", onPathChange });

      await userEvent.click(screen.getByRole("button", { name: "docs" }));
      expect(onPathChange).toHaveBeenCalledWith("");
    });

    it("jumps back to an intermediate level", async () => {
      const onPathChange = vi.fn();
      picker({ path: "a/b/c/", onPathChange });

      await userEvent.click(screen.getByRole("button", { name: "a" }));
      expect(onPathChange).toHaveBeenCalledWith("a/");
    });

    it("does not make the level you are standing IN a button", () => {
      picker({ path: "a/b/" });

      expect(screen.queryByRole("button", { name: "b" })).not.toBeInTheDocument();
      expect(screen.getByText("b")).toBeInTheDocument();
    });
  });

  it("says nothing at all about an empty level", () => {
    // Every level is a legal destination, so there is nothing to warn about —
    // and a sentence here would land exactly when the operator has decided to
    // stop browsing.
    picker({ entries: [] });

    expect(screen.queryByText(/valid destination/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/no folders/i)).not.toBeInTheDocument();
  });

  describe("a folder held closed", () => {
    // `disabledPaths` says WHICH folders are closed; `closedReason` only says
    // WHY. Two props, one contract — a reason on its own closes nothing.
    it("is closed by its full prefix, and says why beside the row", () => {
      picker({
        entries: [{ name: "reports", closedReason: "The object is already here." }],
        disabledPaths: ["reports/"],
      });

      const row = screen.getByRole("button", { name: /reports/ });
      expect(row).toBeDisabled();
      expect(row).toHaveAttribute("title", "The object is already here.");
      expect(screen.getByText("The object is already here.")).toBeInTheDocument();
    });

    // The fallback is VISIBLE, exactly as an explicit `closedReason` is. A closed
    // row carries the native `disabled`, so it is out of the tab order and its
    // `title` is reachable by mouse hover alone — without visible text the
    // operator would be told nothing at all.
    it("still says it is closed when no reason was given, beside the row and not only in `title`", () => {
      picker({ path: "a/", entries: [{ name: "b" }], disabledPaths: ["a/b/"] });

      const row = screen.getByRole("button", { name: /Not a valid destination/ });
      expect(row).toBeDisabled();
      expect(row).toHaveAttribute("title", "Not a valid destination");
      expect(screen.getByText("Not a valid destination")).toBeInTheDocument();
    });

    it("is NOT closed by a reason alone — the reason is not the gate", async () => {
      const onPathChange = vi.fn();
      picker({
        entries: [{ name: "reports", closedReason: "The object is already here." }],
        onPathChange,
      });

      const row = screen.getByRole("button", { name: /reports/ });
      expect(row).toBeEnabled();
      await userEvent.click(row);
      expect(onPathChange).toHaveBeenCalledWith("reports/");
    });
  });

  it("titles an open folder with what clicking it does", () => {
    picker({ entries: [{ name: "reports" }] });

    expect(screen.getByRole("button", { name: /reports/ })).toHaveAttribute(
      "title",
      "Open reports",
    );
  });

  it("skeletons the level rather than showing it as empty", () => {
    picker({ state: "loading", entries: [{ name: "reports" }] });

    expect(screen.queryByRole("button", { name: /reports/ })).not.toBeInTheDocument();
  });

  it("offers a retry when the level could not be read", async () => {
    const onRetry = vi.fn();
    picker({ state: "error", onRetry });

    await userEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(onRetry).toHaveBeenCalledOnce();
  });

  it("states no resulting path — that belongs to the surface using it", () => {
    // Without the consumer's own field the browse has no readable result, and a
    // caption inside the card is not something anyone reads or copies.
    picker({ path: "a/b/", entries: [{ name: "c" }] });

    expect(screen.queryByText(/docs\/a\/b\//)).not.toBeInTheDocument();
  });
});
