import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { ChoiceList, FormDialog, NumberStepper, PickerState, RepeatRows, TagField } from "./FormDialog";
import { VERBS } from "@/lib/notifications";
import styles from "./FormDialog.module.css";

const base = {
  open: true as const,
  verb: VERBS.create,
  resourceType: "networks",
  groups: [{ fields: [{ id: "name", label: "Name", control: <input id="name" /> }] }],
};

describe("FormDialog — generated copy", () => {
  it("generates the title from the verb and the resource type — sentence case, never Title Case, regardless of the resource's tier", () => {
    render(<FormDialog {...base} onOpenChange={() => {}} onSubmit={() => {}} />);
    expect(screen.getByRole("heading", { name: "Create network" })).toBeInTheDocument();
  });

  it("derives the submit label from the verb", () => {
    render(<FormDialog {...base} onOpenChange={() => {}} onSubmit={() => {}} />);
    expect(screen.getByRole("button", { name: "Create" })).toBeInTheDocument();
  });

  it("resolves an edit verb to 'Save' — a screen never commits an edit with 'Edit'", () => {
    render(
      <FormDialog {...base} verb={VERBS.edit} onOpenChange={() => {}} onSubmit={() => {}} />,
    );
    expect(screen.getByRole("heading", { name: "Edit network" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Save" })).toBeInTheDocument();
  });

  it("lets a caller override the submit label when the generated word would be wrong", () => {
    render(
      <FormDialog
        {...base}
        onOpenChange={() => {}}
        onSubmit={() => {}}
        submit={{ label: "Overwrite & restore" }}
      />,
    );
    expect(screen.getByRole("button", { name: "Overwrite & restore" })).toBeInTheDocument();
  });
});

describe("FormDialog — submit behaviour", () => {
  it("fires onSubmit and closes optimistically", () => {
    const onSubmit = vi.fn();
    const onOpenChange = vi.fn();
    render(<FormDialog {...base} onOpenChange={onOpenChange} onSubmit={onSubmit} />);
    fireEvent.click(screen.getByRole("button", { name: "Create" }));
    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("keepOpenOnSubmit fires onSubmit without closing", () => {
    const onSubmit = vi.fn();
    const onOpenChange = vi.fn();
    render(
      <FormDialog {...base} onOpenChange={onOpenChange} onSubmit={onSubmit} keepOpenOnSubmit />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Create" }));
    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(onOpenChange).not.toHaveBeenCalled();
  });

  it("submit.disabled blocks both the button and an Enter-submit", () => {
    const onSubmit = vi.fn();
    const { baseElement } = render(
      <FormDialog {...base} onOpenChange={() => {}} onSubmit={onSubmit} submit={{ disabled: true }} />,
    );
    expect(screen.getByRole("button", { name: "Create" })).toBeDisabled();
    fireEvent.submit(baseElement.querySelector("form") as HTMLFormElement);
    expect(onSubmit).not.toHaveBeenCalled();
  });

  // The blocked-submit reason is a PATTERN-tier contract: one test here covers
  // every FormDialog in the product, rather than one per call site. A reason
  // carried only as the CTA's `title` has no `aria-describedby`, no live region
  // and no rule anywhere in the dialog's text. The CTA carries the native
  // `disabled`, so tabbing never reaches it and the tooltip is mouse-only.
  describe("submit.disabledReason", () => {
    const blocked = {
      ...base,
      onOpenChange: () => {},
      onSubmit: () => {},
      submit: { disabled: true, disabledReason: "Pick a network first" },
    };

    /** The element the CTA actually points at — resolved through the attribute,
     *  never found by searching the dialog for the text. */
    const describedBy = (baseElement: HTMLElement) => {
      const cta = screen.getByRole("button", { name: "Create" });
      const id = cta.getAttribute("aria-describedby");
      expect(id).toBeTruthy();
      return baseElement.querySelector(`#${CSS.escape(id as string)}`);
    };

    /** The operator starts: the reason is revealed by interaction, not by
     *  mounting, so a dialog never OPENS stating a rule. */
    const start = () => fireEvent.keyDown(screen.getByLabelText("Name"), { key: "a" });

    it("links the reason to the CTA with aria-describedby, not with `title` alone", () => {
      const { baseElement } = render(<FormDialog {...blocked} />);
      start();
      expect(describedBy(baseElement)).toHaveTextContent(/^Pick a network first$/);
    });

    it("puts that description in a polite live region", () => {
      const { baseElement } = render(<FormDialog {...blocked} />);
      start();
      const region = describedBy(baseElement)?.closest("[aria-live]");
      expect(region).not.toBeNull();
      // Polite, never assertive: the reason changes while the user is filling
      // the form, and an alert would cut across whatever is being read.
      expect(region).toHaveAttribute("aria-live", "polite");
      expect(region).toHaveAttribute("aria-atomic", "true");
    });

    it("mounts the live region even with NO reason — a region announces only if it predates its content", () => {
      const { baseElement } = render(
        <FormDialog {...base} onOpenChange={() => {}} onSubmit={() => {}} />,
      );
      const region = baseElement.querySelector('[data-slot="dialog-footer"] [aria-live="polite"]');
      expect(region).not.toBeNull();
      expect(region).toBeEmptyDOMElement();
      // In the DOM is not enough — a region that is `hidden` (or display:none)
      // while empty is out of the accessibility tree, which is the same failure
      // as not mounting it at all. Asserted on the region itself rather than
      // with `toBeVisible()`, which walks ancestors and so reads the portal's
      // own jsdom-only invisibility instead of this element's.
      expect(region).not.toHaveAttribute("hidden");
      expect(getComputedStyle(region as Element).display).not.toBe("none");
      expect(screen.getByRole("button", { name: "Create" })).not.toHaveAttribute(
        "aria-describedby",
      );
    });

    it("does not OPEN stating the rule — pristine, the live region is empty and the CTA has no description", () => {
      const { baseElement } = render(<FormDialog {...blocked} />);
      const region = baseElement.querySelector('[data-slot="dialog-footer"] [aria-live="polite"]');
      expect(region).toBeEmptyDOMElement();
      const cta = screen.getByRole("button", { name: "Create" });
      expect(cta).not.toHaveAttribute("aria-describedby");
      // `title` is NOT gated: a pristine disabled CTA carries its tooltip.
      expect(cta).toHaveAttribute("title", "Pick a network first");
    });

    // The CSR dialog's "Preserve local private key" is the product's only
    // checkbox that disarms submit on its own, so a mouse-only operator there
    // would see a dead CTA and no reason. Our Checkbox is not a native input: a click
    // emits no keydown, no input and no change, so the other three detectors
    // all miss it. Asserted through a check field rather than a plain input,
    // because a plain input would pass on `input` alone and prove nothing.
    it("reveals the reason after a MOUSE click on a non-native control — the only interaction some dialogs get", () => {
      const { baseElement } = render(
        <FormDialog
          {...blocked}
          groups={[
            {
              fields: [
                {
                  id: "own-key",
                  check: { label: "Preserve local private key", checked: false, onChange: () => {} },
                },
              ],
            },
          ]}
        />,
      );
      const cta = screen.getByRole("button", { name: "Create" });
      expect(cta).not.toHaveAttribute("aria-describedby");
      fireEvent.click(screen.getByRole("checkbox", { name: "Preserve local private key" }));
      expect(describedBy(baseElement)).toHaveTextContent(/^Pick a network first$/);
    });

    it("says nothing under the spinner: a request in flight is not a `disabledReason`", () => {
      const { baseElement } = render(<FormDialog {...blocked} pending />);
      start();
      const region = baseElement.querySelector('[data-slot="dialog-footer"] [aria-live="polite"]');
      expect(region).toBeEmptyDOMElement();
      expect(screen.getByRole("button", { name: "Create" })).not.toHaveAttribute(
        "aria-describedby",
      );
    });

    it("keeps `title` as the mouse-hover affordance", () => {
      render(<FormDialog {...blocked} />);
      start();
      expect(screen.getByRole("button", { name: "Create" })).toHaveAttribute(
        "title",
        "Pick a network first",
      );
    });

    it("does not smuggle in a behaviour change: the CTA is still natively disabled and still out of the tab order", () => {
      render(<FormDialog {...blocked} />);
      start();
      const cta = screen.getByRole("button", { name: "Create" });
      expect(cta.tagName).toBe("BUTTON");
      expect(cta).toBeDisabled();
      expect(cta).not.toHaveAttribute("aria-disabled");
      expect(cta).not.toHaveAttribute("tabindex");
    });
  });

  it("submit.tone='destructive' renders a danger submit", () => {
    render(
      <FormDialog
        {...base}
        onOpenChange={() => {}}
        onSubmit={() => {}}
        submit={{ label: "Overwrite & restore", tone: "destructive" }}
      />,
    );
    expect(screen.getByRole("button", { name: "Overwrite & restore" }).className).toMatch(
      /--color-danger/,
    );
  });
});

describe("FormDialog — the field schema", () => {
  it("draws the label, the required mark and the per-field error; the screen supplies the control", () => {
    render(
      <FormDialog
        {...base}
        onOpenChange={() => {}}
        onSubmit={() => {}}
        groups={[
          {
            fields: [
              {
                id: "name",
                label: "Name",
                required: true,
                error: "A network with that name already exists",
                control: <input id="name" />,
              },
            ],
          },
        ]}
      />,
    );
    expect(screen.getByText("Name")).toBeInTheDocument();
    expect(screen.getByText("*")).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent(
      "A network with that name already exists",
    );
  });

  // One error concept, one treatment: a field error draws the same triangle as
  // the dialog-level error, at field scale, and the verbatim announced text is
  // unchanged (the icon sits in an aria-hidden wrapper INSIDE the role="alert"
  // span).
  it("a field error leads with the same triangle alert mark as the dialog-level error", () => {
    render(
      <FormDialog
        {...base}
        onOpenChange={() => {}}
        onSubmit={() => {}}
        groups={[
          {
            fields: [
              {
                id: "name",
                label: "Name",
                error: "A network with that name already exists",
                control: <input id="name" />,
              },
            ],
          },
        ]}
      />,
    );
    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent("A network with that name already exists");
    const svg = alert.querySelector("svg");
    expect(svg).not.toBeNull();
    expect(svg!.querySelector("path")!.getAttribute("d")).toBe(
      "M12 9v3.75m-9.303 3.376c-.866 1.5.217 3.374 1.948 3.374h14.71c1.73 0 2.813-1.874 1.948-3.374L13.949 3.378c-.866-1.5-3.032-1.5-3.898 0L2.697 16.126ZM12 15.75h.008v.008H12v-.008Z",
    );
  });

  it("hides a hidden group entirely — a role-gated group is not rendered at all", () => {
    render(
      <FormDialog
        {...base}
        onOpenChange={() => {}}
        onSubmit={() => {}}
        groups={[
          ...base.groups,
          { title: "ADMIN", hidden: true, fields: [{ label: "Provider", control: <input /> }] },
        ]}
      />,
    );
    expect(screen.queryByText("ADMIN")).not.toBeInTheDocument();
    expect(screen.queryByText("Provider")).not.toBeInTheDocument();
  });

  // A titled group has no ARIA group semantics by default. Only a group that
  // opts in with `ariaGroup: true` (e.g. Listener/Pool's TLS groups) gets a
  // named ARIA group; every other titled group across the product (config
  // dialogs, the import-certificate preview) renders unnamed.
  // `queryByRole("group", { name: ... })` requires BOTH the role AND the
  // accessible name to fail matching — a partial re-widening (only `role`,
  // or only `aria-label`, re-gated back to unconditional) would still pass
  // that query, because the OTHER half keeps the query from ever matching a
  // named group in the first place. This guard finds the actual group
  // container by its own CSS-module class (not by role or name) and asserts
  // `role` and `aria-label` are absent as SEPARATE attributes, so either one
  // alone re-widening trips it.
  it("a titled group with no `ariaGroup` flag carries neither `role` nor `aria-label` — the default stays unnamed", () => {
    render(
      <FormDialog
        {...base}
        onOpenChange={() => {}}
        onSubmit={() => {}}
        groups={[
          ...base.groups,
          { title: "Datastore", fields: [{ label: "Type", control: <input /> }] },
        ]}
      />,
    );
    // The heading itself still renders — only the ARIA semantics are opt-in.
    const heading = screen.getByText("Datastore");
    const group = heading.closest(`.${styles.group}`);
    expect(group).not.toBeNull();
    expect(group).not.toHaveAttribute("role");
    expect(group).not.toHaveAttribute("aria-label");
  });

  // Same guard shape for the OTHER render path — a titled COLLAPSIBLE group
  // has its own separate `role`/`aria-label` gating on the `Collapsible` root.
  it("a titled COLLAPSIBLE group with no `ariaGroup` flag carries neither `role` nor `aria-label`", () => {
    render(
      <FormDialog
        {...base}
        onOpenChange={() => {}}
        onSubmit={() => {}}
        groups={[
          ...base.groups,
          {
            title: "Advanced",
            collapsible: true,
            defaultOpen: true,
            fields: [{ label: "Timeout", control: <input /> }],
          },
        ]}
      />,
    );
    const heading = screen.getByText("Advanced");
    const group = heading.closest(`.${styles.group}`);
    expect(group).not.toBeNull();
    expect(group).not.toHaveAttribute("role");
    expect(group).not.toHaveAttribute("aria-label");
  });

  it("ariaGroup: true names a titled, non-collapsible group as a real ARIA group", () => {
    render(
      <FormDialog
        {...base}
        onOpenChange={() => {}}
        onSubmit={() => {}}
        groups={[
          ...base.groups,
          { title: "TLS", ariaGroup: true, fields: [{ label: "Certificate", control: <input /> }] },
        ]}
      />,
    );
    expect(screen.getByRole("group", { name: "TLS" })).toBeInTheDocument();
  });

  it("ariaGroup: true also names a collapsible disclosure group", () => {
    render(
      <FormDialog
        {...base}
        onOpenChange={() => {}}
        onSubmit={() => {}}
        groups={[
          ...base.groups,
          {
            title: "Encryption to members",
            ariaGroup: true,
            collapsible: true,
            defaultOpen: true,
            fields: [{ label: "Certificate authority", control: <input /> }],
          },
        ]}
      />,
    );
    expect(screen.getByRole("group", { name: "Encryption to members" })).toBeInTheDocument();
  });

  it("renders a readonly group through ValueCell", () => {
    render(
      <FormDialog
        {...base}
        onOpenChange={() => {}}
        onSubmit={() => {}}
        groups={[
          {
            variant: "readonly",
            fields: [{ label: "Created", value: "2026-06-05T12:34:00Z", type: "datetime" }],
          },
        ]}
      />,
    );
    expect(screen.getByText(/^05 Jun 2026, \d{2}:\d{2}$/)).toBeInTheDocument();
  });

  // Readonly group: `icon` + `subject` + `subjectType` mount the group's
  // own identity line (via `DialogIdentity`) above its fields, so a screen
  // does not spend one field row on "what this readonly summary is about".
  it("mounts a readonly group's icon + subject as an identity line, not a field row", () => {
    render(
      <FormDialog
        {...base}
        onOpenChange={() => {}}
        onSubmit={() => {}}
        groups={[
          {
            variant: "readonly",
            icon: <svg data-testid="subject-icon" />,
            subject: "203.0.113.10",
            subjectType: "ip",
            fields: [{ label: "Description", value: "front door" }],
          },
        ]}
      />,
    );
    expect(screen.getByTestId("subject-icon")).toBeInTheDocument();
    expect(screen.getByText("203.0.113.10")).toBeInTheDocument();
    // The subject is not also spelled out as its own field row.
    expect(screen.queryByText("Subject")).not.toBeInTheDocument();
    // Its own fields still render alongside it.
    expect(screen.getByText("Description")).toBeInTheDocument();
    expect(screen.getByText("front door")).toBeInTheDocument();
  });

  // A readonly group can be JUST the identity line — no fields at all beyond
  // it — and must not disappear the way an all-hidden-fields group does.
  it("a readonly group with a subject and zero fields still renders", () => {
    render(
      <FormDialog
        {...base}
        onOpenChange={() => {}}
        onSubmit={() => {}}
        groups={[
          { variant: "readonly", icon: <svg data-testid="subject-icon-2" />, subject: "img-a", fields: [] },
        ]}
      />,
    );
    expect(screen.getByTestId("subject-icon-2")).toBeInTheDocument();
    expect(screen.getByText("img-a")).toBeInTheDocument();
  });

  // The readonly branch honours `group.columns` and `field.span` through the
  // same COLS_CLASS/SPAN_CLASS mechanism as the non-readonly branch. Two call
  // sites (ImportCertificateDialog, buckets-detail-dialogs) pass `columns: 2`
  // expecting it to take effect.
  it("a readonly group honours `columns` and a field's `span`", () => {
    render(
      <FormDialog
        {...base}
        onOpenChange={() => {}}
        onSubmit={() => {}}
        groups={[
          {
            variant: "readonly",
            columns: 2,
            fields: [
              {
                label: "Subject alternative names",
                span: 2,
                value: "a.example.com, b.example.com",
              },
              { label: "Issuer", value: "Example CA" },
            ],
          },
        ]}
      />,
    );
    const sanRow = screen.getByText("Subject alternative names").closest(`.${styles.readonlyRow}`);
    expect(sanRow).not.toBeNull();
    expect(sanRow).toHaveClass(styles.span2 as string);
    // The rows share one grid container, and that container carries the
    // 2-column class the group asked for.
    expect(sanRow!.parentElement).toHaveClass(styles.cols2 as string);
    const issuerRow = screen.getByText("Issuer").closest(`.${styles.readonlyRow}`);
    expect(issuerRow!.parentElement).toBe(sanRow!.parentElement);
  });

  // The default matters: a readonly group that passes no `columns` renders a
  // plain single-column stack, no field carrying a span class, so the readonly
  // groups that never asked for columns are not relaid out.
  it("a readonly group with no `columns` is a single column with no span class", () => {
    render(
      <FormDialog
        {...base}
        onOpenChange={() => {}}
        onSubmit={() => {}}
        groups={[
          {
            variant: "readonly",
            fields: [{ label: "Created", value: "2026-06-05T12:34:00Z", type: "datetime" }],
          },
        ]}
      />,
    );
    const row = screen.getByText("Created").closest(`.${styles.readonlyRow}`);
    expect(row).not.toBeNull();
    expect(row).not.toHaveClass(styles.span2 as string);
    expect(row).not.toHaveClass(styles.span3 as string);
    const grid = row!.parentElement;
    expect(grid).toHaveClass(styles.readonlyGrid as string);
    expect(grid).toHaveClass(styles.cols1 as string);
    expect(grid).not.toHaveClass(styles.cols2 as string);
  });
});

describe("FormDialog — errors and pending", () => {
  it("renders a dialog-level error region verbatim", () => {
    render(
      <FormDialog
        {...base}
        onOpenChange={() => {}}
        onSubmit={() => {}}
        error="Something went wrong verbatim."
      />,
    );
    expect(screen.getByRole("alert")).toHaveTextContent("Something went wrong verbatim.");
  });

  it("renders no error region when error is unset", () => {
    render(<FormDialog {...base} onOpenChange={() => {}} onSubmit={() => {}} />);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  // The dialog-level banner draws the TRIANGLE `alert` glyph (a submit
  // rejection, not a load-failure STATE); the circle `alertState` is reserved
  // for the latter.
  it("the dialog-level error region leads with the triangle alert mark, not the circle alertState", () => {
    render(
      <FormDialog
        {...base}
        onOpenChange={() => {}}
        onSubmit={() => {}}
        error="Something went wrong verbatim."
      />,
    );
    const svg = screen.getByRole("alert").querySelector("svg");
    expect(svg).not.toBeNull();
    // The triangle-alert path opens with "M12 9v3.75…"; the circle-alertState
    // path opens with "M12 9v3.75m9-.75a9…" — distinct strings, so this also
    // guards against silently swapping in the wrong glyph of the same size.
    const d = svg!.querySelector("path")!.getAttribute("d");
    expect(d).toBe(
      "M12 9v3.75m-9.303 3.376c-.866 1.5.217 3.374 1.948 3.374h14.71c1.73 0 2.813-1.874 1.948-3.374L13.949 3.378c-.866-1.5-3.032-1.5-3.898 0L2.697 16.126ZM12 15.75h.008v.008H12v-.008Z",
    );
  });

  it("pending keeps the label, disables everything and holds the dialog open", () => {
    const onSubmit = vi.fn();
    const onOpenChange = vi.fn();
    render(<FormDialog {...base} onOpenChange={onOpenChange} onSubmit={onSubmit} pending />);
    // label unchanged — no "Creating…" swap
    expect(screen.getByRole("button", { name: "Create" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Cancel" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Close" })).toBeDisabled();
    expect(screen.getByRole("dialog")).toHaveAttribute("aria-busy", "true");
    expect(onSubmit).not.toHaveBeenCalled();
    expect(onOpenChange).not.toHaveBeenCalled();
  });
});

describe("FormDialog — the secondary action and the note", () => {
  it("places the secondary action left, before Cancel and the submit", () => {
    render(
      <FormDialog
        {...base}
        onOpenChange={() => {}}
        onSubmit={() => {}}
        secondary={{ label: "Clear gateway", onClick: () => {} }}
      />,
    );
    const labels = Array.from(document.querySelectorAll("button"))
      .map((b) => b.textContent?.trim())
      .filter((t) => t === "Clear gateway" || t === "Cancel" || t === "Create");
    expect(labels).toEqual(["Clear gateway", "Cancel", "Create"]);
  });

  it("does not submit the form when the secondary action is clicked", () => {
    const onSubmit = vi.fn();
    render(
      <FormDialog
        {...base}
        onOpenChange={() => {}}
        onSubmit={onSubmit}
        secondary={{ label: "Clear gateway", onClick: () => {} }}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Clear gateway" }));
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("renders the footer note alongside the buttons", () => {
    render(
      <FormDialog
        {...base}
        onOpenChange={() => {}}
        onSubmit={() => {}}
        note="connect subnets later"
      />,
    );
    expect(screen.getByText("connect subnets later")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Cancel" })).toBeInTheDocument();
  });
});

describe("FormDialog — the field controls it ships", () => {
  it("PickerState says what is wrong without naming a service or a code", () => {
    render(<PickerState state="error" onRetry={() => {}} />);
    expect(screen.getByText("Couldn’t load options.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Retry" })).toBeInTheDocument();
  });

  it("PickerState keeps keyboard focus on Retry while retrying and swallows a press", () => {
    const onRetry = vi.fn();
    const { rerender } = render(<PickerState state="error" onRetry={onRetry} />);
    const retry = screen.getByRole("button", { name: "Retry" });
    retry.focus();
    rerender(<PickerState state="error" onRetry={onRetry} retrying />);
    const retrying = screen.getByRole("button", { name: "Retry" });
    expect(retrying).toBe(retry);
    expect(retrying).toHaveFocus();
    expect(retrying).toHaveAttribute("aria-disabled", "true");
    expect(retrying).not.toBeDisabled();
    fireEvent.click(retrying);
    expect(onRetry).not.toHaveBeenCalled();
  });

  it("RepeatRows adds and removes rows", () => {
    const onAdd = vi.fn();
    const onRemove = vi.fn();
    render(
      <RepeatRows
        items={[{ key: "a", cells: <input aria-label="start" /> }]}
        onAdd={onAdd}
        onRemove={onRemove}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Add row" }));
    expect(onAdd).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "Remove row 1" }));
    expect(onRemove).toHaveBeenCalledWith("a");
  });

  it("RepeatRows gives its columns equal width by default", () => {
    const { container } = render(
      <RepeatRows items={[{ key: "a", cells: <input aria-label="start" /> }]} columns={2} />,
    );
    const row = container.querySelector<HTMLElement>(`.${styles.repeatRow}`);
    expect(row?.style.gridTemplateColumns).toBe("minmax(0, 1fr) minmax(0, 1fr) auto");
  });

  it("RepeatRows honours `shares`, so an unequal pair of cells can be drawn", () => {
    // Equal halves are right when both cells hold the same KIND of value (two
    // addresses, two ports) and wrong when they do not — a short typed word
    // beside a card that carries its own sub-line clips the card.
    const { container } = render(
      <RepeatRows
        items={[{ key: "a", cells: <input aria-label="start" /> }]}
        columns={2}
        shares={[1, 2]}
      />,
    );
    const row = container.querySelector<HTMLElement>(`.${styles.repeatRow}`);
    expect(row?.style.gridTemplateColumns).toBe("minmax(0, 1fr) minmax(0, 2fr) auto");
  });

  it("RepeatRows pads a short `shares` array rather than collapsing a column", () => {
    const { container } = render(
      <RepeatRows items={[{ key: "a", cells: <input aria-label="start" /> }]} columns={3} shares={[2]} />,
    );
    const row = container.querySelector<HTMLElement>(`.${styles.repeatRow}`);
    expect(row?.style.gridTemplateColumns).toBe("minmax(0, 2fr) minmax(0, 1fr) minmax(0, 1fr) auto");
  });

  it("RepeatRows `plus-row` keeps the add label as the accessible name", () => {
    // The bare "+" is the same control KeyValueSection's section-level Add
    // ships, so the console has one "one more row" affordance rather than two.
    // The label has to survive losing its text.
    const onAdd = vi.fn();
    render(
      <RepeatRows
        items={[{ key: "a", cells: <input aria-label="start" /> }]}
        addLabel="Add another secret"
        addAffordance="plus-row"
        onAdd={onAdd}
      />,
    );
    const add = screen.getByRole("button", { name: "Add another secret" });
    expect(add).toBeInTheDocument();
    fireEvent.click(add);
    expect(onAdd).toHaveBeenCalledTimes(1);
  });

  it("RepeatRows centres its cells by default and can top-align them", () => {
    // Centring is right when every cell is one control of the same height, and
    // wrong when they grow unequally — a one-line input beside a card that
    // gains lines would float into the middle of it.
    const item = [{ key: "a", cells: <input aria-label="start" /> }];
    const { container, rerender } = render(<RepeatRows items={item} />);
    expect(container.querySelector<HTMLElement>(`.${styles.repeatRow}`)?.style.alignItems).toBe(
      "center",
    );
    rerender(<RepeatRows items={item} align="start" />);
    expect(container.querySelector<HTMLElement>(`.${styles.repeatRow}`)?.style.alignItems).toBe(
      "start",
    );
  });

  it("RepeatRows caps ADD without locking the removes", () => {
    // A capped list an operator cannot shrink is a dead end whose only exit is
    // closing the dialog, so `addDisabled` must never reach the remove column.
    const onRemove = vi.fn();
    render(
      <RepeatRows
        items={[{ key: "a", cells: <input aria-label="start" /> }]}
        addLabel="Add another secret"
        addAffordance="plus-row"
        addDisabled
        addDisabledReason="A secret container holds up to 10 secrets here"
        onRemove={onRemove}
      />,
    );
    expect(screen.getByRole("button", { name: "Add another secret" })).toBeDisabled();
    const remove = screen.getByRole("button", { name: "Remove row 1" });
    expect(remove).not.toBeDisabled();
    fireEvent.click(remove);
    expect(onRemove).toHaveBeenCalledWith("a");
  });

  it("RepeatRows wraps a capped add so its reason is reachable at all", () => {
    // A disabled <button> fires no pointer events, so the reason has to hang
    // on a focusable wrapper — ReasonTooltip's own contract. Without the
    // wrapper the cap would be silent, which is the failure this guards.
    const { container } = render(
      <RepeatRows
        items={[{ key: "a", cells: <input aria-label="start" /> }]}
        addDisabled
        addDisabledReason="A secret container holds up to 10 secrets here"
      />,
    );
    const add = screen.getByRole("button", { name: "Add row" });
    expect(add).toBeDisabled();
    expect(add.closest("[tabindex]")).not.toBeNull();

    // …and no wrapper when there is no reason to carry.
    container.remove();
    render(<RepeatRows items={[{ key: "a", cells: <input aria-label="b" /> }]} addDisabled />);
    const bare = screen.getAllByRole("button", { name: "Add row" }).at(-1)!;
    expect(bare.closest("[tabindex]")).toBeNull();
  });

  it("RepeatRows disables both add affordances together", () => {
    const { rerender } = render(
      <RepeatRows items={[{ key: "a", cells: <input aria-label="start" /> }]} disabled />,
    );
    expect(screen.getByRole("button", { name: "Add row" })).toBeDisabled();
    rerender(
      <RepeatRows
        items={[{ key: "a", cells: <input aria-label="start" /> }]}
        addAffordance="plus-row"
        disabled
      />,
    );
    expect(screen.getByRole("button", { name: "Add row" })).toBeDisabled();
  });

  // TagField's own behaviour (commit keys, the rules, the cap, batching) is
  // proved once in src/components/ui/tag-field.test.tsx — the component lives
  // in the ui tier and several surfaces mount it. What stays here is the
  // FormDialog contract it participates in: the label wiring, below.

  it("NumberStepper respects its floor", () => {
    const onChange = vi.fn();
    render(<NumberStepper value={1} min={1} unit="GiB" onChange={onChange} />);
    expect(screen.getByRole("button", { name: "Decrease" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Increase" }));
    expect(onChange).toHaveBeenCalledWith(2);
    // The value is an input, and the unit sits beside it.
    expect(screen.getByDisplayValue("1")).toBeInTheDocument();
    expect(screen.getByText("GiB")).toBeInTheDocument();
  });

  it("NumberStepper takes a typed value", () => {
    // Typing jumps straight to the target: 200 -> 2000 GiB in one entry.
    const onChange = vi.fn();
    const { container } = render(
      <NumberStepper id="size" value={200} min={200} step={10} unit="GiB" onChange={onChange} />,
    );
    const input = container.querySelector("#size") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "2000" } });
    // typing alone does not commit
    expect(onChange).not.toHaveBeenCalled();
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onChange).toHaveBeenCalledWith(2000);
  });


  // A typed value commits on Enter, but the submit button is `disabled` until
  // that commit lands — so suppressing Enter and stopping there would leave the
  // dialog impossible to complete from the keyboard (Tab goes to the stepper's
  // own Increase button, never to submit). Enter commits AND re-issues the
  // submit, once the committed value has reached the button's disabled state.
  it("NumberStepper submits the form on Enter, after committing the typed value", async () => {
    const onChange = vi.fn();
    const onSubmit = vi.fn((e: React.FormEvent) => e.preventDefault());
    const { container } = render(
      <form onSubmit={onSubmit}>
        <NumberStepper id="size" value={10} min={10} onChange={onChange} />
        <button type="submit">Extend</button>
      </form>,
    );
    const input = container.querySelector("#size") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "11" } });
    fireEvent.keyDown(input, { key: "Enter" });

    // The value commits first — the form must never submit the previous size.
    expect(onChange).toHaveBeenCalledWith(11);
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
  });

  it("NumberStepper does not submit on Enter while the submit button is disabled", async () => {
    const onSubmit = vi.fn((e: React.FormEvent) => e.preventDefault());
    const { container } = render(
      <form onSubmit={onSubmit}>
        <NumberStepper id="size" value={10} min={10} onChange={() => {}} />
        <button type="submit" disabled>Extend</button>
      </form>,
    );
    const input = container.querySelector("#size") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "11" } });
    fireEvent.keyDown(input, { key: "Enter" });
    await new Promise((r) => setTimeout(r, 10));
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("NumberStepper clamps a typed value into the floor on commit", () => {
    const onChange = vi.fn();
    const { container } = render(
      <NumberStepper id="size" value={200} min={100} onChange={onChange} />,
    );
    const input = container.querySelector("#size") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "5" } });
    fireEvent.blur(input);
    expect(onChange).toHaveBeenCalledWith(100);
  });

  it("NumberStepper stays silent when a clamp lands back on the current value", () => {
    // Typing below the floor when the value IS the floor is not a change, and a
    // control that fires anyway makes a form look dirty for a no-op.
    const onChange = vi.fn();
    const { container } = render(
      <NumberStepper id="size" value={200} min={200} onChange={onChange} />,
    );
    const input = container.querySelector("#size") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "5" } });
    fireEvent.blur(input);
    expect(onChange).not.toHaveBeenCalled();
    expect(input.value).toBe("200");
  });

  it("NumberStepper reverts a half-typed value on Escape", () => {
    const onChange = vi.fn();
    const { container } = render(
      <NumberStepper id="size" value={200} min={0} onChange={onChange} />,
    );
    const input = container.querySelector("#size") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "7" } });
    fireEvent.keyDown(input, { key: "Escape" });
    expect(input.value).toBe("200");
    expect(onChange).not.toHaveBeenCalled();
  });

  it("NumberStepper pages up by 10x the step — the APG spinbutton's larger jump", () => {
    const onChange = vi.fn();
    const { container } = render(
      <NumberStepper id="size" value={200} min={0} step={10} onChange={onChange} />,
    );
    const input = container.querySelector("#size") as HTMLInputElement;
    fireEvent.keyDown(input, { key: "PageUp" });
    expect(onChange).toHaveBeenCalledWith(300);
  });

  it("NumberStepper pages down by 10x the step", () => {
    const onChange = vi.fn();
    const { container } = render(
      <NumberStepper id="size" value={200} min={0} step={10} onChange={onChange} />,
    );
    const input = container.querySelector("#size") as HTMLInputElement;
    fireEvent.keyDown(input, { key: "PageDown" });
    expect(onChange).toHaveBeenCalledWith(100);
  });

  it("NumberStepper pages by an explicit pageStep when one is given", () => {
    const onChange = vi.fn();
    const { container } = render(
      <NumberStepper id="size" value={200} min={0} step={10} pageStep={25} onChange={onChange} />,
    );
    const input = container.querySelector("#size") as HTMLInputElement;
    fireEvent.keyDown(input, { key: "PageUp" });
    expect(onChange).toHaveBeenCalledWith(225);
  });

  it("NumberStepper clamps PageUp into the ceiling", () => {
    const onChange = vi.fn();
    const { container } = render(
      <NumberStepper id="size" value={95} min={0} max={100} step={10} onChange={onChange} />,
    );
    const input = container.querySelector("#size") as HTMLInputElement;
    fireEvent.keyDown(input, { key: "PageUp" });
    expect(onChange).toHaveBeenCalledWith(100);
  });

  it("NumberStepper's aria-valuetext carries the unit, so a screen reader hears what the number counts", () => {
    render(<NumberStepper id="size" value={30} min={0} unit="GB" onChange={() => {}} />);
    expect(screen.getByRole("spinbutton")).toHaveAttribute("aria-valuetext", "30 GB");
  });

  it("NumberStepper's aria-valuetext mirrors the bare value when there is no unit to add", () => {
    render(<NumberStepper id="count" value={4} min={0} onChange={() => {}} />);
    expect(screen.getByRole("spinbutton")).toHaveAttribute("aria-valuetext", "4");
  });
});

