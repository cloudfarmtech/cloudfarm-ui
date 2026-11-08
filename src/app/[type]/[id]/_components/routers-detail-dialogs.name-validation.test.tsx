/**
 * routers-detail-dialogs.name-validation.test.tsx — Edit router's Name field composes the shared
 * `requiredError` from field-rules.ts, so the message has no trailing period and matches every
 * other required-field message in the product.
 */

import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";

import { EditRouterDialog } from "./routers-detail-dialogs";
import type { RouterDetailView } from "./routers-detail-view";

function view(): RouterDetailView {
  return {
    id: "r-1",
    uid: "r-1-uuid",
    name: "prod-router",
    status: "ACTIVE",
    adminStateUp: true,
    created: "2025-01-15T09:30:00",
    updated: "2025-01-16T10:45:00",
    revision: 7,
    az: "fra1-a",
    description: "Primary L3 router.",
    tags: [],
    gateway: null,
    interfaces: [],
    routes: [],
    floatingIps: [],
    project: { name: "proj", id: "p" },
    adminAttrs: { distributed: false, ha: false, flavor: "" },
  };
}

describe("EditRouterDialog — Name", () => {
  it("shows the shared required-field message, with no trailing period", async () => {
    const user = userEvent.setup();
    render(<EditRouterDialog view={view()} open onClose={() => {}} onSubmit={() => {}} />);

    await user.clear(screen.getByLabelText(/^Name/));

    expect(screen.getByText("Name is required")).toBeInTheDocument();
    expect(screen.queryByText("Name is required.")).not.toBeInTheDocument();
  });
});
