/**
 * EditFloatingIpDialog.test.tsx — pins the floating-IP address row.
 *
 * The address is the subject of the form, so it renders FIRST, as the value
 * itself plus the copy affordance every address in this console carries — and
 * as nothing else. It is not a readonly identity CARD (a panel with the
 * shield-check entity glyph beside the address): a card announces the
 * resource a form is about to act on, and it would out-measure what it
 * carries here — one short address, above two fields, in a dialog whose title
 * already says Floating IP.
 *
 * What this pins is therefore as much about what is ABSENT as what is there:
 * no card, no entity glyph. The row IS labelled — "IP", like Description and
 * QoS policy beside it: every other row in the dialog names itself, and an
 * unlabelled one would read as a stray value floating above the form. Its label carries no
 * `htmlFor`, because the row holds no labelable control. The copy button keeps the noun in its
 * accessible name ("Copy floating IP"), because a bare address is the least self-describing
 * thing a screen-reader user can land on.
 */

import { describe, it, expect, afterEach } from "vitest";
import { render, screen, cleanup, within } from "@testing-library/react";

import { EditFloatingIpDialog } from "./EditFloatingIpDialog";
import { SHIELD_CHECK_PATH } from "@/components/icons";

afterEach(cleanup);

function renderDialog(qosExt = false) {
  return render(
    <EditFloatingIpDialog
      open
      onClose={() => {}}
      fip={{ id: "fip-1", ip: "203.0.113.10", description: "", qos: "" }}
      qosPolicies={[]}
      qosExt={qosExt}
      onSave={() => {}}
    />,
  );
}

describe("EditFloatingIpDialog — the address row", () => {
  it("renders the address with its copy affordance", () => {
    renderDialog();
    const dialog = screen.getByRole("dialog");

    expect(within(dialog).getByText("203.0.113.10")).toBeInTheDocument();
    expect(
      within(dialog).getByRole("button", { name: "Copy floating IP" }),
    ).toBeInTheDocument();
  });

  it("draws no identity card and no entity glyph around it", () => {
    renderDialog();
    const dialog = screen.getByRole("dialog");

    // The readonly group's own panel — the identity card, which this row is not.
    expect(dialog.querySelector('[class*="readonly"]')).toBeNull();

    const paths = Array.from(dialog.querySelectorAll("path")).map((p) => p.getAttribute("d"));
    for (const d of SHIELD_CHECK_PATH) {
      expect(paths).not.toContain(d);
    }
  });

  it("names the row 'IP', like every other row in the dialog", () => {
    renderDialog(true);
    const dialog = screen.getByRole("dialog");

    const labels = Array.from(dialog.querySelectorAll("label")).map((l) =>
      l.textContent?.trim(),
    );
    expect(labels).toContain("IP");
    // Beside its two siblings, which keep theirs.
    expect(labels).toContain("Description");
    expect(labels).toContain("QoS policy");
  });

  it("leaves that label unassociated — the row holds no labelable control", () => {
    renderDialog();
    const dialog = screen.getByRole("dialog");

    const ipLabel = Array.from(dialog.querySelectorAll("label")).find(
      (l) => l.textContent?.trim() === "IP",
    );
    // A dangling `for` would point at nothing: ValueAddress is a span plus a
    // copy button, not an input.
    expect(ipLabel?.getAttribute("for")).toBeNull();
  });

  it("renders the address before the fields it is the subject of", () => {
    renderDialog();
    const dialog = screen.getByRole("dialog");
    const body = dialog.textContent ?? "";
    expect(body.indexOf("203.0.113.10")).toBeLessThan(body.indexOf("Description"));
  });
});
