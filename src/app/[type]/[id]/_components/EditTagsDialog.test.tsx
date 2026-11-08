import * as React from "react";
import { render, screen } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { EditTagsDialog } from "./EditTagsDialog";

/**
 * Commit a long tag the way an operator does, without paying for it per key.
 *
 * `user.type` dispatches a full key sequence per character, and TagField's
 * input is controlled — so a 256-character tag re-renders the dialog 256 times
 * and these tests sat at 700–1200ms on an idle machine, close enough to
 * vitest's 5000ms default that a busy suite could push them over. Nothing here
 * is about keystroke handling: they exercise a LENGTH rule, so the value
 * arrives in one paste and the committing key is pressed on its own.
 */
async function commitTag(user: UserEvent, input: HTMLElement, text: string) {
  await user.click(input);
  await user.paste(text);
  await user.keyboard("{Enter}");
}

/**
 * EditTagsDialog — the shared Edit-tags dialog on `FormDialog` + the canonical
 * `TagField`.
 *
 *  - the title and the submit label are GENERATED ("Edit tags" / "Save"), not
 *    written by this screen;
 *  - `TagField` commits a chip on Enter or blur — there is no "Add" button and
 *    no disabled-until-non-blank gate;
 *  - `TagField` has no empty state, so there is no "No tags." line;
 *  - a chip's remove control is named after its tag ("Remove prod");
 *  - the chip editor's input carries the field id, so it is reachable by its
 *    "Tags" label.
 *
 * Reset-on-open is asserted below.
 */
