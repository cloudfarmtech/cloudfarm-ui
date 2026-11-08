import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, waitFor, fireEvent, act } from "@testing-library/react";

import { KeyValueSection } from "./KeyValueSection";
import { toast } from "@/components/ui/toast";

const ROWS = [
  { key: "environment", value: "production" },
  { key: "owner", value: "platform-team" },
];

afterEach(() => {
  vi.restoreAllMocks();
});

describe("KeyValueSection — read-only", () => {
  it("renders every pair as key and value text", () => {
    render(<KeyValueSection rows={ROWS} noun="metadata" emptyText="No metadata added yet." />);
    expect(screen.getByText("environment")).toBeInTheDocument();
    expect(screen.getByText("production")).toBeInTheDocument();
    expect(screen.getByText("owner")).toBeInTheDocument();
    expect(screen.getByText("platform-team")).toBeInTheDocument();
  });

  it("renders NO column header row — a Key/Value header labels nothing the reader cannot see", () => {
    render(<KeyValueSection rows={ROWS} noun="metadata" emptyText="No metadata added yet." />);
    expect(screen.queryByText("Key")).not.toBeInTheDocument();
    expect(screen.queryByText("Value")).not.toBeInTheDocument();
    expect(screen.queryByRole("columnheader")).not.toBeInTheDocument();
  });

  it("carries the full value in a native title on both cells (clipped-cell contract)", () => {
    render(<KeyValueSection rows={ROWS} noun="metadata" emptyText="No metadata added yet." />);
    expect(screen.getByText("production")).toHaveAttribute("title", "production");
    expect(screen.getByText("environment")).toHaveAttribute("title", "environment");
  });

  it("renders a missing value as a muted em dash with no title", () => {
    render(<KeyValueSection rows={[{ key: "os_admin_user", value: "" }]} noun="property" emptyText="No custom properties yet." />);
    const dash = screen.getByText("—");
    expect(dash).toBeInTheDocument();
    expect(dash).not.toHaveAttribute("title");
  });

  it("shows the section's own empty sentence when there are no rows", () => {
    render(<KeyValueSection rows={[]} noun="label" emptyText="No labels set on this cluster." />);
    expect(screen.getByText("No labels set on this cluster.")).toBeInTheDocument();
  });

  it("renders the skeleton, not the data, while loading", () => {
    render(<KeyValueSection rows={ROWS} noun="metadata" emptyText="No metadata added yet." loading />);
    expect(screen.getByTestId("kv-loading")).toBeInTheDocument();
    expect(screen.queryByText("environment")).not.toBeInTheDocument();
  });

  it("renders a provenance note above the list when given", () => {
    render(
      <KeyValueSection
        rows={ROWS}
        noun="encryption setting"
        emptyText="No encryption metadata."
        note="Read-only — per-volume LUKS encryption, defined by the volume type."
      />,
    );
    expect(screen.getByText(/defined by the volume type/)).toBeInTheDocument();
  });

  it("read-only sections reserve NO action track", () => {
    const { container } = render(
      <KeyValueSection rows={ROWS} noun="label" emptyText="No labels set on this cluster." />,
    );
    const list = container.querySelector("[data-kv-list]") as HTMLElement;
    expect(list.style.getPropertyValue("--kv-actions-w")).toBe("0px");
  });

  it("writes a flagged value's copy to the clipboard and shows the `Copied <key>` toast — the ONE path, with no per-consumer opt-out", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.assign(navigator, { clipboard: { writeText } });
    const success = vi.spyOn(toast, "success").mockImplementation(() => "");
    render(
      <KeyValueSection
        rows={[{ key: "kernel_id", value: "8f14e45f", copy: true }]}
        noun="property"
        emptyText="No custom properties yet."
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Copy kernel_id" }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith("8f14e45f"));
    await waitFor(() => expect(success).toHaveBeenCalledWith("Copied kernel_id", "8f14e45f"));
  });

  it("offers no copy affordance on a row that did not ask for one", () => {
    render(<KeyValueSection rows={ROWS} noun="metadata" emptyText="No metadata added yet." />);
    expect(screen.queryByRole("button", { name: /^Copy / })).not.toBeInTheDocument();
  });
});