describe("a field-level hint", () => {
  it("is the focused control's accessible description, merged with any it already names", () => {
    render(
      <FormDialog
        {...base}
        onOpenChange={() => {}}
        onSubmit={() => {}}
        groups={[
          {
            fields: [
              { id: "preset", label: "Preset", hint: "Prefills the fields below.", control: <input id="preset" /> },
              {
                id: "port",
                label: "Port",
                hint: "1–65535.",
                error: "Too high.",
                control: <input id="port" aria-describedby="port-error" />,
              },
            ],
          },
        ]}
      />,
    );
    expect(screen.getByLabelText("Preset")).toHaveAccessibleDescription("Prefills the fields below.");
    expect(screen.getByLabelText("Port")).toHaveAccessibleDescription(/Too high\.\s*1–65535\.|1–65535\.\s*Too high\./);
  });

  it("renders guidance about ONE control BENEATH the control by default", () => {
    render(
      <FormDialog
        {...base}
        onOpenChange={() => {}}
        onSubmit={() => {}}
        groups={[
          {
            fields: [
              {
                id: "preset",
                label: "Preset",
                hint: "Prefills the fields below — edit anything after.",
                control: <input id="preset" />,
              },
            ],
          },
        ]}
      />,
    );
    const hint = screen.getByText("Prefills the fields below — edit anything after.");
    const preset = screen.getByLabelText("Preset");
    expect(hint).toBeInTheDocument();
    // after the control, not between the label and the control, and not in
    // the footer where `note` lives.
    expect(hint.compareDocumentPosition(preset)).toBe(Node.DOCUMENT_POSITION_PRECEDING);
  });

  it("moves above the control when hintPlacement is 'above-control' — opt-in only, no current call site needs it", () => {
    render(
      <FormDialog
        {...base}
        onOpenChange={() => {}}
        onSubmit={() => {}}
        groups={[
          {
            fields: [
              {
                id: "preset",
                label: "Preset",
                hint: "Prefills the fields below — edit anything after.",
                hintPlacement: "above-control",
                control: <input id="preset" />,
              },
            ],
          },
        ]}
      />,
    );
    const hint = screen.getByText("Prefills the fields below — edit anything after.");
    const preset = screen.getByLabelText("Preset");
    // between the label and the control, the opt-in ordering.
    expect(hint.compareDocumentPosition(preset)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  });

  it("renders no label row at all when a field omits label — not an empty one", () => {
    const { container } = render(
      <FormDialog
        {...base}
        onOpenChange={() => {}}
        onSubmit={() => {}}
        groups={[
          {
            title: "Databases",
            fields: [{ id: "gr", control: <input id="gr" aria-label="Databases" /> }],
          },
        ]}
      />,
    );
    // The group title still renders...
    expect(screen.getByText("Databases")).toBeInTheDocument();
    // ...but no <label> element exists for the labelless field — a blank
    // label row would still be noise, not just missing text.
    expect(container.querySelectorAll("label")).toHaveLength(0);
  });
});

describe("a check field", () => {
  it("renders the label beside the box, not as a separate label row, and reports changes", () => {
    const onChange = vi.fn();
    render(
      <FormDialog
        {...base}
        onOpenChange={() => {}}
        onSubmit={() => {}}
        groups={[
          {
            fields: [
              {
                id: "invert",
                check: { label: "Match when this condition is not met", checked: false, onChange },
              },
            ],
          },
        ]}
      />,
    );
    // no separate <label> text row above the control — the Checkbox's own
    // label IS the field's label, so no bare <label htmlFor> element exists
    // for this field the way a normal field's does.
    expect(document.querySelectorAll("label[for]")).toHaveLength(0);
    const box = screen.getByRole("checkbox", { name: "Match when this condition is not met" });
    expect(box).not.toBeChecked();
    fireEvent.click(box);
    expect(onChange).toHaveBeenCalledWith(true);
  });

  it("reflects checked, and disabled blocks the toggle", () => {
    const onChange = vi.fn();
    render(
      <FormDialog
        {...base}
        onOpenChange={() => {}}
        onSubmit={() => {}}
        groups={[
          {
            fields: [
              { check: { label: "Backup member", checked: true, onChange, disabled: true } },
            ],
          },
        ]}
      />,
    );
    const box = screen.getByRole("checkbox", { name: "Backup member" });
    expect(box).toBeChecked();
    fireEvent.click(box);
    expect(onChange).not.toHaveBeenCalled();
  });

  it("indents hint and error to the label's text column (26px = 18px box + 8px gap), and error replaces the hint only where set", () => {
    const { rerender } = render(
      <FormDialog
        {...base}
        onOpenChange={() => {}}
        onSubmit={() => {}}
        groups={[
          {
            fields: [
              {
                hint: "Only receives traffic when all primary members are down",
                check: { label: "Backup member", checked: false, onChange: () => {} },
              },
            ],
          },
        ]}
      />,
    );
    const hint = screen.getByText("Only receives traffic when all primary members are down");
    expect(hint.className).toMatch(/checkIndent/);

    rerender(
      <FormDialog
        {...base}
        onOpenChange={() => {}}
        onSubmit={() => {}}
        groups={[
          {
            fields: [
              {
                error: "Choose the subnet this member is on.",
                check: { label: "Backup member", checked: false, onChange: () => {} },
              },
            ],
          },
        ]}
      />,
    );
    const error = screen.getByRole("alert");
    expect(error).toHaveTextContent("Choose the subnet this member is on.");
    expect(error.className).toMatch(/checkIndent/);
  });
});

describe("a user-operated disclosure", () => {
  const advanced = {
    title: "Advanced",
    collapsible: true,
    fields: [{ id: "mtu", label: "MTU", control: <input id="mtu" /> }],
  };

  it("starts collapsed and opens on click", () => {
    render(
      <FormDialog {...base} onOpenChange={() => {}} onSubmit={() => {}} groups={[advanced]} />,
    );
    const toggle = screen.getByRole("button", { name: "Advanced" });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByLabelText("MTU")).not.toBeInTheDocument();
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByLabelText("MTU")).toBeInTheDocument();
  });

  it("opening it does not reveal the CTA's blocked reason — a disclosure is not a field", () => {
    // The reason's own growth and the expand would otherwise land in the same
    // frame: the footer takes an instant step before the animation has moved a
    // pixel, and takes it back at the end of every collapse. In a real browser
    // the blocked-reason region goes from 0 to about 26px in the frame the
    // content mounts, which is a visible footer jump on a centred panel.
    // `e2e/collapsible-motion.spec.ts` traces it; this pins the cause, which is
    // the `touched` gate, not the animation.
    const { baseElement } = render(
      <FormDialog
        {...base}
        onOpenChange={() => {}}
        onSubmit={() => {}}
        groups={[advanced]}
        submit={{ disabled: true, disabledReason: "Pick a network first" }}
      />,
    );
    const region = baseElement.querySelector('[data-slot="dialog-footer"] [aria-live="polite"]');

    fireEvent.click(screen.getByRole("button", { name: "Advanced" }));
    expect(screen.getByLabelText("MTU")).toBeInTheDocument();
    expect(region).toBeEmptyDOMElement();

    // The keyboard route to the same toggle is excluded for the same reason —
    // the jump does not care which input opened the disclosure.
    fireEvent.keyDown(screen.getByRole("button", { name: "Advanced" }), { key: "Enter" });
    expect(region).toBeEmptyDOMElement();

    // And the gate still closes on the field the disclosure just revealed:
    // excluding the TRIGGER must not exclude what it opens, or a mouse-only
    // control inside an Advanced group would go back to having no reason.
    fireEvent.click(screen.getByLabelText("MTU"));
    expect(region).toHaveTextContent("Pick a network first");
  });

  it("is ruled off from the block above it, and a plain group is not", () => {
    // The disclosure is a section boundary — everything the form decided not to
    // ask for. The separator is the pattern's, not each dialog's.
    render(
      <FormDialog
        {...base}
        onOpenChange={() => {}}
        onSubmit={() => {}}
        groups={[
          { title: "Basics", fields: [{ id: "n", label: "Name", control: <input id="n" /> }] },
          advanced,
        ]}
      />,
    );
    const toggle = screen.getByRole("button", { name: "Advanced" });
    expect(toggle.parentElement).toHaveClass(styles.disclosureGroup);
    expect(screen.getByLabelText("Name").closest(`.${styles.group}`)).not.toHaveClass(
      styles.disclosureGroup,
    );
  });

  it("honours defaultOpen", () => {
    render(
      <FormDialog
        {...base}
        onOpenChange={() => {}}
        onSubmit={() => {}}
        groups={[{ ...advanced, defaultOpen: true }]}
      />,
    );
    expect(screen.getByLabelText("MTU")).toBeInTheDocument();
  });

  it("REFUSES to hide a required field behind a click", () => {
    // A form that demands a field must not put it behind a disclosure — the
    // submit would be blocked by something the user cannot see.
    render(
      <FormDialog
        {...base}
        onOpenChange={() => {}}
        onSubmit={() => {}}
        groups={[
          {
            ...advanced,
            fields: [{ id: "mtu", label: "MTU", required: true, control: <input id="mtu" /> }],
          },
        ]}
      />,
    );
    expect(screen.queryByRole("button", { name: "Advanced" })).not.toBeInTheDocument();
    expect(screen.getByLabelText(/MTU/)).toBeInTheDocument();
  });

  // A group hint is one muted line under the WHOLE grid, true of every field
  // in the group. `Group` has three branches (collapsible, readonly, default);
  // this test targets the collapsible branch deliberately — a group.hint that
  // only rendered in the default branch would render nothing here, which a
  // test of the default branch alone would not catch.
  it("renders a group-level hint under the grid, inside a collapsible group's own content", () => {
    render(
      <FormDialog
        {...base}
        onOpenChange={() => {}}
        onSubmit={() => {}}
        groups={[
          {
            ...advanced,
            defaultOpen: true,
            hint: "Descriptive only — the key manager stores these without checking them.",
          },
        ]}
      />,
    );
    const hint = screen.getByText(
      "Descriptive only — the key manager stores these without checking them.",
    );
    expect(hint).toBeInTheDocument();
    // Under the grid, not hung off the first field: it follows MTU's own row
    // in document order.
    const mtu = screen.getByLabelText("MTU");
    expect(hint.compareDocumentPosition(mtu)).toBe(Node.DOCUMENT_POSITION_PRECEDING);
  });
});

