import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { ConfirmDialog } from "./ConfirmDialog";
import { VERBS, confirmTitle } from "@/lib/notifications";

const base = {
  open: true,
  onOpenChange: () => {},
  onConfirm: () => {},
  resourceType: "volumes",
  verb: VERBS.delete,
} as const;

const one = [{ id: "1", name: "vol-a" }];
const two = [
  { id: "1", name: "vol-a" },
  { id: "2", name: "vol-b" },
];

// These snapshots record the dialog's FIRST PAINT, and a dialog animates
// open (ui/dialog.tsx), so its first paint is the animation's starting frame:
// `opacity: 0` with `scale(0.94)`, and the centring translate written inline by
// motion instead of by the `-translate-x-1/2` classes. jsdom never advances to
// the settled frame within a synchronous render. Nothing about the markup these
// snapshots exist to guard — structure, copy, slots, tokens — is affected.
describe("ConfirmDialog — invariant characterization", () => {
  it("renders the single-target destructive confirm unchanged", () => {
    const { baseElement } = render(<ConfirmDialog {...base} targets={one} />);
    expect(baseElement).toMatchSnapshot();
  });
  it("renders a bulk confirm unchanged", () => {
    const { baseElement } = render(<ConfirmDialog {...base} targets={two} />);
    expect(baseElement).toMatchSnapshot();
  });
  it("renders the gate unchanged", () => {
    const { baseElement } = render(<ConfirmDialog {...base} targets={one} gate />);
    expect(baseElement).toMatchSnapshot();
  });
});

describe("ConfirmDialog — generated copy", () => {
  it("takes its title from confirmTitle, and offers no way to override it", () => {
    render(<ConfirmDialog {...base} targets={one} />);
    expect(
      screen.getByRole("heading", { name: confirmTitle(base.verb, base.resourceType, 1) }),
    ).toBeInTheDocument();
  });

  it("names the single target in the lede", () => {
    render(<ConfirmDialog {...base} targets={one} />);
    expect(screen.getByText(/vol-a/)).toBeInTheDocument();
  });

  it("carries the count AND the resource noun on a bulk confirm button", () => {
    render(<ConfirmDialog {...base} targets={two} />);
    expect(screen.getByRole("button", { name: "Delete 2 volumes" })).toBeInTheDocument();
  });

  it("lists the bulk targets as comma-separated names, in selection order", () => {
    render(<ConfirmDialog {...base} targets={two} />);
    expect(screen.getByText("vol-a, vol-b")).toBeInTheDocument();
  });
});

describe("ConfirmDialog — the gate string is derived", () => {
  it("expects the target's own name when there is exactly one target", () => {
    render(<ConfirmDialog {...base} targets={one} gate />);
    expect(screen.getByLabelText("Type vol-a to confirm")).toBeInTheDocument();
  });

  it("expects the literal DELETE when there is more than one target", () => {
    render(<ConfirmDialog {...base} targets={two} gate />);
    expect(screen.getByLabelText("Type DELETE to confirm")).toBeInTheDocument();
  });

  it("holds the confirm closed until the input matches, then opens it", () => {
    render(<ConfirmDialog {...base} targets={one} gate />);
    const confirm = screen.getByRole("button", { name: "Delete" });
    expect(confirm).toBeDisabled();
    fireEvent.change(screen.getByLabelText("Type vol-a to confirm"), {
      target: { value: "vol-a" },
    });
    expect(confirm).not.toBeDisabled();
  });
});