describe("KeyValueSection — row actions", () => {
  const base = {
    rows: ROWS,
    noun: "metadata",
    emptyText: "No metadata added yet.",
    canEdit: true,
    canRemove: true,
  };

  it("names the row actions `<verb> <noun> <key>` — the shape the e2e specs assert on", () => {
    render(<KeyValueSection {...base} />);
    expect(screen.getByRole("button", { name: "Edit metadata environment" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Remove metadata environment" })).toBeInTheDocument();
  });

  it("honours removeVerb for a row that is deleted, not removed", () => {
    render(<KeyValueSection {...base} removeVerb="Delete" />);
    expect(screen.getByRole("button", { name: "Delete metadata environment" })).toBeInTheDocument();
  });

  it("reserves the two-action track at 84px", () => {
    const { container } = render(<KeyValueSection {...base} />);
    const list = container.querySelector("[data-kv-list]") as HTMLElement;
    expect(list.style.getPropertyValue("--kv-actions-w")).toBe("84px");
  });

  it("reserves 56px when the section has one action", () => {
    const { container } = render(<KeyValueSection {...base} canEdit={false} />);
    const list = container.querySelector("[data-kv-list]") as HTMLElement;
    expect(list.style.getPropertyValue("--kv-actions-w")).toBe("56px");
  });

  it("keeps the revealed actions in the tab order so keyboard focus reveals what hover reveals", () => {
    render(<KeyValueSection {...base} />);
    // Not aria-hidden, not disabled, not tabIndex -1 — the CSS reveal is opacity only.
    const edit = screen.getByRole("button", { name: "Edit metadata environment" });
    expect(edit).not.toHaveAttribute("aria-hidden");
    expect(edit).not.toBeDisabled();
    expect(edit).not.toHaveAttribute("tabindex", "-1");
  });

  it("gives the enabled trash danger tone", () => {
    render(<KeyValueSection {...base} />);
    const trash = screen.getByRole("button", { name: "Remove metadata environment" });
    expect(trash.className).toMatch(/danger/);
  });

  it("a gated section keeps its actions VISIBLE but disabled, and never danger-toned", () => {
    render(<KeyValueSection {...base} gate={{ ok: false, reason: "You don't have permission to edit this image" }} />);
    const edit = screen.getByRole("button", { name: "Edit metadata environment" });
    const trash = screen.getByRole("button", { name: "Remove metadata environment" });
    expect(edit).toBeDisabled();
    expect(trash).toBeDisabled();
    expect(trash.className).not.toMatch(/danger/);
  });

  it("wraps a gated action in ReasonTooltip's focusable carrier — a disabled <button> fires no pointer events, so the reason is only reachable through this wrapper", async () => {
    render(
      <KeyValueSection
        {...base}
        gate={{ ok: false, reason: "You don't have permission to edit this image" }}
      />,
    );
    const edit = screen.getByRole("button", { name: "Edit metadata environment" });
    // ReasonTooltip's model (reason-tooltip.test.tsx): the reason is reachable
    // through a focusable ancestor span carrying `tabIndex={0}`, not through
    // the disabled button itself.
    const trigger = edit.closest("[tabindex]") as HTMLElement | null;
    expect(trigger).not.toBeNull();
    expect(trigger).toHaveAttribute("tabIndex", "0");
    fireEvent.focus(trigger!);
    expect(
      await screen.findByText("You don't have permission to edit this image"),
    ).toBeInTheDocument();
  });

  it("calls onRemove with the row — the screen owns the confirm step", () => {
    const onRemove = vi.fn();
    render(<KeyValueSection {...base} onRemove={onRemove} />);
    screen.getByRole("button", { name: "Remove metadata owner" }).click();
    expect(onRemove).toHaveBeenCalledWith(expect.objectContaining({ key: "owner" }));
  });

  it("exempts a row that opted out of a capability", () => {
    render(<KeyValueSection {...base} rows={[{ key: "locked", value: "x", editable: false, removable: false }]} />);
    expect(screen.queryByRole("button", { name: /^Edit metadata/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Remove metadata/ })).not.toBeInTheDocument();
  });
});

import userEvent from "@testing-library/user-event";

describe("KeyValueSection — in-row editing", () => {
  const editable = {
    rows: ROWS,
    noun: "metadata",
    emptyText: "No metadata added yet.",
    canEdit: true,
    canAdd: true,
    canRemove: true,
  };

  it("opens a mono input in the row and keeps the key visible and immutable", async () => {
    const user = userEvent.setup();
    render(<KeyValueSection {...editable} />);
    await user.click(screen.getByRole("button", { name: "Edit metadata environment" }));

    const input = screen.getByRole("textbox", { name: "Value for environment" });
    expect(input).toHaveValue("production");
    // The key is text, never a disabled input — an input the service will refuse
    // is an affordance lie.
    expect(screen.getByText("environment")).toBeInTheDocument();
    expect(screen.queryByRole("textbox", { name: /key for environment/i })).not.toBeInTheDocument();
  });

  it("commits with the check control and closes", async () => {
    const user = userEvent.setup();
    const onSaveValue = vi.fn().mockResolvedValue(undefined);
    render(<KeyValueSection {...editable} onSaveValue={onSaveValue} />);
    await user.click(screen.getByRole("button", { name: "Edit metadata environment" }));
    await user.clear(screen.getByRole("textbox", { name: "Value for environment" }));
    await user.type(screen.getByRole("textbox", { name: "Value for environment" }), "staging");
    await user.click(screen.getByRole("button", { name: "Save" }));

    expect(onSaveValue).toHaveBeenCalledWith("environment", "staging");
    expect(screen.queryByRole("textbox", { name: "Value for environment" })).not.toBeInTheDocument();
  });

  it("cancels with the x control, discarding the edit", async () => {
    const user = userEvent.setup();
    const onSaveValue = vi.fn();
    render(<KeyValueSection {...editable} onSaveValue={onSaveValue} />);
    await user.click(screen.getByRole("button", { name: "Edit metadata environment" }));
    await user.click(screen.getByRole("button", { name: "Cancel" }));

    expect(onSaveValue).not.toHaveBeenCalled();
    expect(screen.getByText("production")).toBeInTheDocument();
  });

  it("refuses an empty value with one clause and no trailing period", async () => {
    const user = userEvent.setup();
    const onSaveValue = vi.fn();
    render(<KeyValueSection {...editable} onSaveValue={onSaveValue} />);
    await user.click(screen.getByRole("button", { name: "Edit metadata environment" }));
    await user.clear(screen.getByRole("textbox", { name: "Value for environment" }));
    await user.click(screen.getByRole("button", { name: "Save" }));

    expect(screen.getByText("Enter a value")).toBeInTheDocument();
    expect(onSaveValue).not.toHaveBeenCalled();
  });

  it("sends the value RAW, not trimmed — opening the pencil and pressing Save must not silently strip a trailing space from the backend's stored string", async () => {
    const user = userEvent.setup();
    const onSaveValue = vi.fn().mockResolvedValue(undefined);
    render(<KeyValueSection {...editable} onSaveValue={onSaveValue} />);
    await user.click(screen.getByRole("button", { name: "Edit metadata environment" }));
    await user.clear(screen.getByRole("textbox", { name: "Value for environment" }));
    await user.type(screen.getByRole("textbox", { name: "Value for environment" }), "22:00 ");
    await user.click(screen.getByRole("button", { name: "Save" }));

    expect(onSaveValue).toHaveBeenCalledWith("environment", "22:00 ");
  });

  it("still refuses a whitespace-only value — the RAW send does not weaken the blank check, only the trimmed validation decides", async () => {
    const user = userEvent.setup();
    const onSaveValue = vi.fn();
    render(<KeyValueSection {...editable} onSaveValue={onSaveValue} />);
    await user.click(screen.getByRole("button", { name: "Edit metadata environment" }));
    await user.clear(screen.getByRole("textbox", { name: "Value for environment" }));
    await user.type(screen.getByRole("textbox", { name: "Value for environment" }), "   ");
    await user.click(screen.getByRole("button", { name: "Save" }));

    expect(screen.getByText("Enter a value")).toBeInTheDocument();
    expect(onSaveValue).not.toHaveBeenCalled();
  });

  it("KEEPS THE EDITOR OPEN WITH THE VALUE PRESERVED when the save fails", async () => {
    const user = userEvent.setup();
    const onSaveValue = vi.fn().mockRejectedValue(new Error("Conflict"));
    render(<KeyValueSection {...editable} onSaveValue={onSaveValue} />);
    await user.click(screen.getByRole("button", { name: "Edit metadata environment" }));
    await user.clear(screen.getByRole("textbox", { name: "Value for environment" }));
    await user.type(screen.getByRole("textbox", { name: "Value for environment" }), "staging");
    await user.click(screen.getByRole("button", { name: "Save" }));

    // The operator never retypes.
    expect(await screen.findByText("Couldn’t save metadata")).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Value for environment" })).toHaveValue("staging");
  });

  it("marks the errored input invalid and points it at the message", async () => {
    const user = userEvent.setup();
    render(<KeyValueSection {...editable} onSaveValue={vi.fn()} />);
    await user.click(screen.getByRole("button", { name: "Edit metadata environment" }));
    await user.clear(screen.getByRole("textbox", { name: "Value for environment" }));
    await user.click(screen.getByRole("button", { name: "Save" }));

    const input = screen.getByRole("textbox", { name: "Value for environment" });
    expect(input).toHaveAttribute("aria-invalid", "true");
    const describedBy = input.getAttribute("aria-describedby");
    expect(describedBy).toBeTruthy();
    expect(document.getElementById(describedBy!)).toHaveTextContent("Enter a value");
  });
});

describe("KeyValueSection — add", () => {
  const editable = {
    rows: ROWS,
    noun: "metadata",
    addLabel: "Add metadata",
    emptyText: "No metadata added yet.",
    canEdit: true,
    canAdd: true,
    canRemove: true,
  };

  it("offers exactly ONE Add affordance — the '+' row at the end of the list", () => {
    render(<KeyValueSection {...editable} />);
    expect(screen.getAllByRole("button", { name: "Add metadata" })).toHaveLength(1);
  });

  it("shows the same single '+' under the empty line", () => {
    render(<KeyValueSection {...editable} rows={[]} />);
    expect(screen.getByText("No metadata added yet.")).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "Add metadata" })).toHaveLength(1);
  });

  it("a read-only section has no Add at all", () => {
    render(<KeyValueSection rows={ROWS} noun="label" emptyText="No labels set on this cluster." />);
    expect(screen.queryByRole("button", { name: /^Add / })).not.toBeInTheDocument();
  });

  it("reveals two mono inputs and commits the pair", async () => {
    const user = userEvent.setup();
    const onAddPair = vi.fn().mockResolvedValue(undefined);
    render(<KeyValueSection {...editable} onAddPair={onAddPair} />);
    await user.click(screen.getByRole("button", { name: "Add metadata" }));
    await user.type(screen.getByRole("textbox", { name: "New metadata key" }), "backup");
    await user.type(screen.getByRole("textbox", { name: "New metadata value" }), "weekly");
    await user.click(screen.getByRole("button", { name: "Add" }));

    expect(onAddPair).toHaveBeenCalledWith("backup", "weekly");
  });

  it("trims the key but sends the value RAW on add — same parity rule as the in-row editor", async () => {
    const user = userEvent.setup();
    const onAddPair = vi.fn().mockResolvedValue(undefined);
    render(<KeyValueSection {...editable} onAddPair={onAddPair} />);
    await user.click(screen.getByRole("button", { name: "Add metadata" }));
    await user.type(screen.getByRole("textbox", { name: "New metadata key" }), "  backup  ");
    await user.type(screen.getByRole("textbox", { name: "New metadata value" }), "weekly ");
    await user.click(screen.getByRole("button", { name: "Add" }));

    expect(onAddPair).toHaveBeenCalledWith("backup", "weekly ");
  });

  it("still refuses a whitespace-only value on add", async () => {
    const user = userEvent.setup();
    const onAddPair = vi.fn();
    render(<KeyValueSection {...editable} onAddPair={onAddPair} />);
    await user.click(screen.getByRole("button", { name: "Add metadata" }));
    await user.type(screen.getByRole("textbox", { name: "New metadata key" }), "backup");
    await user.type(screen.getByRole("textbox", { name: "New metadata value" }), "   ");
    await user.click(screen.getByRole("button", { name: "Add" }));

    expect(screen.getByText("Enter a value")).toBeInTheDocument();
    expect(onAddPair).not.toHaveBeenCalled();
  });

  it("refuses a duplicate key", async () => {
    const user = userEvent.setup();
    const onAddPair = vi.fn();
    render(<KeyValueSection {...editable} onAddPair={onAddPair} />);
    await user.click(screen.getByRole("button", { name: "Add metadata" }));
    await user.type(screen.getByRole("textbox", { name: "New metadata key" }), "environment");
    await user.type(screen.getByRole("textbox", { name: "New metadata value" }), "staging");
    await user.click(screen.getByRole("button", { name: "Add" }));

    expect(screen.getByText("Key already exists")).toBeInTheDocument();
    expect(onAddPair).not.toHaveBeenCalled();
  });

  it("refuses a missing key", async () => {
    const user = userEvent.setup();
    render(<KeyValueSection {...editable} onAddPair={vi.fn()} />);
    await user.click(screen.getByRole("button", { name: "Add metadata" }));
    await user.click(screen.getByRole("button", { name: "Add" }));
    expect(screen.getByText("Enter a key")).toBeInTheDocument();
  });

  /* ------------------- spaced key: caution, never a block ------------------ */
  // Glance stores a spaced key exactly as typed, so the pattern cautions and
  // still commits.

  const SPACED_CAUTION =
    "Keys with spaces are stored as typed but are awkward to use from the command line";

  it("cautions about a key with a space while the operator types it", async () => {
    const user = userEvent.setup();
    render(<KeyValueSection {...editable} onAddPair={vi.fn()} />);
    await user.click(screen.getByRole("button", { name: "Add metadata" }));
    await user.type(screen.getByRole("textbox", { name: "New metadata key" }), "ui test key");
    expect(screen.getByText(SPACED_CAUTION)).toBeInTheDocument();
  });

  it("still commits a spaced key — the caution never blocks Add", async () => {
    const user = userEvent.setup();
    const onAddPair = vi.fn().mockResolvedValue(undefined);
    render(<KeyValueSection {...editable} onAddPair={onAddPair} />);
    await user.click(screen.getByRole("button", { name: "Add metadata" }));
    await user.type(screen.getByRole("textbox", { name: "New metadata key" }), "ui test key");
    await user.type(screen.getByRole("textbox", { name: "New metadata value" }), "spaced");
    await user.click(screen.getByRole("button", { name: "Add" }));

    expect(onAddPair).toHaveBeenCalledWith("ui test key", "spaced");
  });

  it("stays quiet for an ordinary key", async () => {
    const user = userEvent.setup();
    render(<KeyValueSection {...editable} onAddPair={vi.fn()} />);
    await user.click(screen.getByRole("button", { name: "Add metadata" }));
    await user.type(screen.getByRole("textbox", { name: "New metadata key" }), "hw_rescue_bus");
    expect(screen.queryByText(SPACED_CAUTION)).not.toBeInTheDocument();
  });

  // One message at a time — a real refusal outranks the caution.
  it("suppresses the caution while a refusal is showing", async () => {
    const user = userEvent.setup();
    render(<KeyValueSection {...editable} onAddPair={vi.fn()} />);
    await user.click(screen.getByRole("button", { name: "Add metadata" }));
    await user.type(screen.getByRole("textbox", { name: "New metadata key" }), "ui test key");
    await user.click(screen.getByRole("button", { name: "Add" }));

    expect(screen.getByText("Enter a value")).toBeInTheDocument();
    expect(screen.queryByText(SPACED_CAUTION)).not.toBeInTheDocument();
  });

  it("disables the '+' with the gate reason when the section is gated", () => {
    render(<KeyValueSection {...editable} gate={{ ok: false, reason: "You don't have permission" }} />);
    expect(screen.getByRole("button", { name: "Add metadata" })).toBeDisabled();
  });
});