describe("a field whose legality depends on the field above it", () => {
  it("hidden renders no row for a field the schema forbids entirely", () => {
    render(
      <FormDialog
        {...base}
        onOpenChange={() => {}}
        onSubmit={() => {}}
        groups={[
          {
            fields: [
              { id: "type", label: "Type", control: <input id="type" /> },
              { id: "key", label: "Key", hidden: true, control: <input id="key" /> },
            ],
          },
        ]}
      />,
    );
    expect(screen.getByLabelText("Type")).toBeInTheDocument();
    expect(screen.queryByLabelText("Key")).not.toBeInTheDocument();
    expect(screen.queryByText("Key")).not.toBeInTheDocument();
  });

  it("collapses the whole group, heading included, when every field in it is hidden", () => {
    render(
      <FormDialog
        {...base}
        onOpenChange={() => {}}
        onSubmit={() => {}}
        groups={[
          {
            title: "Advanced",
            fields: [{ id: "key", label: "Key", hidden: true, control: <input id="key" /> }],
          },
        ]}
      />,
    );
    expect(screen.queryByText("Advanced")).not.toBeInTheDocument();
  });

  it("locked shows the value on the muted surface with the lock glyph, never the control", () => {
    render(
      <FormDialog
        {...base}
        onOpenChange={() => {}}
        onSubmit={() => {}}
        groups={[
          {
            fields: [
              {
                id: "compare",
                label: "Comparison",
                locked: true,
                value: "Equals",
                hint: "A certificate rule can only be compared for equality.",
                control: <select id="compare"><option>Equals</option><option>Contains</option></select>,
              },
            ],
          },
        ]}
      />,
    );
    expect(screen.getByText("Equals")).toBeInTheDocument();
    expect(screen.getByText(/can only be compared for equality/)).toBeInTheDocument();
    expect(screen.queryByRole("combobox")).not.toBeInTheDocument();
  });
});