describe("EditTagsDialog — FormDialog + TagField", () => {
  it("renders the generated title, the Tags label and the generated submit label", () => {
    render(<EditTagsDialog open tags={["prod"]} onClose={() => {}} onSubmit={() => {}} />);
    expect(screen.getByRole("heading", { name: "Edit tags" })).toBeInTheDocument();
    expect(screen.getByText("Tags")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Save" })).toBeInTheDocument();
  });

  it("labels the chip editor's input with the field's own label", () => {
    render(<EditTagsDialog open tags={[]} onClose={() => {}} onSubmit={() => {}} />);
    expect(screen.getByLabelText("Tags")).toBe(screen.getByPlaceholderText("Add a tag…"));
  });

  it("renders each tag as a chip with its own named Remove button", () => {
    render(<EditTagsDialog open tags={["prod", "staging"]} onClose={() => {}} onSubmit={() => {}} />);
    expect(screen.getByText("prod")).toBeInTheDocument();
    expect(screen.getByText("staging")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Remove prod" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Remove staging" })).toBeInTheDocument();
  });

  it("pressing Enter commits the trimmed draft as a new chip and clears the input", async () => {
    const user = userEvent.setup();
    render(<EditTagsDialog open tags={["prod"]} onClose={() => {}} onSubmit={() => {}} />);
    const input = screen.getByPlaceholderText("Add a tag…") as HTMLInputElement;
    await user.type(input, "  qa  {enter}");
    expect(screen.getByText("qa")).toBeInTheDocument();
    expect(input.value).toBe("");
  });

  it("a whitespace-only draft commits nothing", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn();
    render(<EditTagsDialog open tags={[]} onClose={() => {}} onSubmit={onSubmit} />);
    await user.type(screen.getByPlaceholderText("Add a tag…"), "   {enter}");
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(onSubmit).toHaveBeenCalledWith([]);
  });

  it("a repeat of an existing tag is a no-op (TagField keys chips by their text)", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn();
    render(<EditTagsDialog open tags={["prod"]} onClose={() => {}} onSubmit={onSubmit} />);
    await user.type(screen.getByPlaceholderText("Add a tag…"), "prod{enter}");
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(onSubmit).toHaveBeenCalledWith(["prod"]);
  });

  it("clicking a chip's Remove button removes that tag only", async () => {
    const user = userEvent.setup();
    render(<EditTagsDialog open tags={["prod", "staging"]} onClose={() => {}} onSubmit={() => {}} />);
    await user.click(screen.getByRole("button", { name: "Remove prod" }));
    expect(screen.queryByText("prod")).not.toBeInTheDocument();
    expect(screen.getByText("staging")).toBeInTheDocument();
  });

  it("Save calls onSubmit with the current tag list, then closes", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn();
    const onClose = vi.fn();
    render(<EditTagsDialog open tags={["prod"]} onClose={onClose} onSubmit={onSubmit} />);
    await user.type(screen.getByPlaceholderText("Add a tag…"), "qa{enter}");
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(onSubmit).toHaveBeenCalledWith(["prod", "qa"]);
    expect(onClose).toHaveBeenCalled();
  });

  /* --------------------- whose rules apply to a tag ------------------------ */
  // Every service takes the tag list as ONE whole-list write,
  // so a single bad chip fails the entire save and closes the dialog carrying
  // away every other tag the operator typed. The rule therefore runs at the
  // field. It is a PROP because the services disagree: Nova caps at 60 and bans
  // `,` and `/`, while Glance's image schema caps at 255 and constrains nothing
  // else. Applying Nova's rule to an image would refuse tags Glance accepts.

  // Glance's rule, as ImagesDetailClient passes it.
  const glanceRule = (tag: string) =>
    tag.trim().length > 255 ? "Tag must be 255 characters or fewer" : undefined;

  it("refuses a chip the supplied rule rejects, and states the rule on the field", async () => {
    const user = userEvent.setup();
    render(
      <EditTagsDialog open tags={[]} onClose={() => {}} onSubmit={() => {}} validate={glanceRule} />,
    );
    await commitTag(user, screen.getByPlaceholderText("Add a tag…"), "z".repeat(256));
    // The message belongs to the FIELD, not the dialog's error slot.
    expect(screen.getByText("Tag must be 255 characters or fewer")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Remove z+$/ })).not.toBeInTheDocument();
  });

  it("keeps the tags already entered when a later chip is refused", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn();
    render(
      <EditTagsDialog open tags={[]} onClose={() => {}} onSubmit={onSubmit} validate={glanceRule} />,
    );
    const input = screen.getByPlaceholderText("Add a tag…");
    await user.type(input, "keep-me{enter}");
    await commitTag(user, input, "z".repeat(256));
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(onSubmit).toHaveBeenCalledWith(["keep-me"]);
  });

  it("accepts a chip exactly at the supplied ceiling", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn();
    render(
      <EditTagsDialog open tags={[]} onClose={() => {}} onSubmit={onSubmit} validate={glanceRule} />,
    );
    await commitTag(user, screen.getByPlaceholderText("Add a tag…"), "z".repeat(255));
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(onSubmit).toHaveBeenCalledWith(["z".repeat(255)]);
  });

  it("clears the refusal once the operator acts again", async () => {
    const user = userEvent.setup();
    render(
      <EditTagsDialog open tags={[]} onClose={() => {}} onSubmit={() => {}} validate={glanceRule} />,
    );
    const input = screen.getByPlaceholderText("Add a tag…");
    await commitTag(user, input, "z".repeat(256));
    expect(screen.getByText("Tag must be 255 characters or fewer")).toBeInTheDocument();
    // The rejected draft KEEPS its text, so the operator clears it before
    // typing the correction rather than finding it appended to the bad value.
    await user.clear(input);
    await user.type(input, "ok{enter}");
    expect(screen.queryByText("Tag must be 255 characters or fewer")).not.toBeInTheDocument();
  });

  // This prop exists so that Glance's screen does not inherit Nova's rule:
  // Glance accepts both of these.
  it("a supplied rule fully replaces the Nova default — a slash and a 200-char tag pass", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn();
    render(
      <EditTagsDialog open tags={[]} onClose={() => {}} onSubmit={onSubmit} validate={glanceRule} />,
    );
    const input = screen.getByPlaceholderText("Add a tag…");
    await user.type(input, "ui/test:tag.v1{enter}");
    await commitTag(user, input, "z".repeat(200));
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(onSubmit).toHaveBeenCalledWith(["ui/test:tag.v1", "z".repeat(200)]);
  });

  // Omitting the prop leaves the component's own rules="tag" rules in force —
  // the 60-character ceiling and slash refusal every consumer but Images gets.
  it("without a rule the component's own tag rules apply", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn();
    render(<EditTagsDialog open tags={[]} onClose={() => {}} onSubmit={onSubmit} />);
    const input = screen.getByPlaceholderText("Add a tag…");
    await commitTag(user, input, "z".repeat(61));
    expect(screen.getByText("A tag must be 1–60 characters.")).toBeInTheDocument();
    await user.clear(input);
    await user.type(input, "a/b{enter}");
    expect(screen.getByText("A tag can’t contain a slash.")).toBeInTheDocument();
    await user.clear(input);
    await user.type(input, "fine{enter}");
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(onSubmit).toHaveBeenCalledWith(["fine"]);
  });

  it("Cancel calls onClose without calling onSubmit", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn();
    const onClose = vi.fn();
    render(<EditTagsDialog open tags={["prod"]} onClose={onClose} onSubmit={onSubmit} />);
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onSubmit).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalled();
  });

  // A comma is a COMMIT key, so one draft becomes two chips and nothing is
  // rejected.
  it("a comma commits: \"bad,tag\" becomes two chips, not one refusal", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn();
    render(<EditTagsDialog open tags={["prod"]} onClose={() => {}} onSubmit={onSubmit} />);
    const input = screen.getByPlaceholderText("Add a tag…") as HTMLInputElement;
    await user.type(input, "bad,tag{enter}");
    expect(input).not.toHaveAttribute("aria-invalid");
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(onSubmit).toHaveBeenCalledWith(["prod", "bad", "tag"]);
  });

  it("rejects a tag over 60 characters and keeps the text in the field", async () => {
    const user = userEvent.setup();
    render(<EditTagsDialog open tags={[]} onClose={() => {}} onSubmit={() => {}} />);
    const input = screen.getByPlaceholderText("Add a tag…") as HTMLInputElement;
    await commitTag(user, input, "x".repeat(61));
    expect(screen.getByText("A tag must be 1–60 characters.")).toBeInTheDocument();
    expect(input).toHaveAttribute("aria-invalid", "true");
    expect(input.value).toBe("x".repeat(61));
  });

  it("a valid tag typed after a rejected one clears the error and commits normally", async () => {
    const user = userEvent.setup();
    render(<EditTagsDialog open tags={[]} onClose={() => {}} onSubmit={() => {}} />);
    const input = screen.getByPlaceholderText("Add a tag…") as HTMLInputElement;
    await user.type(input, "bad/tag{enter}");
    expect(screen.getByText("A tag can’t contain a slash.")).toBeInTheDocument();
    await user.clear(input);
    await user.type(input, "prod{enter}");
    expect(screen.getByRole("button", { name: "Remove prod" })).toBeInTheDocument();
    expect(screen.queryByText("A tag can’t contain a slash.")).not.toBeInTheDocument();
    expect(input).not.toHaveAttribute("aria-invalid");
  });

  // The duplicate refusal is the component's, and the dialog does not swallow
  // it: returning the list unchanged would make a tag the operator had just
  // typed simply not appear.
  it("refuses a duplicate visibly instead of silently dropping it", async () => {
    const user = userEvent.setup();
    render(<EditTagsDialog open tags={["prod"]} onClose={() => {}} onSubmit={() => {}} />);
    const input = screen.getByPlaceholderText("Add a tag…") as HTMLInputElement;
    await user.type(input, "prod{enter}");
    expect(screen.getByText("That tag is already in the list.")).toBeInTheDocument();
    expect(input.value).toBe("prod");
    expect(screen.getAllByRole("button", { name: "Remove prod" })).toHaveLength(1);
  });

  it("reset-on-open: local edits are discarded and re-seeded from `tags` on the next open", async () => {
    const user = userEvent.setup();
    const { rerender } = render(
      <EditTagsDialog open tags={["prod", "staging"]} onClose={() => {}} onSubmit={() => {}} />,
    );
    await user.click(screen.getByRole("button", { name: "Remove prod" }));
    expect(screen.queryByText("prod")).not.toBeInTheDocument();

    rerender(<EditTagsDialog open={false} tags={["prod", "staging"]} onClose={() => {}} onSubmit={() => {}} />);
    rerender(<EditTagsDialog open tags={["prod", "staging"]} onClose={() => {}} onSubmit={() => {}} />);

    expect(screen.getByText("prod")).toBeInTheDocument();
    expect(screen.getByText("staging")).toBeInTheDocument();
    expect((screen.getByPlaceholderText("Add a tag…") as HTMLInputElement).value).toBe("");
  });
});