describe("KeyValueSection — editor focus and keys", () => {
  const editable = {
    rows: ROWS,
    noun: "metadata",
    addLabel: "Add metadata",
    emptyText: "No metadata added yet.",
    canEdit: true,
    canAdd: true,
    canRemove: true,
  };

  it("focuses the value input after the pencil opens the row", async () => {
    const user = userEvent.setup();
    render(<KeyValueSection {...editable} />);
    await user.click(screen.getByRole("button", { name: "Edit metadata environment" }));
    expect(screen.getByRole("textbox", { name: "Value for environment" })).toHaveFocus();
  });

  it("focuses the key input after the '+' opens the add row", async () => {
    const user = userEvent.setup();
    render(<KeyValueSection {...editable} />);
    await user.click(screen.getByRole("button", { name: "Add metadata" }));
    expect(screen.getByRole("textbox", { name: "New metadata key" })).toHaveFocus();
  });

  it("returns focus to the pencil when the edit is cancelled", async () => {
    const user = userEvent.setup();
    render(<KeyValueSection {...editable} />);
    await user.click(screen.getByRole("button", { name: "Edit metadata environment" }));
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.getByRole("button", { name: "Edit metadata environment" })).toHaveFocus();
  });

  it("returns focus to the pencil after a successful save", async () => {
    const user = userEvent.setup();
    const onSaveValue = vi.fn().mockResolvedValue(undefined);
    render(<KeyValueSection {...editable} onSaveValue={onSaveValue} />);
    await user.click(screen.getByRole("button", { name: "Edit metadata environment" }));
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Edit metadata environment" })).toHaveFocus(),
    );
  });

  it("returns focus to the '+' when the add is cancelled", async () => {
    const user = userEvent.setup();
    render(<KeyValueSection {...editable} />);
    await user.click(screen.getByRole("button", { name: "Add metadata" }));
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.getByRole("button", { name: "Add metadata" })).toHaveFocus();
  });

  it("returns focus to the '+' after a successful add", async () => {
    const user = userEvent.setup();
    const onAddPair = vi.fn().mockResolvedValue(undefined);
    render(<KeyValueSection {...editable} onAddPair={onAddPair} />);
    await user.click(screen.getByRole("button", { name: "Add metadata" }));
    await user.type(screen.getByRole("textbox", { name: "New metadata key" }), "backup");
    await user.type(screen.getByRole("textbox", { name: "New metadata value" }), "weekly");
    await user.click(screen.getByRole("button", { name: "Add" }));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Add metadata" })).toHaveFocus(),
    );
  });

  it("falls back to the section wrapper when the pencil is no longer rendered on close", async () => {
    const user = userEvent.setup();
    const { container, rerender } = render(<KeyValueSection {...editable} />);
    await user.click(screen.getByRole("button", { name: "Edit metadata environment" }));
    // The section loses edit capability while this row's own editor stays open —
    // the pencil this editor would restore focus to never comes back.
    rerender(<KeyValueSection {...editable} canEdit={false} />);
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(container.querySelector("[data-kv-list]")).toHaveFocus();
  });

  it("Escape cancels the edit row without saving", async () => {
    const user = userEvent.setup();
    const onSaveValue = vi.fn();
    render(<KeyValueSection {...editable} onSaveValue={onSaveValue} />);
    await user.click(screen.getByRole("button", { name: "Edit metadata environment" }));
    await user.type(screen.getByRole("textbox", { name: "Value for environment" }), "{Escape}");
    expect(onSaveValue).not.toHaveBeenCalled();
    expect(screen.queryByRole("textbox", { name: "Value for environment" })).not.toBeInTheDocument();
  });

  it("Escape cancels the add row without adding", async () => {
    const user = userEvent.setup();
    const onAddPair = vi.fn();
    render(<KeyValueSection {...editable} onAddPair={onAddPair} />);
    await user.click(screen.getByRole("button", { name: "Add metadata" }));
    await user.type(screen.getByRole("textbox", { name: "New metadata key" }), "{Escape}");
    expect(onAddPair).not.toHaveBeenCalled();
    expect(screen.queryByRole("textbox", { name: "New metadata key" })).not.toBeInTheDocument();
  });

  it("Enter commits the edit row, exactly as the check control does", async () => {
    const user = userEvent.setup();
    const onSaveValue = vi.fn().mockResolvedValue(undefined);
    render(<KeyValueSection {...editable} onSaveValue={onSaveValue} />);
    await user.click(screen.getByRole("button", { name: "Edit metadata environment" }));
    const input = screen.getByRole("textbox", { name: "Value for environment" });
    await user.clear(input);
    await user.type(input, "staging{Enter}");
    expect(onSaveValue).toHaveBeenCalledWith("environment", "staging");
  });

  it("Enter from the key field commits the add row", async () => {
    const user = userEvent.setup();
    const onAddPair = vi.fn().mockResolvedValue(undefined);
    render(<KeyValueSection {...editable} onAddPair={onAddPair} />);
    await user.click(screen.getByRole("button", { name: "Add metadata" }));
    await user.type(screen.getByRole("textbox", { name: "New metadata value" }), "weekly");
    await user.type(screen.getByRole("textbox", { name: "New metadata key" }), "backup{Enter}");
    expect(onAddPair).toHaveBeenCalledWith("backup", "weekly");
  });

  it("Enter from the value field commits the add row", async () => {
    const user = userEvent.setup();
    const onAddPair = vi.fn().mockResolvedValue(undefined);
    render(<KeyValueSection {...editable} onAddPair={onAddPair} />);
    await user.click(screen.getByRole("button", { name: "Add metadata" }));
    await user.type(screen.getByRole("textbox", { name: "New metadata key" }), "backup");
    await user.type(screen.getByRole("textbox", { name: "New metadata value" }), "weekly{Enter}");
    expect(onAddPair).toHaveBeenCalledWith("backup", "weekly");
  });
});

