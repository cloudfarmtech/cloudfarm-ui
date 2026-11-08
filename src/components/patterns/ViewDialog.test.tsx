import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { ViewDialog } from "./ViewDialog";
import fieldRowStyles from "./FieldRow.module.css";

const base = { open: true as const, resourceType: "volume-snapshots" };

describe("ViewDialog", () => {
  // There is no footer Close: a read-only dialog has nothing to commit, so the
  // header X is the whole dismiss vocabulary.
  it("closes via the header X, with no footer Close button", () => {
    const onOpenChange = vi.fn();
    render(<ViewDialog {...base} onOpenChange={onOpenChange} />);
    const closeButtons = screen.getAllByRole("button", { name: "Close" });
    expect(closeButtons).toHaveLength(1);
    fireEvent.click(closeButtons[0]);
    expect(onOpenChange).toHaveBeenCalledExactlyOnceWith(false);
  });

  it("generates its title from the verb and the resource type", () => {
    render(<ViewDialog {...base} onOpenChange={() => {}} />);
    expect(screen.getByRole("heading", { name: "View Volume Snapshot" })).toBeInTheDocument();
  });

  it("renders one secondary action, with no footer Close beside it", () => {
    render(
      <ViewDialog
        {...base}
        onOpenChange={() => {}}
        secondary={{ label: "Create volume", onClick: () => {} }}
      />,
    );
    expect(screen.getByRole("button", { name: "Create volume" })).toBeInTheDocument();
    // Only the header X remains "Close" — the footer holds `secondary` alone.
    expect(screen.getAllByRole("button", { name: "Close" })).toHaveLength(1);
  });

  // The one primary action mounts the confirm role's actions cluster, so a
  // Close comes back with it.
  it("gives a primary action the confirm actions cluster — an outline Close, primary right-most", () => {
    const onOpenChange = vi.fn();
    const onClick = vi.fn();
    render(
      <ViewDialog {...base} onOpenChange={onOpenChange} primary={{ label: "Create volume", onClick }} />,
    );
    // Header X + the footer Close.
    const closeButtons = screen.getAllByRole("button", { name: "Close" });
    expect(closeButtons).toHaveLength(2);

    const buttons = screen.getAllByRole("button");
    expect(buttons.at(-1)).toHaveAccessibleName("Create volume");
    expect(buttons.at(-2)).toHaveAccessibleName("Close");

    fireEvent.click(buttons.at(-2)!);
    expect(onOpenChange).toHaveBeenCalledExactlyOnceWith(false);
    expect(onClick).not.toHaveBeenCalled();
  });

  it("renders no other control when there is no secondary and no note — the header X is the only button", () => {
    render(<ViewDialog {...base} onOpenChange={() => {}} />);
    expect(screen.getAllByRole("button")).toHaveLength(1);
  });

  it("renders rows through ValueCell", () => {
    render(
      <ViewDialog
        {...base}
        onOpenChange={() => {}}
        rows={[
          { label: "Size", value: 100, type: "size", from: "GiB" },
          { label: "Created", value: "2026-06-05T12:34:00Z", type: "datetime" },
          { label: "Description", value: null },
        ]}
      />,
    );
    expect(screen.getByText("100 GiB")).toBeInTheDocument();
    expect(screen.getByText(/^05 Jun 2026, \d{2}:\d{2}$/)).toBeInTheDocument();
    // an absent value is the ONE MissDash, never a blank cell
    expect(screen.getByTitle("No value")).toBeInTheDocument();
  });

  // A row's label carries the SAME uppercase micro-label treatment as FieldRow's `.kvLabel` and the
  // detail-page Overview's `.ovLabel` ("STATUS", not "Status"), so a field
  // reads identically on a page and inside a dialog.
  it("gives every row label FieldRow's shared uppercase micro-label treatment", () => {
    render(
      <ViewDialog
        {...base}
        onOpenChange={() => {}}
        rows={[{ label: "Source Volume", value: "vol-1" }]}
      />,
    );
    // Radix's Dialog portals the panel onto document.body, outside the local
    // render container — query the whole document, as `screen` does.
    const label = screen.getByText("Source Volume").closest("dt");
    expect(label).toBeInTheDocument();
    expect(label).toHaveClass(fieldRowStyles.kvLabel);
  });

  it("renders a command block with its own copy action", () => {
    render(
      <ViewDialog
        {...base}
        onOpenChange={() => {}}
        commands={[{ label: "Run this command", value: "openstack image save img-1" }]}
      />,
    );
    expect(screen.getByText("openstack image save img-1")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Copy command" })).toBeInTheDocument();
  });
});

describe("ViewDialog — title, notice and sections", () => {
  it("titles on the resource's own name, with its type riding along as a small eyebrow", () => {
    render(<ViewDialog {...base} onOpenChange={() => {}} subject="snap-2026-06-05" />);
    // The generated "View Volume Snapshot" title does not say WHICH snapshot —
    // so the dialog's own NAME becomes the title, and the type rides along
    // beside it as the `kind` eyebrow instead of a second line.
    expect(screen.getByRole("heading", { name: "snap-2026-06-05" })).toBeInTheDocument();
    expect(screen.getByText("Volume snapshot")).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "View Volume Snapshot" })).not.toBeInTheDocument();
  });

  it("falls back to the generated `Verb + Resource` title, with no eyebrow, when there is no subject", () => {
    render(<ViewDialog {...base} onOpenChange={() => {}} />);
    expect(screen.getByRole("heading", { name: "View Volume Snapshot" })).toBeInTheDocument();
  });

  it("carries one sentence that is not a label/value pair, as the first body block", () => {
    render(
      <ViewDialog
        {...base}
        onOpenChange={() => {}}
        notice="Anyone with this kubeconfig has cluster-admin access."
        noticeTone="warning"
        rows={[{ label: "Status", value: "Available" }]}
      />,
    );
    const notice = screen.getByText("Anyone with this kubeconfig has cluster-admin access.");
    expect(notice).toBeInTheDocument();
    expect(notice.compareDocumentPosition(screen.getByText("Status"))).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
  });

  it("a fault notice carries the leading alert glyph, role=alert, and no boxed/tinted/mono treatment", () => {
    render(
      <ViewDialog
        {...base}
        onOpenChange={() => {}}
        notice="Import failed: invalid disk format."
        noticeTone="warning"
      />,
    );
    const notice = screen.getByText("Import failed: invalid disk format.");
    expect(notice.closest('[role="alert"]')).not.toBeNull();
    // The notice slot is icon + text — no box, no tint, no mono.
    expect(notice.closest('[role="alert"]')?.querySelector("svg")).not.toBeNull();
    expect(notice.tagName).toBe("P");
  });

  it("a muted (non-fault) notice carries the leading info glyph, not role=alert", () => {
    render(
      <ViewDialog {...base} onOpenChange={() => {}} notice="This command writes the full image to disk." />,
    );
    const notice = screen.getByText("This command writes the full image to disk.");
    expect(notice.closest('[role="alert"]')).toBeNull();
    expect(notice.parentElement?.querySelector("svg")).not.toBeNull();
  });

  it("groups related records with a header and a count", () => {
    render(
      <ViewDialog
        {...base}
        onOpenChange={() => {}}
        sections={[
          {
            title: "Backing snapshots",
            count: "2 snapshots",
            items: [
              { name: "vol-a-snap", meta: "40 GiB" },
              { name: "vol-b-snap", missing: true, note: "Deleted outside this snapshot" },
            ],
          },
        ]}
      />,
    );
    expect(screen.getByText("Backing snapshots")).toBeInTheDocument();
    expect(screen.getByText("2 snapshots")).toBeInTheDocument();
    expect(screen.getByText("40 GiB")).toBeInTheDocument();
    expect(screen.getByText("Deleted outside this snapshot")).toBeInTheDocument();
  });

  it("shows the empty text instead of rows when a group has no records", () => {
    render(
      <ViewDialog
        {...base}
        onOpenChange={() => {}}
        sections={[{ title: "Members", emptyText: "No instances in this group yet." }]}
      />,
    );
    expect(screen.getByText("No instances in this group yet.")).toBeInTheDocument();
  });
});