/**
 * Focus return. `EditTagsDialog` shares `FormDialog`'s `Dialog` root with every
 * sibling dialog, and `useDialogResetKey` only remounts the body on the open
 * edge (`epoch` advances only when `open` flips true), so the reset key is
 * stable across a close and cannot be what drops focus.
 *
 * The default (button trigger, still mounted at close) restores correctly.
 * `onCloseAutoFocus` exists for the case where it CAN'T: a trigger that is gone
 * by close time, which the built-in restore in `ui/dialog.tsx` deliberately
 * declines to guess around. `ServerDetailClient` opens this dialog from a
 * `DropdownMenuItem` that unmounts itself the moment it is picked, but
 * `dropdown-menu.tsx` moves focus to the still-mounted trigger before the
 * item's handler runs. The end-to-end proof — the actual menu, the actual
 * screen wiring — lives in `server-detail-focus.test.tsx`; this only pins the
 * passthrough contract `EditTagsDialog` needs to make that wiring possible.
 */
describe("EditTagsDialog — focus return", () => {
  it("restores focus to a still-mounted trigger by default (no onCloseAutoFocus needed)", async () => {
    const user = userEvent.setup();
    function Harness() {
      const [open, setOpen] = React.useState(false);
      return (
        <>
          <button type="button" onClick={() => setOpen(true)}>
            Edit tags
          </button>
          <EditTagsDialog open={open} tags={["prod"]} onClose={() => setOpen(false)} onSubmit={() => setOpen(false)} />
        </>
      );
    }
    render(<Harness />);
    const trigger = screen.getByRole("button", { name: "Edit tags" });
    await user.click(trigger);
    await screen.findByRole("heading", { name: "Edit tags" });
    await user.keyboard("{Escape}");
    expect(trigger).toHaveFocus();
  });

  it("an onCloseAutoFocus override reaches the underlying dialog and wins over the default restore", async () => {
    const user = userEvent.setup();
    function Harness() {
      const [open, setOpen] = React.useState(false);
      const fallbackRef = React.useRef<HTMLButtonElement>(null);
      return (
        <>
          {/* No trigger button at all — the default restore has nothing to
              land on, so a passing test here can only be the override. */}
          <button type="button" ref={fallbackRef} data-testid="fallback">
            Fallback anchor
          </button>
          <button type="button" onClick={() => setOpen(true)}>
            Open elsewhere
          </button>
          <EditTagsDialog
            open={open}
            tags={["prod"]}
            onClose={() => setOpen(false)}
            onSubmit={() => setOpen(false)}
            onCloseAutoFocus={(event) => {
              event.preventDefault();
              fallbackRef.current?.focus();
            }}
          />
        </>
      );
    }
    render(<Harness />);
    await user.click(screen.getByRole("button", { name: "Open elsewhere" }));
    await screen.findByRole("heading", { name: "Edit tags" });
    await user.keyboard("{Escape}");
    expect(screen.getByTestId("fallback")).toHaveFocus();
  });
});