describe("the gate on a destructive form", () => {
  const target = { id: "1", name: "web-01" };

  it("holds the submit closed until the target's name is typed", () => {
    render(
      <FormDialog
        {...base}
        verb={VERBS.rebuild}
        resourceType="servers"
        onOpenChange={() => {}}
        onSubmit={() => {}}
        submit={{ tone: "destructive" }}
        gateTarget={target}
      />,
    );
    const submit = screen.getByRole("button", { name: "Rebuild" });
    expect(submit).toBeDisabled();
    fireEvent.change(screen.getByLabelText("Type web-01 to confirm"), {
      target: { value: "web-01" },
    });
    expect(submit).not.toBeDisabled();
  });

  it("is IGNORED on a non-destructive submit — the gate belongs to severity", () => {
    render(
      <FormDialog {...base} onOpenChange={() => {}} onSubmit={() => {}} gateTarget={target} />,
    );
    expect(screen.queryByLabelText(/to confirm$/)).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Create" })).not.toBeDisabled();
  });
});

describe("ChoiceList", () => {
  const options = [
    { value: "a", title: "ubuntu-24.04", description: "2.1 GiB" },
    { value: "b", title: "rocky-9", disabled: true, disabledReason: "Needs 40 GiB" },
  ];

  it("carries the per-option closed reason on the option itself", () => {
    render(<ChoiceList id="img" options={options} value="a" onChange={() => {}} />);
    // The Combobox is a filterable text trigger over a listbox; focusing it
    // opens the panel.
    fireEvent.click(document.getElementById("img") as HTMLInputElement);
    expect(screen.getByText("Needs 40 GiB")).toBeInTheDocument();
  });

  // ChoiceList destructures a fixed prop list, so the aria-invalid/
  // aria-describedby that FormField clones onto its direct child must be
  // forwarded explicitly; otherwise the error renders with role="alert" while
  // the control it describes is never marked. This asserts the WHOLE chain
  // reaches the real input, not that the prop was passed: a forward that
  // stopped at Combobox would still fail here.
  it("forwards the validation wiring through to the input, so a marked picker announces its reason", () => {
    render(
      <ChoiceList
        id="src"
        options={options}
        value="a"
        onChange={() => {}}
        aria-invalid
        aria-describedby="src-error"
      />,
    );
    const input = document.getElementById("src") as HTMLInputElement;
    expect(input).toHaveAttribute("aria-invalid", "true");
    expect(input).toHaveAttribute("aria-describedby", "src-error");
  });

  it("names the picker for assistive tech when the caller draws its own visual label", () => {
    render(<ChoiceList id="net" options={options} onChange={() => {}} aria-label="Network" />);
    expect(screen.getByRole("combobox", { name: "Network" })).toBeInTheDocument();
  });

  it("stands down to the picker states when the set is not ready", () => {
    const { rerender } = render(<ChoiceList options={[]} state="loading" />);
    expect(screen.getByText("Loading options…")).toBeInTheDocument();
    rerender(<ChoiceList options={[]} state="empty" />);
    expect(screen.getByText("Nothing available to select.")).toBeInTheDocument();
  });
});