describe("ConfirmDialog — confirmDisabled", () => {
  it("disables the confirm button when confirmDisabled is true", () => {
    render(<ConfirmDialog {...base} targets={one} confirmDisabled />);
    expect(screen.getByRole("button", { name: /delete/i })).toBeDisabled();
  });

  it("disables the confirm button even once the gate has been matched", () => {
    render(<ConfirmDialog {...base} targets={one} gate confirmDisabled />);
    fireEvent.change(screen.getByLabelText("Type vol-a to confirm"), {
      target: { value: "vol-a" },
    });
    expect(screen.getByRole("button", { name: /delete/i })).toBeDisabled();
  });

  it("does not disable the confirm button when confirmDisabled is omitted", () => {
    render(<ConfirmDialog {...base} targets={one} />);
    expect(screen.getByRole("button", { name: /delete/i })).not.toBeDisabled();
  });

  it("does not fire onConfirm when confirmDisabled is true", () => {
    const onConfirm = vi.fn();
    render(<ConfirmDialog {...base} targets={one} onConfirm={onConfirm} confirmDisabled />);
    // The button is disabled, but handleConfirm's own gate must short-circuit
    // too (defence in depth) — invoke onClick directly.
    screen.getByRole("button", { name: /delete/i }).click();
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it("surfaces confirmDisabledReason on hover while the confirm is closed", () => {
    render(
      <ConfirmDialog
        {...base}
        targets={one}
        confirmDisabled
        confirmDisabledReason="The pre-flight has not cleared"
      />,
    );
    expect(screen.getByRole("button", { name: /delete/i })).toHaveAttribute(
      "title",
      "The pre-flight has not cleared",
    );
  });
});

describe("ConfirmDialog — the skipped box", () => {
  const skipped = [
    { name: "vol-c", reason: "in use" },
    { name: "vol-d", reason: "transitioning" },
    { name: "vol-e", reason: "in use" },
    { name: "vol-f", reason: "in use" },
    { name: "vol-g", reason: "in use" },
    { name: "vol-h", reason: "in use" },
  ];

  it("names the skipped items with their own reasons", () => {
    render(<ConfirmDialog {...base} targets={two} skipped={skipped.slice(0, 2)} />);
    expect(screen.getByText("2 volumes will be skipped")).toBeInTheDocument();
    expect(screen.getByText("vol-c")).toBeInTheDocument();
    expect(screen.getByText("transitioning")).toBeInTheDocument();
  });

  it("caps the named rows at four and appends the remainder", () => {
    render(<ConfirmDialog {...base} targets={two} skipped={skipped} />);
    expect(screen.getByText("6 volumes will be skipped")).toBeInTheDocument();
    expect(screen.getByText("vol-f")).toBeInTheDocument();
    expect(screen.queryByText("vol-g")).not.toBeInTheDocument();
    expect(screen.getByText("+2 more")).toBeInTheDocument();
  });

  it("says nothing when the bulk action skips nothing", () => {
    render(<ConfirmDialog {...base} targets={two} />);
    expect(screen.queryByText(/will be skipped/)).not.toBeInTheDocument();
  });
});

describe("ConfirmDialog — pending", () => {
  it("keeps the confirm label, disables everything and holds the dialog open", () => {
    const onOpenChange = vi.fn();
    const onConfirm = vi.fn();
    render(
      <ConfirmDialog {...base} targets={one} pending onOpenChange={onOpenChange} onConfirm={onConfirm} />,
    );
    // label unchanged — no "Deleting…" swap
    const confirm = screen.getByRole("button", { name: "Delete" });
    expect(confirm).toBeDisabled();
    expect(screen.getByRole("button", { name: "Cancel" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Close" })).toBeDisabled();
    confirm.click();
    expect(onConfirm).not.toHaveBeenCalled();
    expect(onOpenChange).not.toHaveBeenCalled();
  });
});

describe("ConfirmDialog — the option slot", () => {
  it("renders the one extra decision and reports changes", () => {
    const onChange = vi.fn();
    render(
      <ConfirmDialog
        {...base}
        targets={two}
        option={{ label: "Also delete dependent snapshots", checked: false, onChange }}
      />,
    );
    const box = screen.getByRole("checkbox");
    fireEvent.click(box);
    expect(onChange).toHaveBeenCalledWith(true);
    expect(screen.getByText("Also delete dependent snapshots")).toBeInTheDocument();
  });
});

describe("ConfirmDialog — the facts band", () => {
  const facts = [
    { label: "Listeners", value: "2" },
    { label: "Pools", value: "1", unit: "+ members" },
    { label: "VIP", value: "10.0.0.5", mono: true },
  ];

  it("renders each pair, and folds unit/mono onto the value", () => {
    render(<ConfirmDialog {...base} targets={one} facts={facts} />);
    expect(screen.getByText("Listeners")).toBeInTheDocument();
    expect(screen.getByText("2")).toBeInTheDocument();
    expect(screen.getByText("+ members")).toBeInTheDocument();
    expect(screen.getByText("10.0.0.5")).toBeInTheDocument();
  });

  it("caps at FACTS_CAP (4) — a 5th pair does not render", () => {
    render(
      <ConfirmDialog
        {...base}
        targets={one}
        facts={[
          { label: "A", value: "1" },
          { label: "B", value: "2" },
          { label: "C", value: "3" },
          { label: "D", value: "4" },
          { label: "E", value: "5" },
        ]}
      />,
    );
    expect(screen.getByText("D")).toBeInTheDocument();
    expect(screen.queryByText("E")).not.toBeInTheDocument();
  });

  it("renders nothing when facts is unset or empty", () => {
    const { rerender } = render(<ConfirmDialog {...base} targets={one} />);
    expect(screen.queryByText("Listeners")).not.toBeInTheDocument();
    rerender(<ConfirmDialog {...base} targets={one} facts={[]} />);
    expect(screen.queryByText("Listeners")).not.toBeInTheDocument();
  });

  it("is single-target only — ignored on a bulk confirm", () => {
    render(<ConfirmDialog {...base} targets={two} facts={facts} />);
    expect(screen.queryByText("Listeners")).not.toBeInTheDocument();
  });

  it("sits under the consequence line and above the gate", () => {
    render(
      <ConfirmDialog
        {...base}
        targets={one}
        consequence="Cascades its listeners, pools and members."
        facts={facts}
        gate
      />,
    );
    const consequence = screen.getByText("Cascades its listeners, pools and members.");
    const factsLabel = screen.getByText("Listeners");
    const gateLabel = screen.getByLabelText(/to confirm$/);
    expect(consequence.compareDocumentPosition(factsLabel)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(factsLabel.compareDocumentPosition(gateLabel)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  });
});

describe("ConfirmDialog — the blocker lede", () => {
  it("keeps the space between the target's name and the clause", () => {
    // The space is an explicit string, not JSX whitespace between a </span> and
    // the following text: the Vitest transform preserves such whitespace but the
    // Next build chunk does not, which would ship "edge-router-01can't be
    // deleted yet" while every unit test passed.
    render(
      <ConfirmDialog
        {...base}
        targets={[{ id: "1", name: "edge-router-01" }]}
        reason="it still has interfaces"
        preflight={[{ title: "Interfaces", state: "blocked", items: [{ name: "eth0" }] }]}
      />,
    );
    // The name is its own <span>, so assert on the lede's flattened text.
    const lede = screen.getByText(/can’t be deleted yet/).closest("p")!;
    expect(lede.textContent).toBe(
      "edge-router-01 can’t be deleted yet — it still has interfaces",
    );
  });
});

describe("ConfirmDialog — skipped rows stay listed but are not counted", () => {
  const six = Array.from({ length: 6 }, (_, i) => ({ id: `${i}`, name: `vol-${i}` }));
  const skipped = [
    { name: "vol-4", reason: "in use" },
    { name: "vol-5", reason: "transitioning" },
  ];

  it("keeps every selected row in the target list, and counts only the runnable ones on the button", () => {
    render(<ConfirmDialog {...base} targets={six} skipped={skipped} />);
    // the user selected six, so six are named — a skipped item still appears
    // in the target list
    expect(screen.getByText("vol-0, vol-1, vol-2, vol-3, vol-4, vol-5")).toBeInTheDocument();
    // …but only four will run
    expect(screen.getByRole("button", { name: "Delete 4 volumes" })).toBeInTheDocument();
    expect(screen.getByText("2 volumes will be skipped")).toBeInTheDocument();
  });

  it("counts every target when nothing is skipped", () => {
    render(<ConfirmDialog {...base} targets={six} />);
    expect(screen.getByRole("button", { name: "Delete 6 volumes" })).toBeInTheDocument();
  });

  it("never renders a zero count when everything is skipped", () => {
    // The screen disables the confirm in this case; the label must still read
    // like a sentence rather than "Delete 0 volumes".
    render(
      <ConfirmDialog
        {...base}
        targets={six}
        skipped={six.map((t) => ({ name: t.name, reason: "in use" }))}
        confirmDisabled
      />,
    );
    expect(screen.queryByRole("button", { name: /Delete 0/ })).not.toBeInTheDocument();
  });
});

describe("ConfirmDialog — hint tone", () => {
  it("consequence defaults to info (no warning/error class)", () => {
    render(
      <ConfirmDialog
        open
        onOpenChange={() => {}}
        onConfirm={() => {}}
        verb={VERBS.delete}
        resourceType="Volume"
        targets={[{ id: "v1", name: "vol-a" }]}
        consequence="This cannot be undone."
      />,
    );
    expect(screen.getByText("This cannot be undone.").className).not.toMatch(/warning|error/i);
  });

  it("consequence renders in error tone", () => {
    render(
      <ConfirmDialog
        open
        onOpenChange={() => {}}
        onConfirm={() => {}}
        verb={VERBS.delete}
        resourceType="Volume"
        targets={[{ id: "v1", name: "vol-a" }]}
        consequence="This will also fail dependents."
        consequenceTone="error"
      />,
    );
    expect(screen.getByText("This will also fail dependents.").className).toMatch(/error/i);
  });

  it("teardownHint defaults to info and can render in warning tone", () => {
    const { rerender } = render(
      <ConfirmDialog
        open
        onOpenChange={() => {}}
        onConfirm={() => {}}
        verb={VERBS.delete}
        resourceType="Volume"
        targets={[{ id: "v1", name: "vol-a" }]}
        teardownHint="Detach the volume first."
      />,
    );
    expect(screen.getByText("Detach the volume first.").className).not.toMatch(/warning|error/i);

    rerender(
      <ConfirmDialog
        open
        onOpenChange={() => {}}
        onConfirm={() => {}}
        verb={VERBS.delete}
        resourceType="Volume"
        targets={[{ id: "v1", name: "vol-a" }]}
        teardownHint="Detach the volume first."
        teardownHintTone="warning"
      />,
    );
    expect(screen.getByText("Detach the volume first.").className).toMatch(/warning/i);
  });
});

// The blocked-confirm reason is a PATTERN-tier contract: one test here covers
// every ConfirmDialog in the product rather than one per call site. A reason
// carried only as the confirm button's `title` would be mouse-only — the
// button carries the native `disabled`, so tabbing never reaches it. Every one
// of this pattern's call sites is a delete confirm whose reason IS the
// decision ("All selected routers still have interfaces or floating IPs. Clear
// those first."), which makes a mouse-only carrier the wrong shape.
describe("confirmDisabledReason", () => {
  const held = {
    ...base,
    targets: one,
    confirmDisabled: true,
    confirmDisabledReason: "Release the floating IPs first.",
  } as const;

  /** The element the confirm actually points at — resolved through the
   *  attribute, never found by searching the dialog for the text. */
  const describedBy = (baseElement: HTMLElement) => {
    const cta = screen.getByRole("button", { name: /Delete/ });
    const id = cta.getAttribute("aria-describedby");
    expect(id).toBeTruthy();
    return baseElement.querySelector(`#${CSS.escape(id as string)}`);
  };

  it("links the reason to the confirm with aria-describedby, not with `title` alone", () => {
    const { baseElement } = render(<ConfirmDialog {...held} />);
    expect(describedBy(baseElement)).toHaveTextContent(/^Release the floating IPs first\.$/);
  });

  it("puts that description in a polite live region", () => {
    const { baseElement } = render(<ConfirmDialog {...held} />);
    const region = describedBy(baseElement)?.closest("[aria-live]");
    expect(region).not.toBeNull();
    expect(region).toHaveAttribute("aria-live", "polite");
    expect(region).toHaveAttribute("aria-atomic", "true");
  });

  // Unlike FormDialog, which must not OPEN stating a rule: a confirm dialog is
  // held by a static fact about the rows already selected, so saying it at once
  // is the reason the dialog opened at all.
  it("states the reason on OPEN — there is no form here to touch first", () => {
    const { baseElement } = render(<ConfirmDialog {...held} />);
    const region = baseElement.querySelector('[data-slot="dialog-footer"] [aria-live="polite"]');
    expect(region).toHaveTextContent("Release the floating IPs first.");
  });

  it("mounts the live region even with NO reason — a region announces only if it predates its content", () => {
    const { baseElement } = render(<ConfirmDialog {...base} targets={one} />);
    const region = baseElement.querySelector('[data-slot="dialog-footer"] [aria-live="polite"]');
    expect(region).not.toBeNull();
    expect(region).toBeEmptyDOMElement();
    // In the DOM is not enough — a region that is `hidden` (or display:none)
    // while empty is out of the accessibility tree, which is the same failure
    // as not mounting it at all.
    expect(region).not.toHaveAttribute("hidden");
    expect(getComputedStyle(region as Element).display).not.toBe("none");
    expect(screen.getByRole("button", { name: /Delete/ })).not.toHaveAttribute(
      "aria-describedby",
    );
  });

  // The typed gate states its own rule in its visible label, and
  // `confirmDisabledReason` is not about the gate. Announcing it while the box
  // is merely untyped would attribute the hold to the wrong thing.
  it("says nothing for an untyped GATE — that rule is the gate's own visible label", () => {
    const { baseElement } = render(
      <ConfirmDialog {...base} targets={one} gate confirmDisabledReason="Release the floating IPs first." />,
    );
    const region = baseElement.querySelector('[data-slot="dialog-footer"] [aria-live="polite"]');
    expect(region).toBeEmptyDOMElement();
  });

  it("says nothing under the spinner: a request in flight is not a `confirmDisabledReason`", () => {
    const { baseElement } = render(<ConfirmDialog {...held} pending />);
    const region = baseElement.querySelector('[data-slot="dialog-footer"] [aria-live="polite"]');
    expect(region).toBeEmptyDOMElement();
    expect(screen.getByRole("button", { name: /Delete/ })).not.toHaveAttribute(
      "aria-describedby",
    );
  });

  it("keeps `title` as the mouse-hover affordance", () => {
    render(<ConfirmDialog {...held} />);
    expect(screen.getByRole("button", { name: /Delete/ })).toHaveAttribute(
      "title",
      "Release the floating IPs first.",
    );
  });
});
