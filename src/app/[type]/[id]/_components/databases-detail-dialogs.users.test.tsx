/**
 * AddUserDialog — the dialog that carries a user's whole configuration.
 *
 * There is no edit-user surface, so everything a Trove user needs has
 * to be settable here or it is unsettable: the password, which nothing can
 * read back once the user exists, and the grants, which `POST /users` accepts
 * in the create body.
 *
 * The validation is deliberately the create form's — required, MySQL's
 * 32-character user column, Trove's own host pattern, and an
 * 8-character password minimum. No identifier regex on the name: Trove accepts
 * names a stricter client rule would refuse, and `databases-create-form.ts`
 * already rules that a client rule stricter than the backend is a defect, not
 * a safeguard.
 */

import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { describe, expect, it, vi } from "vitest";

import { AddUserDialog } from "./databases-detail-dialogs";

vi.mock("@/hooks/use-overview", () => ({ useScope: () => ({ projectId: "p1", region: "r1" }) }));
vi.mock("@/lib/openstack/trove", () => ({
  listConfigurations: async () => ({ configurations: [] }),
  listAssociatedFlavors: async () => ({ flavors: [] }),
}));

function renderDialog(onSubmit = vi.fn(), databases = ["appdb", "analytics"]) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <AddUserDialog availableDatabases={databases} open onClose={vi.fn()} onSubmit={onSubmit} />
    </QueryClientProvider>,
  );
  return onSubmit;
}

const submitButton = () => screen.getByRole("button", { name: "Add" });

describe("AddUserDialog", () => {
  it("refuses to submit until a name and a password are both present", async () => {
    const user = userEvent.setup();
    renderDialog();
    expect(submitButton()).toBeDisabled();

    await user.type(screen.getByLabelText(/^Name/), "app_rw");
    expect(submitButton()).toBeDisabled(); // password still missing

    await user.type(screen.getByLabelText(/^Password/), "hunter2000");
    expect(submitButton()).toBeEnabled();
  });

  it("refuses a password under 8 characters — the minimum, no composition rules", async () => {
    const user = userEvent.setup();
    renderDialog();
    await user.type(screen.getByLabelText(/^Name/), "app_rw");
    await user.type(screen.getByLabelText(/^Password/), "short");
    expect(submitButton()).toBeDisabled();
    // Rendered twice by design: on the field, and as the submit's reason.
    expect(screen.getAllByText("Password must be at least 8 characters").length).toBeGreaterThan(0);
  });

  it("caps the name at MySQL's 32-character user column", async () => {
    const user = userEvent.setup();
    renderDialog();
    // Pasted, not typed: this asserts a LENGTH rule, and `user.type` would pay
    // a full key sequence per character over a controlled field.
    await user.click(screen.getByLabelText(/^Name/));
    await user.paste("u".repeat(33));
    await user.type(screen.getByLabelText(/^Password/), "hunter2000");
    expect(submitButton()).toBeDisabled();
    expect(screen.getAllByText(/User must be 32 characters or fewer/).length).toBeGreaterThan(0);
  });

  it("accepts a name a stricter identifier rule would refuse — Trove does", async () => {
    const user = userEvent.setup();
    const onSubmit = renderDialog();
    await user.type(screen.getByLabelText(/^Name/), "vt-user.1");
    await user.type(screen.getByLabelText(/^Password/), "hunter2000");
    expect(submitButton()).toBeEnabled();
    await user.click(submitButton());
    expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ name: "vt-user.1" }));
  });

  it("checks a typed host against Trove's pattern but treats blank as %", async () => {
    const user = userEvent.setup();
    const onSubmit = renderDialog();
    await user.type(screen.getByLabelText(/^Name/), "app_rw");
    await user.type(screen.getByLabelText(/^Password/), "hunter2000");

    await user.type(screen.getByLabelText(/Allowed host/), "not a host!!");
    expect(submitButton()).toBeDisabled();

    await user.clear(screen.getByLabelText(/Allowed host/));
    expect(submitButton()).toBeEnabled();
    await user.click(submitButton());
    expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ host: "" }));
  });

  it("offers generation inside the password field, not as a button beside it", async () => {
    const user = userEvent.setup();
    renderDialog();
    expect(screen.queryByRole("button", { name: "Generate" })).not.toBeInTheDocument();
    const generate = screen.getByRole("button", { name: "Generate a password" });
    const password = screen.getByLabelText(/^Password/) as HTMLInputElement;
    expect(password.value).toBe("");
    await user.click(generate);
    expect(password.value.length).toBeGreaterThanOrEqual(16);
  });

  it("shows the generated password rather than hiding it, because nothing can read it back", async () => {
    const user = userEvent.setup();
    renderDialog();
    // The control sits INSIDE the field as an icon, so its accessible name is
    // what identifies it, not a visible word.
    await user.click(screen.getByRole("button", { name: "Generate a password" }));
    const password = screen.getByLabelText(/^Password/) as HTMLInputElement;
    expect(password.value.length).toBeGreaterThanOrEqual(16);
    expect(password).toHaveAttribute("type", "text");
  });

  it("carries the granted databases in the create submit — the only place they can be set", async () => {
    const user = userEvent.setup();
    const onSubmit = renderDialog();
    await user.type(screen.getByLabelText(/^Name/), "app_rw");
    await user.type(screen.getByLabelText(/^Password/), "hunter2000");
    await user.click(screen.getByRole("button", { name: "appdb" }));
    await user.click(submitButton());

    expect(onSubmit).toHaveBeenCalledWith({
      name: "app_rw",
      host: "",
      password: "hunter2000",
      databases: ["appdb"],
    });
  });
});