describe("TagField is labellable", () => {
  it("takes the field's id, so the dialog's own <label htmlFor> reaches the input", () => {
    // A chip editor's placeholder is not a label. Without the id the field is
    // unlabelled for assistive tech — and colour-contrast is the only a11y rule
    // this product exempts.
    render(
      <FormDialog
        {...base}
        verb={VERBS.add}
        resourceType="tags"
        onOpenChange={() => {}}
        onSubmit={() => {}}
        groups={[
          {
            fields: [
              { id: "tags", label: "Tags", control: <TagField id="tags" tags={["prod"]} /> },
            ],
          },
        ]}
      />,
    );
    expect(screen.getByLabelText("Tags")).toBeInTheDocument();
  });
});

describe("the in-flight lock reaches the body, not just the chrome", () => {
  it("disables every control in the form while pending, without the screen threading it", () => {
    // A screen that forgot to pass `disabled` down would leave live inputs
    // behind a dialog that could not be dismissed.
    render(
      <FormDialog
        {...base}
        onOpenChange={() => {}}
        onSubmit={() => {}}
        pending
        groups={[
          { fields: [{ id: "name", label: "Name", control: <input id="name" /> }] },
        ]}
      />,
    );
    expect(screen.getByLabelText("Name")).toBeDisabled();
  });

  it("leaves them alone when not pending", () => {
    render(
      <FormDialog
        {...base}
        onOpenChange={() => {}}
        onSubmit={() => {}}
        groups={[
          { fields: [{ id: "name", label: "Name", control: <input id="name" /> }] },
        ]}
      />,
    );
    expect(screen.getByLabelText("Name")).not.toBeDisabled();
  });
});

