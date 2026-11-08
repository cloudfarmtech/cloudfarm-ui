// The dialog API contract: the role dialogs expose named slots only.
//
// These assertions are type-level on purpose. React silently drops an
// undeclared prop, so a render assertion ("the class is not applied", "the
// children did not render") passes against an implementation that accepts the
// prop too. `@ts-expect-error` fails `pnpm typecheck` the moment the prop is
// declared — which is the only thing that keeps a free-form slot from creeping
// back in and letting dialogs diverge.
import { render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { ConfirmDialog } from "./ConfirmDialog";
import { DialogShell } from "./DialogShell";
import { FormDialog } from "./FormDialog";
import { ViewDialog } from "./ViewDialog";
import { VERBS } from "@/lib/notifications";

const confirmBase = {
  open: true,
  onOpenChange: () => {},
  onConfirm: () => {},
  resourceType: "images",
  verb: VERBS.delete,
  targets: [{ id: "1", name: "img-a" }],
};

const formBase = {
  open: true,
  onOpenChange: () => {},
  onSubmit: () => {},
  verb: VERBS.create,
  resourceType: "networks",
  groups: [],
};

const viewBase = { open: true, onOpenChange: () => {}, resourceType: "flavors" };

describe("the confirm button's leading glyph", () => {
  it("renders a caller-supplied icon on the action tone", () => {
    render(
      <ConfirmDialog
        {...confirmBase}
        tone="action"
        confirmIcon={<svg data-testid="unprotect-icon" />}
      />,
    );
    const button = screen.getByRole("button", { name: "Delete" });
    expect(button.querySelector('[data-testid="unprotect-icon"]')).not.toBeNull();
  });

  it("keeps the automatic trash glyph on a destructive confirm when no icon is given", () => {
    const { baseElement } = render(<ConfirmDialog {...confirmBase} tone="destructive" />);
    const confirm = screen.getByRole("button", { name: /delete/i });
    expect(confirm.querySelector("svg")).not.toBeNull();
    expect(baseElement.querySelectorAll('[data-testid="unprotect-icon"]')).toHaveLength(0);
  });

  // The glyph follows the VERB, not the tone. Promoting a replica is genuinely
  // destructive — the old primary's unreplicated writes are lost — so it keeps
  // the danger commit and the alert lede, but nothing is deleted and a trash
  // can on a button reading "Promote" states the opposite of what it does.
  it("drops the trash glyph on a destructive confirm whose verb deletes nothing", () => {
    render(
      <ConfirmDialog
        {...confirmBase}
        tone="destructive"
        verb={VERBS.promote}
        resourceType="databases"
      />,
    );
    const confirm = screen.getByRole("button", { name: /promote/i });
    expect(confirm.querySelector("svg")).toBeNull();
  });

  it("keeps the trash glyph on the other verbs that END the resource", () => {
    for (const verb of [VERBS.forceDelete, VERBS.remove, VERBS.release]) {
      const { unmount } = render(
        <ConfirmDialog {...confirmBase} tone="destructive" verb={verb} />,
      );
      const confirm = screen.getByRole("button", {
        name: new RegExp(verb.base.replace(" ", "\\s"), "i"),
      });
      expect(confirm.querySelector("svg"), verb.base).not.toBeNull();
      unmount();
    }
  });

  it("lets the caller's icon win over the destructive default", () => {
    render(
      <ConfirmDialog
        {...confirmBase}
        tone="destructive"
        confirmIcon={<svg data-testid="caller-icon" />}
      />,
    );
    const icons = screen.getByRole("button", { name: /delete/i }).querySelectorAll("svg");
    expect(icons).toHaveLength(1);
    expect(icons[0].getAttribute("data-testid")).toBe("caller-icon");
  });
});

describe("focus restoration is forwarded, not invented", () => {
  // Real behaviour, no mocks: Radix fires onCloseAutoFocus when the content
  // unmounts. If the prop is not forwarded it is simply never called.
  //
  // The unmount is not same-tick. A dialog animates out (ui/dialog.tsx), so the
  // panel — and the FocusScope that fires this handler — survives until the
  // close animation resolves. Wait for the call itself rather than for some
  // fixed number of ticks, which is a race the moment the timing shifts.
  const expectForwarded = async (
    renderAt: (open: boolean) => React.ReactElement,
    callCount: () => number,
  ) => {
    const { rerender } = render(renderAt(true));
    rerender(renderAt(false));
    await waitFor(() => expect(callCount()).toBe(1));
  };

  it("DialogShell forwards onCloseAutoFocus", async () => {
    let called = 0;
    const at = (open: boolean) => (
      <DialogShell open={open} onOpenChange={() => {}} title="t" onCloseAutoFocus={() => (called += 1)}>
        body
      </DialogShell>
    );
    await expectForwarded(at, () => called);
    expect(called).toBe(1);
  });

  it("FormDialog, ViewDialog and ConfirmDialog inherit the forward", async () => {
    let form = 0;
    let view = 0;
    let confirm = 0;
    const formAt = (open: boolean) => (
      <FormDialog {...formBase} open={open} onCloseAutoFocus={() => (form += 1)} />
    );
    const viewAt = (open: boolean) => (
      <ViewDialog {...viewBase} open={open} onCloseAutoFocus={() => (view += 1)} />
    );
    const confirmAt = (open: boolean) => (
      <ConfirmDialog {...confirmBase} open={open} onCloseAutoFocus={() => (confirm += 1)} />
    );
    await expectForwarded(formAt, () => form);
    await expectForwarded(viewAt, () => view);
    await expectForwarded(confirmAt, () => confirm);
    expect([form, view, confirm]).toEqual([1, 1, 1]);
  });
});

describe("hatches that must stay closed", () => {
  it("no role dialog accepts className", () => {
    // Type-level, not behavioural: if any of these props is ever declared, the
    // directive becomes unused and `pnpm typecheck` fails with TS2578.
    const cases = [
      // @ts-expect-error — ConfirmDialog must not expose className
      <ConfirmDialog {...confirmBase} className="x" key="c" />,
      // @ts-expect-error — FormDialog must not expose className
      <FormDialog {...formBase} className="x" key="f" />,
      // @ts-expect-error — ViewDialog must not expose className
      <ViewDialog {...viewBase} className="x" key="v" />,
      // @ts-expect-error — DialogShell must not expose className
      <DialogShell open onOpenChange={() => {}} title="t" className="x" key="d" />,
    ];
    expect(cases).toHaveLength(4);
  });

  it("there is no width escape hatch — the size scale is the only knob", () => {
    const widths = [
      // @ts-expect-error — there is no `width` prop; use the size scale
      <FormDialog {...formBase} width={660} key="f" />,
      // @ts-expect-error — there is no `width` prop; use the size scale
      <ViewDialog {...viewBase} width={520} key="v" />,
      // @ts-expect-error — there is no `width` prop; use the size scale
      <DialogShell open onOpenChange={() => {}} title="t" width={440} key="d" />,
    ];
    expect(widths).toHaveLength(3);
  });

  it("the size scale is closed — sm/md/lg style names are not steps", () => {
    const offScale = [
      // @ts-expect-error — "lg" is not a step; the scale is compact | narrow | standard | wide
      <FormDialog {...formBase} size="lg" key="f" />,
      // @ts-expect-error — "huge" is not a step either
      <FormDialog {...formBase} size="huge" key="h" />,
    ];
    expect(offScale).toHaveLength(2);
  });

  it("no ROLE dialog accepts a free-form body — the body is a schema", () => {
    // ConfirmDialog's body is its named slots; FormDialog's is `groups`; ViewDialog's is
    // `rows` + `commands`. Only DialogShell — which no screen may mount —
    // takes children.
    const bodies = [
      // @ts-expect-error — ConfirmDialog has no children; use option/preflight/consequence
      <ConfirmDialog {...confirmBase} key="c">extra body</ConfirmDialog>,
      // @ts-expect-error — FormDialog has no children; use groups
      <FormDialog {...formBase} key="f">extra body</FormDialog>,
      // @ts-expect-error — ViewDialog has no children; use rows/commands
      <ViewDialog {...viewBase} key="v">extra body</ViewDialog>,
    ];
    expect(bodies).toHaveLength(3);
  });

  it("no screen may hand-write a title, a confirm label or the gate string", () => {
    const generated = [
      // @ts-expect-error — the title is generated from verb + resourceType + targets
      <ConfirmDialog {...confirmBase} title="Delete Image" key="t" />,
      // @ts-expect-error — the confirm label is generated; it carries the count when bulk
      <ConfirmDialog {...confirmBase} confirmLabel="Delete image" key="l" />,
      // @ts-expect-error — the gate string is derived from targets, never passed in
      <ConfirmDialog {...confirmBase} confirmField={{ expected: "DELETE" }} key="g" />,
      // @ts-expect-error — a bespoke lede is gone; facts it carried move to `consequence`
      <ConfirmDialog {...confirmBase} message={<span>bespoke</span>} key="m" />,
      // @ts-expect-error — the title is generated from verb + resourceType
      <FormDialog {...formBase} title="Create network" key="ft" />,
      // @ts-expect-error — the title is generated from verb + resourceType
      <ViewDialog {...viewBase} title="Flavor" key="vt" />,
    ];
    expect(generated).toHaveLength(6);
  });

  it("no screen may fill the footer with an arbitrary node", () => {
    const footers = [
      // @ts-expect-error — the blocker's footer-left is `secondary`, a named slot
      <ConfirmDialog {...confirmBase} footerAction={<button>Go</button>} key="c" />,
      // @ts-expect-error — ViewDialog's footer-left is `secondary`, a named slot
      <ViewDialog {...viewBase} footerActions={<button>Download</button>} key="v" />,
      // @ts-expect-error — FormDialog's footer-left is `secondary`, a named slot
      <FormDialog {...formBase} secondaryAction={{ label: "x", onClick: () => {} }} key="f" />,
    ];
    expect(footers).toHaveLength(3);
  });
});