// The footer `note` is the home for an action the dialog does not offer at
// all. `unavailable` takes the ban glyph in muted ink and sits in the
// secondary slot; `secondary` and `note` may coexist, but never for the same
// action.
describe("ViewDialog — footer note", () => {
  it("renders an `unavailable` note with the ban glyph, muted (no warning colour)", () => {
    render(
      <ViewDialog
        {...base}
        onOpenChange={() => {}}
        note="Launch is unavailable because this flavor is disabled."
        noteTone="unavailable"
      />,
    );
    const note = screen.getByText("Launch is unavailable because this flavor is disabled.");
    expect(note).toBeInTheDocument();
    expect(note.parentElement?.querySelector("svg")).not.toBeNull();
    // Muted, not warning — the unavailable tone is ink, not colour.
    expect(note.parentElement?.className).not.toMatch(/warning/i);
  });

  it("renders a `warning` note with the alert glyph and warning colour", () => {
    render(
      <ViewDialog
        {...base}
        onOpenChange={() => {}}
        note="Only the account owner can revoke this."
        noteTone="warning"
      />,
    );
    const note = screen.getByText("Only the account owner can revoke this.");
    expect(note.parentElement?.querySelector("svg")).not.toBeNull();
    expect(note.parentElement?.className).toMatch(/warning/i);
  });

  it("lets a note and a secondary action coexist in the footer", () => {
    render(
      <ViewDialog
        {...base}
        onOpenChange={() => {}}
        secondary={{ label: "Download", onClick: () => {} }}
        note="Available for 24 hours."
      />,
    );
    expect(screen.getByRole("button", { name: "Download" })).toBeInTheDocument();
    expect(screen.getByText("Available for 24 hours.")).toBeInTheDocument();
  });

  it("omits the note entirely when unset", () => {
    render(<ViewDialog {...base} onOpenChange={() => {}} />);
    expect(screen.queryByText(/unavailable/i)).not.toBeInTheDocument();
  });
});