describe("a field message an assistive technology can actually reach", () => {
  // A message without an id cannot be pointed at: a screen-reader user who
  // tabs back into a marked field would hear "invalid" and no reason.
  //
  // FormDialog cannot clone the control the way FormField does (several call
  // sites pass a Fragment as `control`), so it supplies the id and the call site
  // completes the link. This is the ONE contract test for that; consumers do not
  // each re-test it.
  it("gives the message the id `<field id>-error`, so a control can point at it", () => {
    render(
      <FormDialog
        {...base}
        onOpenChange={() => {}}
        onSubmit={() => {}}
        groups={[
          {
            fields: [
              {
                id: "cf-x-name",
                label: "Name",
                error: "Name is required",
                control: <input id="cf-x-name" aria-describedby="cf-x-name-error" />,
              },
            ],
          },
        ]}
      />,
    );

    const control = screen.getByLabelText("Name");
    const described = document.getElementById(
      control.getAttribute("aria-describedby") as string,
    );
    expect(described).not.toBeNull();
    expect(described!.textContent).toContain("Name is required");
    expect(described!.getAttribute("role")).toBe("alert");
  });

  it("gives a check field's message the same id", () => {
    render(
      <FormDialog
        {...base}
        onOpenChange={() => {}}
        onSubmit={() => {}}
        groups={[
          {
            fields: [
              {
                id: "cf-x-agree",
                error: "Confirm before continuing",
                check: { label: "I agree", checked: false, onChange: () => {} },
              },
            ],
          },
        ]}
      />,
    );
    expect(document.getElementById("cf-x-agree-error")?.textContent).toContain(
      "Confirm before continuing",
    );
  });

  it("emits no id when the field has none — nothing to point at, and nothing dangles", () => {
    render(
      <FormDialog
        {...base}
        onOpenChange={() => {}}
        onSubmit={() => {}}
        groups={[{ fields: [{ label: "Name", error: "Name is required", control: <input /> }] }]}
      />,
    );
    const message = screen.getByRole("alert");
    expect(message.getAttribute("id")).toBeNull();
  });
});

