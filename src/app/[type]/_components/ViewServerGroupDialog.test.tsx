/**
 * ViewServerGroupDialog.test.tsx — pins the Members row: resolved names join
 * with ", " as plain text outside the anchors, each name is a real
 * `/servers/{id}` link, an unresolved member falls back to its raw UUID as
 * the link text (never a fabricated name), and an empty group renders the
 * friendly empty copy with no anchors at all.
 */

import { describe, it, expect, afterEach } from "vitest";
import { render, screen, cleanup, within } from "@testing-library/react";

import { ViewServerGroupDialog } from "./ViewServerGroupDialog";
import type { ServerGroupRow } from "./server-group-config";

afterEach(cleanup);

const RESOLVED_UUID = "6f1c2a4e-12ab-4c3d-9e10-aa01bb02cc03";
const UNRESOLVED_UUID = "11223344-aaaa-4bbb-8ccc-557788990011";

const group: ServerGroupRow = {
  id: "sg-7f3a",
  name: "web-frontend",
  policy: "anti-affinity",
  max: 1,
  project: "proj-a-0001",
  user: "user.one",
  members: [RESOLVED_UUID, UNRESOLVED_UUID],
};

const servers: Record<string, string> = {
  [RESOLVED_UUID]: "web-01",
};

describe("ViewServerGroupDialog — Members row", () => {
  it("renders a resolved member as a link by its joined name, targeting /servers/{id}", () => {
    render(<ViewServerGroupDialog open onClose={() => {}} group={group} servers={servers} />);
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByRole("link", { name: "web-01" })).toHaveAttribute(
      "href",
      `/servers/${RESOLVED_UUID}`,
    );
  });

  it("falls back to the raw UUID as the link text on a join miss — never a fabricated name", () => {
    render(<ViewServerGroupDialog open onClose={() => {}} group={group} servers={servers} />);
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByRole("link", { name: UNRESOLVED_UUID })).toHaveAttribute(
      "href",
      `/servers/${UNRESOLVED_UUID}`,
    );
  });

  it("joins member names with ', ' as plain text outside the anchors", () => {
    render(<ViewServerGroupDialog open onClose={() => {}} group={group} servers={servers} />);
    const dialog = screen.getByRole("dialog");
    const label = within(dialog).getByText("Members");
    const row = label.closest("div");
    expect(row?.textContent?.replace("Members", "")).toBe(`web-01, ${UNRESOLVED_UUID}`);
  });

  it("renders the friendly empty copy and no links for a group with no members", () => {
    render(
      <ViewServerGroupDialog
        open
        onClose={() => {}}
        group={{ ...group, members: [] }}
        servers={servers}
      />,
    );
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByText("No instances in this group yet.")).toBeInTheDocument();
    expect(within(dialog).queryAllByRole("link")).toHaveLength(0);
  });
});