// Zone 3: identifiers behind a closed disclosure at the end of the body.
describe("ViewDialog — technical", () => {
  const technical = [{ label: "Volume ID", value: "vol-1234567890abcdef", type: "mono" as const, clip: "middle" as const }];

  it("starts collapsed and opens on click", () => {
    render(<ViewDialog {...base} onOpenChange={() => {}} technical={technical} />);
    const toggle = screen.getByRole("button", { name: "Details" });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByText("Volume ID")).not.toBeInTheDocument();
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText("Volume ID")).toBeInTheDocument();
  });

  it("honours technicalOpen and a custom technicalLabel", () => {
    render(
      <ViewDialog
        {...base}
        onOpenChange={() => {}}
        technical={technical}
        technicalOpen
        technicalLabel="Identifiers"
      />,
    );
    expect(screen.getByRole("button", { name: "Identifiers" })).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText("Volume ID")).toBeInTheDocument();
  });

  it("is absent entirely when no technical rows are given", () => {
    render(<ViewDialog {...base} onOpenChange={() => {}} />);
    expect(screen.queryByRole("button", { name: "Details" })).not.toBeInTheDocument();
  });

  it("keeps a long clip=\"middle\" value on one line, splitting a non-shrinking tail from the clippable head, full value in the title", () => {
    render(<ViewDialog {...base} onOpenChange={() => {}} technical={technical} technicalOpen />);
    const value = "vol-1234567890abcdef";
    const full = screen.getByTitle(value);
    // The visual ellipsis is CSS (text-overflow), invisible to textContent —
    // the DOM contract this test pins is the head/tail split itself.
    expect(full.textContent).toBe(value);
    expect(full.firstElementChild).toHaveTextContent(value.slice(0, -6));
    expect(full.lastElementChild).toHaveTextContent(value.slice(-6));
  });

  it("leaves an ordinary row unclipped and unaffected", () => {
    render(
      <ViewDialog
        {...base}
        onOpenChange={() => {}}
        rows={[{ label: "Volume ID", value: "vol-1234567890abcdef", type: "mono" }]}
      />,
    );
    expect(screen.getByText("vol-1234567890abcdef")).toBeInTheDocument();
  });
});

describe("ViewDialog — hint tone", () => {
  it("row hint defaults to info", () => {
    render(
      <ViewDialog
        open
        onOpenChange={() => {}}
        resourceType="Volume"
        rows={[{ label: "Size", value: 10, hint: "Rounded up to the nearest GiB." }]}
      />,
    );
    expect(screen.getByText("Rounded up to the nearest GiB.").className).not.toMatch(/warning|error/i);
  });

  it("row hint renders in error tone", () => {
    render(
      <ViewDialog
        open
        onOpenChange={() => {}}
        resourceType="Volume"
        rows={[{ label: "Size", value: 10, hint: "Exceeds quota.", hintTone: "error" }]}
      />,
    );
    expect(screen.getByText("Exceeds quota.").className).toMatch(/error/i);
  });

  it("notice defaults to info and renders the info glyph", () => {
    render(
      <ViewDialog open onOpenChange={() => {}} resourceType="Volume" notice="Read-only snapshot." />,
    );
    const notice = screen.getByText("Read-only snapshot.");
    expect(notice.className).not.toMatch(/warning|error/i);
    // The icon is `notice`'s sibling under the shared `.noticeRow` wrapper —
    // scoped here rather than container-wide, since DialogShell always
    // renders its own close-button glyph elsewhere in the dialog.
    expect(notice.parentElement?.querySelector("svg")).toBeInTheDocument();
  });

  it("notice in error tone gets role=alert", () => {
    render(
      <ViewDialog
        open
        onOpenChange={() => {}}
        resourceType="Volume"
        notice="This credential will not be shown again."
        noticeTone="error"
      />,
    );
    expect(screen.getByRole("alert")).toHaveTextContent("This credential will not be shown again.");
  });

  it("footer note still shows the ban glyph for unavailable", () => {
    render(
      <ViewDialog
        open
        onOpenChange={() => {}}
        resourceType="Flavor"
        note="Launch is unavailable because this flavor is disabled."
        noteTone="unavailable"
      />,
    );
    const note = screen.getByText("Launch is unavailable because this flavor is disabled.");
    // Scoped to the note's own wrapper (`note`'s parent) — DialogShell always
    // renders its own close-button glyph elsewhere in the dialog.
    expect(note.parentElement?.querySelector("svg")).toBeInTheDocument();
  });

  it("footer note in error tone shows an icon", () => {
    render(
      <ViewDialog
        open
        onOpenChange={() => {}}
        resourceType="Volume"
        note="This value could not be verified."
        noteTone="error"
      />,
    );
    const note = screen.getByText("This value could not be verified.");
    expect(note.parentElement?.querySelector("svg")).toBeInTheDocument();
  });
});