/** A promise the test controls the settlement of, so a save/add can be left
 *  "in flight" across other interactions before it resolves or rejects. */
function deferred<T = void>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe("KeyValueSection — stale in-flight commits cannot land on a different session", () => {
  const editable = {
    rows: ROWS,
    noun: "metadata",
    addLabel: "Add metadata",
    emptyText: "No metadata added yet.",
    canEdit: true,
    canAdd: true,
    canRemove: true,
  };

  it("a slow save on row A that resolves after row B's editor opens leaves B open and untouched", async () => {
    const user = userEvent.setup();
    const a = deferred<void>();
    const onSaveValue = vi.fn().mockReturnValue(a.promise);
    render(<KeyValueSection {...editable} onSaveValue={onSaveValue} />);

    await user.click(screen.getByRole("button", { name: "Edit metadata environment" }));
    await user.clear(screen.getByRole("textbox", { name: "Value for environment" }));
    await user.type(screen.getByRole("textbox", { name: "Value for environment" }), "staging");
    await user.click(screen.getByRole("button", { name: "Save" })); // A's save is now in flight

    // The operator switches to row B before A resolves.
    await user.click(screen.getByRole("button", { name: "Edit metadata owner" }));
    await user.clear(screen.getByRole("textbox", { name: "Value for owner" }));
    await user.type(screen.getByRole("textbox", { name: "Value for owner" }), "new-team");

    await act(async () => {
      a.resolve();
      await a.promise;
    });

    expect(onSaveValue).toHaveBeenCalledWith("environment", "staging");
    // B's editor is still open, with B's own typed value — A's stale
    // resolution neither closed it nor overwrote its draft.
    expect(screen.getByRole("textbox", { name: "Value for owner" })).toHaveValue("new-team");
  });

  it("a slow save on row A that rejects after row B's editor opens does not error B", async () => {
    const user = userEvent.setup();
    const a = deferred<void>();
    const onSaveValue = vi.fn().mockReturnValue(a.promise);
    render(<KeyValueSection {...editable} onSaveValue={onSaveValue} />);

    await user.click(screen.getByRole("button", { name: "Edit metadata environment" }));
    await user.clear(screen.getByRole("textbox", { name: "Value for environment" }));
    await user.type(screen.getByRole("textbox", { name: "Value for environment" }), "staging");
    await user.click(screen.getByRole("button", { name: "Save" }));

    await user.click(screen.getByRole("button", { name: "Edit metadata owner" }));

    await act(async () => {
      a.reject(new Error("Conflict"));
      await a.promise.catch(() => {});
    });

    expect(onSaveValue).toHaveBeenCalledWith("environment", "staging");
    const bInput = screen.getByRole("textbox", { name: "Value for owner" });
    expect(bInput).not.toHaveAttribute("aria-invalid", "true");
    expect(screen.queryByText("Couldn’t save metadata")).not.toBeInTheDocument();
  });
});