describe("FormDialog — hint tone", () => {
  it("field hint defaults to info (no warning/error class)", () => {
    render(
      <FormDialog
        open
        onOpenChange={() => {}}
        onSubmit={() => {}}
        verb={VERBS.create}
        resourceType="Network"
        groups={[
          {
            fields: [{ id: "f", label: "Name", control: <input id="f" />, hint: "Pick something short." }],
          },
        ]}
      />,
    );
    const hint = screen.getByText("Pick something short.");
    expect(hint.className).not.toMatch(/warning|error/i);
  });

  it("field hint renders in warning tone", () => {
    render(
      <FormDialog
        open
        onOpenChange={() => {}}
        onSubmit={() => {}}
        verb={VERBS.create}
        resourceType="Network"
        groups={[
          {
            fields: [
              { id: "f", label: "Name", control: <input id="f" />, hint: "Internal host.", tone: "warning" },
            ],
          },
        ]}
      />,
    );
    expect(screen.getByText("Internal host.").className).toMatch(/warning/i);
  });

  it("group hint renders in error tone", () => {
    render(
      <FormDialog
        open
        onOpenChange={() => {}}
        onSubmit={() => {}}
        verb={VERBS.create}
        resourceType="Network"
        groups={[
          {
            hint: "This group conflicts with another rule.",
            tone: "error",
            fields: [{ id: "f", label: "Name", control: <input id="f" /> }],
          },
        ]}
      />,
    );
    expect(screen.getByText("This group conflicts with another rule.").className).toMatch(/error/i);
  });

  it("dialog-level note defaults to info and shows no icon", () => {
    render(
      <FormDialog
        open
        onOpenChange={() => {}}
        onSubmit={() => {}}
        verb={VERBS.create}
        resourceType="Network"
        note="A note about submitting."
        groups={[{ fields: [{ id: "f", label: "Name", control: <input id="f" /> }] }]}
      />,
    );
    const note = screen.getByText("A note about submitting.");
    expect(note.className).not.toMatch(/warning|error/i);
    // Scoped to the note's own wrapper (`note`'s parent) — DialogShell always
    // renders its own close-button glyph elsewhere in the dialog, so a
    // container-wide svg count would be a false negative here.
    expect(note.parentElement?.querySelector("svg")).toBeNull();
  });

  it("dialog-level note in warning tone shows the alert triangle", () => {
    render(
      <FormDialog
        open
        onOpenChange={() => {}}
        onSubmit={() => {}}
        verb={VERBS.create}
        resourceType="Network"
        note="Submitting is blocked."
        noteTone="warning"
        groups={[{ fields: [{ id: "f", label: "Name", control: <input id="f" /> }] }]}
      />,
    );
    const note = screen.getByText("Submitting is blocked.");
    // `note` is the innermost `.noteText` span; its direct parent is the
    // outer toned `.note` span that also carries the icon as a sibling.
    expect(note.parentElement?.className).toMatch(/warning/i);
    expect(note.parentElement?.querySelector("svg")).toBeInTheDocument();
  });

  it("dialog-level note in error tone shows an icon too", () => {
    render(
      <FormDialog
        open
        onOpenChange={() => {}}
        onSubmit={() => {}}
        verb={VERBS.create}
        resourceType="Network"
        note="Something failed."
        noteTone="error"
        groups={[{ fields: [{ id: "f", label: "Name", control: <input id="f" /> }] }]}
      />,
    );
    const note = screen.getByText("Something failed.");
    expect(note.parentElement?.className).toMatch(/error/i);
    expect(note.parentElement?.querySelector("svg")).toBeInTheDocument();
  });
});