describe("ViewDialog — header icon", () => {
  it("renders the header icon when given", () => {
    render(
      <ViewDialog
        {...base}
        onOpenChange={() => {}}
        icon={<svg data-testid="dialog-icon" />}
      />,
    );
    expect(screen.getByTestId("dialog-icon")).toBeInTheDocument();
  });

  it("renders no icon slot when unset", () => {
    render(<ViewDialog {...base} onOpenChange={() => {}} />);
    expect(screen.queryByTestId("dialog-icon")).not.toBeInTheDocument();
  });
});

// The primary action can be held, and the reason is linked to the button with
// `aria-describedby` rather than carried by its `title` alone — the same
// accessible shape FormDialog and ConfirmDialog use, since a `title` is a
// mouse-only carrier.
describe("ViewDialog — primary.disabledReason", () => {
  const held = {
    ...base,
    onOpenChange: () => {},
    primary: {
      label: "Create volume",
      onClick: () => {},
      disabled: true,
      disabledReason: "This snapshot is still uploading",
    },
  } as const;

  const describedBy = (baseElement: HTMLElement) => {
    const cta = screen.getByRole("button", { name: "Create volume" });
    const id = cta.getAttribute("aria-describedby");
    expect(id).toBeTruthy();
    return baseElement.querySelector(`#${CSS.escape(id as string)}`);
  };

  it("links the reason to the primary with aria-describedby, not with `title` alone", () => {
    const { baseElement } = render(<ViewDialog {...held} />);
    expect(describedBy(baseElement)).toHaveTextContent(/^This snapshot is still uploading$/);
  });

  it("puts that description in a polite live region", () => {
    const { baseElement } = render(<ViewDialog {...held} />);
    const region = describedBy(baseElement)?.closest("[aria-live]");
    expect(region).toHaveAttribute("aria-live", "polite");
    expect(region).toHaveAttribute("aria-atomic", "true");
  });

  // A read-only dialog with no primary and no secondary has NO footer, and the
  // reason region must not be what brings one back: `DialogShell` mounts the
  // footer band (hairline + wash + padding) for any of its three footer slots,
  // so an ungated region would put an empty bordered band under every View
  // dialog in the product.
  it("adds NO footer to a dialog that has none — the region is gated on `primary`", () => {
    const { baseElement } = render(<ViewDialog {...base} onOpenChange={() => {}} />);
    expect(baseElement.querySelector('[data-slot="dialog-footer"]')).toBeNull();
  });

  it("mounts the live region even with NO reason", () => {
    const { baseElement } = render(
      <ViewDialog {...base} onOpenChange={() => {}} primary={{ label: "Create volume", onClick: () => {} }} />,
    );
    const region = baseElement.querySelector('[data-slot="dialog-footer"] [aria-live="polite"]');
    expect(region).not.toBeNull();
    expect(region).toBeEmptyDOMElement();
    expect(region).not.toHaveAttribute("hidden");
    expect(getComputedStyle(region as Element).display).not.toBe("none");
  });

  it("says nothing under the spinner: a request in flight is not a `disabledReason`", () => {
    const { baseElement } = render(<ViewDialog {...held} pending />);
    const region = baseElement.querySelector('[data-slot="dialog-footer"] [aria-live="polite"]');
    expect(region).toBeEmptyDOMElement();
    expect(screen.getByRole("button", { name: "Create volume" })).not.toHaveAttribute(
      "aria-describedby",
    );
  });

  it("keeps `title` as the mouse-hover affordance", () => {
    render(<ViewDialog {...held} />);
    expect(screen.getByRole("button", { name: "Create volume" })).toHaveAttribute(
      "title",
      "This snapshot is still uploading",
    );
  });
});
