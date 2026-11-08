import { render } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { MembersCell } from "./server-group-cells";

/**
 * Members is the one cell whose affordance depends on the COUNT: "go to the
 * member" only names a destination when there is exactly one. The three
 * readings are the contract.
 */
describe("MembersCell — reaching a group's instances", () => {
  const SERVERS = { "srv-1": "web-01", "srv-2": "web-02" };

  it("renders nothing operable when the group is empty", () => {
    const { container, queryByRole } = render(
      <MembersCell members={[]} servers={SERVERS} onView={() => {}} />,
    );
    expect(container.textContent).toBe("No instances");
    expect(queryByRole("link")).toBeNull();
    expect(queryByRole("button")).toBeNull();
  });

  it("links a single member straight to its instance, by name", () => {
    const { getByRole } = render(
      <MembersCell members={["srv-1"]} servers={SERVERS} onView={() => {}} />,
    );
    expect(getByRole("link", { name: "web-01" })).toHaveAttribute("href", "/servers/srv-1");
  });

  it("falls back to the member's SHORT id when the name-join missed", () => {
    const id = "6f1c2a4e-12ab-4c3d-9e10-aa01bb02cc03";
    const { getByRole } = render(<MembersCell members={[id]} servers={{}} onView={() => {}} />);
    expect(getByRole("link", { name: "6f1c2a4e" })).toHaveAttribute("href", `/servers/${id}`);
  });

  it("opens the View dialog for several members — the one surface that names them all", async () => {
    const onView = vi.fn();
    const { getByRole } = render(
      <MembersCell members={["srv-1", "srv-2"]} servers={SERVERS} onView={onView} />,
    );
    const button = getByRole("button", { name: "2 instances" });
    await userEvent.click(button);
    expect(onView).toHaveBeenCalledTimes(1);
  });

  it("stays plain text when no opener was wired (the static config default)", () => {
    const { container, queryByRole } = render(
      <MembersCell members={["srv-1", "srv-2"]} servers={SERVERS} />,
    );
    expect(container.textContent).toBe("2 instances");
    expect(queryByRole("button")).toBeNull();
  });
});
