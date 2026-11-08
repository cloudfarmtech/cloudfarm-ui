import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { TlsVersionField } from "./TlsCertificateFields";

/**
 * The contract every consumer inherits, asserted once here rather than in each
 * of the three screens that compose the field (CONTRIBUTING.md, "Verification":
 * one pattern contract test, not one per consumer).
 */
describe("TlsVersionField", () => {
  it("offers only the two versions this balancer serves", () => {
    render(<TlsVersionField value={["TLSv1.2", "TLSv1.3"]} onChange={() => {}} />);
    expect(screen.getByRole("checkbox", { name: "TLSv1.2" })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: "TLSv1.3" })).toBeChecked();
    for (const v of ["SSLv3", "TLSv1", "TLSv1.1"]) {
      expect(screen.queryByRole("checkbox", { name: v })).not.toBeInTheDocument();
    }
    // No opt-in reveals them.
    expect(screen.queryByRole("button", { name: /show obsolete versions/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("group", { name: "Obsolete TLS versions" })).not.toBeInTheDocument();
  });

  // A resource created outside this form (from the CLI, say) can carry a
  // setting that is live on the balancer. Hiding it would leave the operator unable to
  // see or clear the reason their listener answers nothing.
  it("draws an obsolete version already in effect, and says the balancer will not serve it", () => {
    render(<TlsVersionField value={["TLSv1.1", "TLSv1.2"]} onChange={() => {}} />);
    expect(screen.getByRole("checkbox", { name: "TLSv1.1" })).toBeChecked();
    expect(screen.getByRole("group", { name: "Obsolete TLS versions" })).toBeInTheDocument();
    expect(
      screen.getByText(
        "This balancer does not serve these versions; once cleared they can’t be added back.",
      ),
    ).toBeInTheDocument();
    // Only the one in effect — the other two were never chosen and stay away.
    expect(screen.queryByRole("checkbox", { name: "SSLv3" })).not.toBeInTheDocument();
    expect(screen.queryByRole("checkbox", { name: "TLSv1" })).not.toBeInTheDocument();
  });

  it("clearing an obsolete version removes it from the value", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<TlsVersionField value={["SSLv3", "TLSv1.2"]} onChange={onChange} />);
    await user.click(screen.getByRole("checkbox", { name: "SSLv3" }));
    expect(onChange).toHaveBeenCalledWith(["TLSv1.2"]);
  });
});
