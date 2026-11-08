import { render } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";

import { ActionBar } from "./server-detail-actions";
import { emptyView } from "./server-detail-view";

/**
 * Unshelve must draw the SAME mark as Shelve, never Camera (the
 * Volume-Snapshot entity glyph) or a third mark. A name-level check would
 * pass on a `status === "shelved" ? "camera" : "shelve"` selector too — only
 * the rendered path geometry proves which mark actually painted.
 */
const noop = () => {};

function renderBar(status: "shelved" | "off") {
  return render(
    <ActionBar
      view={{ ...emptyView("srv-1"), status }}
      actionsMode="live"
      session={{ projectId: "proj-1", isAdmin: true }}
      onAction={noop}
      onConfirm={noop}
      onDialog={noop}
      onEditTags={noop}
      onConsole={noop}
    />,
  );
}

async function shelveMenuItemPath(status: "shelved" | "off") {
  const user = userEvent.setup();
  const view = renderBar(status);
  await user.click(view.getByText("More"));
  const item = await view.findByText(status === "shelved" ? "Unshelve" : "Shelve");
  const row = item.closest('[role="menuitem"]');
  expect(row).not.toBeNull();
  const svg = row!.querySelector("svg");
  expect(svg).not.toBeNull();
  const paths = Array.from(svg!.querySelectorAll("path")).map((p) => p.getAttribute("d"));
  view.unmount();
  return paths;
}

const OPEN_RACK = [
  "M3 4v16",
  "M3 8h16a2 2 0 0 1 2 2v3",
  "M3 20h16a2 2 0 0 0 2-2v-3",
  "M17 8v12",
];

describe("Unshelve action glyph", () => {
  it("Unshelve (status shelved) draws the open-rack mark, not Camera", async () => {
    expect(await shelveMenuItemPath("shelved")).toEqual(OPEN_RACK);
  });

  it("Shelve (status off) draws the same open-rack mark", async () => {
    expect(await shelveMenuItemPath("off")).toEqual(OPEN_RACK);
  });
});
