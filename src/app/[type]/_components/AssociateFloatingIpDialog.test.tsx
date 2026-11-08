/**
 * AssociateFloatingIpDialog.test.tsx — pins the floating-IP row and the dialog
 * width.
 *
 * The address is a LABELLED FIELD, not an identity card: "IP Address", then the
 * address on the locked field surface, in the same single column as Attach by and
 * the target picker. A card for one value would make the IP read as a different
 * kind of thing from the target it is about to be bound to.
 *
 * The width mechanism: a dialog's width is a ROLE property owned by
 * DialogShell's size classes (compact 440 / standard 520 / wide 660), not the
 * `DIALOG_MAX_W` Tailwind utilities. This dialog is explicitly `standard`.
 *
 * The dialog is fully prop-driven (no data hooks), so it renders offline; the
 * FormDialog body mounts in a Radix portal on document.body.
 */

import { describe, it, expect, afterEach } from "vitest";
import { render, screen, cleanup, within } from "@testing-library/react";

import { AssociateFloatingIpDialog } from "./AssociateFloatingIpDialog";
import { ETHERNET_PORT_PATH } from "@/components/icons";
import shellStyles from "@/components/patterns/DialogShell.module.css";

afterEach(cleanup);

function renderDialog() {
  return render(
    <AssociateFloatingIpDialog
      open
      onClose={() => {}}
      fipAddress="203.0.113.10"
      instances={[]}
      ports={[]}
    />,
  );
}

describe("AssociateFloatingIpDialog — the address row", () => {
  it("labels the address 'IP Address' and shows it as a field, not an identity card", () => {
    renderDialog();

    const dialog = screen.getByRole("dialog");
    const label = within(dialog).getByText("IP Address");
    expect(label).toBeInTheDocument();
    expect(within(dialog).getByText("203.0.113.10")).toBeInTheDocument();
    // The label and the value are one field row, in the same column as the
    // form's own fields.
    expect(label.tagName).toBe("LABEL");
    // The address renders through the ValueCell `ip` kind, which is copyable on
    // every screen; the field keeps that.
    expect(
      within(dialog).getByRole("button", { name: "Copy 203.0.113.10" }),
    ).toBeInTheDocument();
  });

  it("names what is being attached when the address is not allocated yet", () => {
    render(
      <AssociateFloatingIpDialog open onClose={() => {}} fipAddress="new" instances={[]} ports={[]} />,
    );
    expect(within(screen.getByRole("dialog")).getByText("new address")).toBeInTheDocument();
  });

  /*
   * One glyph per concept: the Port option draws the console's ethernet-port
   * glyph, the same port glyph every other screen uses.
   */
  it("draws the console's port glyph on the Port option", () => {
    renderDialog();
    const paths = Array.from(screen.getByRole("dialog").querySelectorAll("path")).map((p) =>
      p.getAttribute("d"),
    );
    for (const d of ETHERNET_PORT_PATH) {
      expect(paths).toContain(d);
    }
  });

  // Associate is `standard` (520), not `wide` (660): this single-column mode toggle +
  // target picker does not need the full form-default width. Width comes from
  // DialogShell's role class, never from an inline style or a Tailwind max-w utility
  // chosen per screen.
  it("takes its 520px width from the DialogShell `standard` role class", () => {
    renderDialog();
    const dialog = screen.getByRole("dialog");
    expect(dialog.style.maxWidth).toBe("");
    expect(shellStyles.standard).toBeTruthy();
    expect(dialog.className).toContain(shellStyles.standard);
  });
});