describe("KeyValueSection — saving state and the add row's own failure path", () => {
  const editable = {
    rows: ROWS,
    noun: "metadata",
    addLabel: "Add metadata",
    emptyText: "No metadata added yet.",
    canEdit: true,
    canAdd: true,
    canRemove: true,
  };

  it("swaps the check control for a spinner and disables the fields while a save is pending", async () => {
    const user = userEvent.setup();
    const pending = deferred<void>();
    const onSaveValue = vi.fn().mockReturnValue(pending.promise);
    render(<KeyValueSection {...editable} onSaveValue={onSaveValue} />);
    await user.click(screen.getByRole("button", { name: "Edit metadata environment" }));
    await user.click(screen.getByRole("button", { name: "Save" }));

    expect(screen.getByRole("textbox", { name: "Value for environment" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Cancel" })).toBeDisabled();
    const saveButton = screen.getByRole("button", { name: "Save" });
    expect(saveButton).toBeDisabled();
    // The check glyph (an <svg>) is gone while pending — DialogSpinner (a
    // plain <span>) has taken its place, in the same slot.
    expect(saveButton.querySelector("svg")).not.toBeInTheDocument();

    await act(async () => {
      pending.resolve();
      await pending.promise;
    });
  });

  it("keeps the add row open with both entered values, and errors the value field, when the add fails", async () => {
    const user = userEvent.setup();
    const onAddPair = vi.fn().mockRejectedValue(new Error("Conflict"));
    render(<KeyValueSection {...editable} onAddPair={onAddPair} />);
    await user.click(screen.getByRole("button", { name: "Add metadata" }));
    await user.type(screen.getByRole("textbox", { name: "New metadata key" }), "backup");
    await user.type(screen.getByRole("textbox", { name: "New metadata value" }), "weekly");
    await user.click(screen.getByRole("button", { name: "Add" }));

    expect(await screen.findByText("Couldn’t save metadata")).toBeInTheDocument();
    expect(onAddPair).toHaveBeenCalledTimes(1);
    // The operator never retypes either field.
    expect(screen.getByRole("textbox", { name: "New metadata key" })).toHaveValue("backup");
    const valueInput = screen.getByRole("textbox", { name: "New metadata value" });
    expect(valueInput).toHaveValue("weekly");
    expect(valueInput).toHaveAttribute("aria-invalid", "true");
  });

  it("closes the value editor on a successful save, not only on cancel", async () => {
    const user = userEvent.setup();
    const onSaveValue = vi.fn().mockResolvedValue(undefined);
    render(<KeyValueSection {...editable} onSaveValue={onSaveValue} />);
    await user.click(screen.getByRole("button", { name: "Edit metadata environment" }));
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(screen.queryByRole("textbox", { name: "Value for environment" })).not.toBeInTheDocument(),
    );
  });

  it("closes the add row on a successful add, not only on cancel", async () => {
    const user = userEvent.setup();
    const onAddPair = vi.fn().mockResolvedValue(undefined);
    render(<KeyValueSection {...editable} onAddPair={onAddPair} />);
    await user.click(screen.getByRole("button", { name: "Add metadata" }));
    await user.type(screen.getByRole("textbox", { name: "New metadata key" }), "backup");
    await user.type(screen.getByRole("textbox", { name: "New metadata value" }), "weekly");
    await user.click(screen.getByRole("button", { name: "Add" }));
    await waitFor(() =>
      expect(screen.queryByRole("textbox", { name: "New metadata key" })).not.toBeInTheDocument(),
    );
  });
});

describe("KeyValueSection — add row placeholders", () => {
  it("shows the key/value placeholders on the add row's inputs", async () => {
    const user = userEvent.setup();
    render(
      <KeyValueSection
        rows={ROWS}
        noun="metadata"
        addLabel="Add metadata"
        emptyText="No metadata added yet."
        canAdd
        keyPlaceholder="e.g. environment"
        valuePlaceholder="e.g. production"
      />,
    );
    await user.click(screen.getByRole("button", { name: "Add metadata" }));
    expect(screen.getByRole("textbox", { name: "New metadata key" })).toHaveAttribute(
      "placeholder",
      "e.g. environment",
    );
    expect(screen.getByRole("textbox", { name: "New metadata value" })).toHaveAttribute(
      "placeholder",
      "e.g. production",
    );
  });
});

describe("KeyValueSection — draft mode (create pages)", () => {
  const draft = {
    draft: true as const,
    noun: "metadata",
    addLabel: "Add metadata",
    emptyText: "No metadata added yet.",
  };

  it("renders every row as a key/value input pair", () => {
    render(<KeyValueSection {...draft} rows={[{ key: "environment", value: "staging" }]} onChange={vi.fn()} />);
    expect(screen.getByRole("textbox", { name: "Metadata key 1" })).toHaveValue("environment");
    expect(screen.getByRole("textbox", { name: "Metadata value 1" })).toHaveValue("staging");
  });

  it("reports the whole set on every keystroke as [[k, v], ...]", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<KeyValueSection {...draft} rows={[{ key: "env", value: "" }]} onChange={onChange} />);
    await user.type(screen.getByRole("textbox", { name: "Metadata value 1" }), "x");
    expect(onChange).toHaveBeenLastCalledWith([["env", "x"]]);
  });

  it("is controlled — a fixed rows prop wins on every render, it is never mirrored into local state", async () => {
    // A one-keystroke test cannot tell a controlled field from one that
    // silently mirrors `rows` into local state: both would render "x". Hold
    // `rows` FIXED (no rerender with what onChange reports, unlike a real
    // create page) and type a second keystroke — if the component were
    // accumulating its own copy the input would read "xy"; controlled, the
    // prop resets it to "" before every keystroke, so the reported value
    // never accumulates past the single latest character.
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<KeyValueSection {...draft} rows={[{ rowKey: "r1", key: "env", value: "" }]} onChange={onChange} />);
    const input = screen.getByRole("textbox", { name: "Metadata value 1" });
    await user.type(input, "xy");
    expect(onChange).toHaveBeenLastCalledWith([["env", "y"]]);
  });

  it("the '+' row appends an empty pair", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<KeyValueSection {...draft} rows={[{ key: "env", value: "prod" }]} onChange={onChange} />);
    await user.click(screen.getByRole("button", { name: "Add metadata" }));
    expect(onChange).toHaveBeenLastCalledWith([["env", "prod"], ["", ""]]);
  });

  it("removes a row by index", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(
      <KeyValueSection
        {...draft}
        rows={[{ key: "a", value: "1" }, { key: "b", value: "2" }]}
        onChange={onChange}
      />,
    );
    await user.click(screen.getByRole("button", { name: "Remove metadata row 1" }));
    expect(onChange).toHaveBeenLastCalledWith([["b", "2"]]);
  });

  it("the draft remove glyph is NEUTRAL — it discards an uncommitted row, not an existing one", () => {
    render(<KeyValueSection {...draft} rows={[{ key: "a", value: "1" }]} onChange={vi.fn()} />);
    expect(screen.getByRole("button", { name: "Remove metadata row 1" }).className).not.toMatch(/danger/);
  });

  it("shows no empty sentence and no Save/Cancel — the page's own submit commits", () => {
    render(<KeyValueSection {...draft} rows={[]} onChange={vi.fn()} />);
    expect(screen.queryByText("No metadata added yet.")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Save" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Cancel" })).not.toBeInTheDocument();
    // The "+" is still the only way to add a pair.
    expect(screen.getByRole("button", { name: "Add metadata" })).toBeInTheDocument();
  });

  it("keys draft rows by rowKey so removing from the middle does not shift values", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    // The component is controlled: re-render with what onChange reported, which
    // is what a create page does.
    const { rerender } = render(
      <KeyValueSection
        {...draft}
        rows={[
          { rowKey: "r1", key: "a", value: "1" },
          { rowKey: "r2", key: "b", value: "2" },
        ]}
        onChange={onChange}
      />,
    );
    // Capture row 2's own DOM node before the removal. This is the
    // discriminator: both inputs are controlled, so a value assertion after
    // the rerender passes whether the surviving element is B's own node or
    // A's node with B's props painted onto it. Only identity tells them apart.
    const rowTwoValueNode = screen.getByRole("textbox", { name: "Metadata value 2" });
    await user.click(screen.getByRole("button", { name: "Remove metadata row 1" }));
    expect(onChange).toHaveBeenLastCalledWith([["b", "2"]]);
    rerender(
      <KeyValueSection {...draft} rows={[{ rowKey: "r2", key: "b", value: "2" }]} onChange={onChange} />,
    );
    // The surviving row keeps ITS values — an index key would have handed row 2's
    // DOM node row 1's stale state.
    expect(screen.getByRole("textbox", { name: "Metadata key 1" })).toHaveValue("b");
    expect(screen.getByRole("textbox", { name: "Metadata value 1" })).toHaveValue("2");
    // Keyed by rowKey, React matches "r2" to "r2" and keeps B's own DOM node;
    // keyed by index, the surviving slot ("0") would have reused A's node
    // instead. Reference identity is the only assertion that discriminates.
    expect(screen.getByRole("textbox", { name: "Metadata value 1" })).toBe(rowTwoValueNode);
  });

  it("honours placeholder overrides", () => {
    render(
      <KeyValueSection
        {...draft}
        noun="property"
        rows={[{ key: "", value: "" }]}
        keyPlaceholder="hw_disk_bus"
        valuePlaceholder="virtio"
        onChange={vi.fn()}
      />,
    );
    expect(screen.getByPlaceholderText("hw_disk_bus")).toBeInTheDocument();
    expect(screen.getByPlaceholderText("virtio")).toBeInTheDocument();
  });

  it("reserves the one-action track even with no read-mode capability props set", () => {
    // Draft rows always carry exactly one action (the neutral remove), so the
    // track is reserved regardless of canEdit/canRemove — both default false
    // and are meaningless in draft mode.
    const { container } = render(<KeyValueSection {...draft} rows={[{ key: "a", value: "1" }]} onChange={vi.fn()} />);
    const list = container.querySelector("[data-kv-list]") as HTMLElement;
    expect(list.style.getPropertyValue("--kv-actions-w")).toBe("56px");
  });
});
