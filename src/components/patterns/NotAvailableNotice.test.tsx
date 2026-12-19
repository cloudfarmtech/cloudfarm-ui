import { render, screen } from "@testing-library/react";
import { describe, it, expect } from "vitest";

import { NotAvailableNotice } from "./NotAvailableNotice";

describe("NotAvailableNotice", () => {
  it("owns the page title as the h1", () => {
    render(<NotAvailableNotice title="Not available yet" message="nothing here" />);
    const h1 = screen.getByRole("heading", { level: 1 });
    expect(h1).toHaveTextContent("Not available yet");
  });

  it("renders the caller's message and invents no other copy", () => {
    const { container } = render(
      <NotAvailableNotice title="Not available yet" message="The “keypairs” create form isn’t available yet." />,
    );
    expect(screen.getByText("The “keypairs” create form isn’t available yet.")).toBeInTheDocument();
    expect(container.textContent).toBe("Not available yetThe “keypairs” create form isn’t available yet.");
  });
});

describe("NotAvailableNotice — action", () => {
  it("renders the caller's action under the message", () => {
    render(<NotAvailableNotice title="Page not found" message="nothing" action={<button type="button">Go to Overview</button>} />);
    expect(screen.getByRole("button", { name: "Go to Overview" })).toBeInTheDocument();
  });
});
