/**
 * AddUserDialog, EditUserDialog and ManageAccessDialog — the dialogs that
 * configure a database user.
 *
 * Add carries a user's whole configuration at birth: the password, which
 * nothing can read back once the user exists, and the grants, which
 * `POST /users` accepts in the create body. Edit changes an existing user's
 * name, host or password; Manage access changes its grants.
 *
 * The validation is deliberately the create form's — required, MySQL's
 * engine's user name limit, Trove's own host pattern, and an
 * 8-character password minimum. No identifier regex on the name: Trove accepts
 * names a stricter client rule would refuse, and `databases-create-form.ts`
 * already rules that a client rule stricter than the backend is a defect, not
 * a safeguard.
 */

import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { describe, expect, it, vi } from "vitest";

import { AddSchemaDialog, AddUserDialog, EditUserDialog, ManageAccessDialog } from "./databases-detail-dialogs";

const { listUserAccess } = vi.hoisted(() => ({ listUserAccess: vi.fn() }));
vi.mock("@/hooks/use-overview", () => ({ useScope: () => ({ projectId: "p1", region: "r1" }) }));
vi.mock("@/lib/openstack/trove", () => ({
  listConfigurations: async () => ({ configurations: [] }),
  listAssociatedFlavors: async () => ({ flavors: [] }),
  listUserAccess,
}));

function renderDialog(onSubmit = vi.fn(), databases = ["appdb", "analytics"], datastoreType = "MariaDB") {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <AddUserDialog datastoreType={datastoreType} availableDatabases={databases} open onClose={vi.fn()} onSubmit={onSubmit} />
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

  it("caps the name at the engine's limit — 16 on MariaDB", async () => {
    const user = userEvent.setup();
    renderDialog();
    // Pasted, not typed: this asserts a LENGTH rule, and `user.type` would pay
    // a full key sequence per character over a controlled field.
    await user.click(screen.getByLabelText(/^Name/));
    await user.paste("u".repeat(17));
    await user.type(screen.getByLabelText(/^Password/), "hunter2000");
    expect(submitButton()).toBeDisabled();
    expect(screen.getAllByText(/User must be 16 characters or fewer/).length).toBeGreaterThan(0);
  });

  it("accepts a 17-character name on PostgreSQL and refuses 64", async () => {
    const user = userEvent.setup();
    renderDialog(vi.fn(), ["appdb"], "PostgreSQL");
    await user.click(screen.getByLabelText(/^Name/));
    await user.paste("u".repeat(17));
    await user.type(screen.getByLabelText(/^Password/), "hunter2000");
    expect(submitButton()).toBeEnabled();
    await user.clear(screen.getByLabelText(/^Name/));
    await user.paste("u".repeat(64));
    expect(submitButton()).toBeDisabled();
    expect(screen.getAllByText(/User must be 63 characters or fewer/).length).toBeGreaterThan(0);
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

  it("carries the granted databases in the create submit", async () => {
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

describe("constraint hints", () => {
  it("states the user name limit and the host form on Add user", () => {
    renderDialog();
    expect(screen.getByLabelText(/^Name/)).toHaveAccessibleDescription("16 characters or fewer.");
    expect(screen.getByLabelText("Allowed host")).toHaveAccessibleDescription(
      "Use % for any host. Otherwise letters, digits and _ . ( ), with % only at the start or end.",
    );
  });

  it("states 63 on a PostgreSQL user name", () => {
    renderDialog(vi.fn(), ["appdb"], "PostgreSQL");
    expect(screen.getByLabelText(/^Name/)).toHaveAccessibleDescription("63 characters or fewer.");
  });

  it("states the same on Edit user", () => {
    render(
      <EditUserDialog
        user={{ name: "reporting_ro", host: "10.20.%" }}
        datastoreType="MySQL"
        open
        pending={false}
        onClose={vi.fn()}
        onSubmit={vi.fn()}
      />,
    );
    expect(screen.getByLabelText(/^Name/)).toHaveAccessibleDescription("16 characters or fewer.");
    expect(screen.getByLabelText("Allowed host")).toHaveAccessibleDescription(
      "Use % for any host. Otherwise letters, digits and _ . ( ), with % only at the start or end.",
    );
  });

  it("states the schema name limit for the engine on Add database", () => {
    const { unmount } = render(
      <AddSchemaDialog datastoreType="MariaDB" open onClose={vi.fn()} onSubmit={vi.fn()} />,
    );
    expect(screen.getByLabelText(/^Name/)).toHaveAccessibleDescription("64 characters or fewer.");
    unmount();
    render(<AddSchemaDialog datastoreType="PostgreSQL" open onClose={vi.fn()} onSubmit={vi.fn()} />);
    expect(screen.getByLabelText(/^Name/)).toHaveAccessibleDescription("63 characters or fewer.");
  });
});

describe("AddSchemaDialog — name limit", () => {
  const add = () => screen.getByRole("button", { name: "Add" });

  it.each([
    ["MariaDB", 64],
    ["PostgreSQL", 63],
  ])("%s: accepts %i characters and refuses one more, with the same limit the hint states", async (datastoreType, max) => {
    const user = userEvent.setup();
    const onSubmit = vi.fn();
    render(<AddSchemaDialog datastoreType={datastoreType} open onClose={vi.fn()} onSubmit={onSubmit} />);
    const name = screen.getByLabelText(/^Name/);
    await user.click(name);
    await user.paste("s".repeat(max));
    expect(add()).toBeEnabled();
    await user.clear(name);
    await user.paste("s".repeat(max + 1));
    expect(add()).toBeDisabled();
    expect(screen.getAllByText(`Database must be ${max} characters or fewer`).length).toBeGreaterThan(0);
    expect(name).toHaveAccessibleDescription(`${max} characters or fewer.`);
  });
});

describe("EditUserDialog", () => {
  const reporting = { name: "reporting_ro", host: "10.20.%" };

  function renderEdit(over: Partial<React.ComponentProps<typeof EditUserDialog>> = {}) {
    const onSubmit = vi.fn();
    render(
      <EditUserDialog
        user={reporting}
        datastoreType="MariaDB"
        open
        pending={false}
        onClose={vi.fn()}
        onSubmit={onSubmit}
        {...over}
      />,
    );
    return onSubmit;
  }
  const save = () => screen.getByRole("button", { name: "Save" });

  it("prefills name and host and leaves password blank", () => {
    renderEdit();
    expect(screen.getByLabelText(/^Name/)).toHaveValue("reporting_ro");
    expect(screen.getByLabelText(/Allowed host/)).toHaveValue("10.20.%");
    expect(screen.getByLabelText(/^New password/)).toHaveValue("");
    expect(screen.getByRole("button", { name: "Generate a password" })).toBeInTheDocument();
  });

  it("Save is disabled with a reason until something changes", async () => {
    const user = userEvent.setup();
    const onSubmit = renderEdit();
    expect(save()).toBeDisabled();
    expect(save()).toHaveAttribute("title", "Change the name, host or password");

    await user.type(screen.getByLabelText(/^New password/), "hunter2000");
    expect(save()).toBeEnabled();
    await user.click(save());
    expect(onSubmit).toHaveBeenCalledWith({ password: "hunter2000" });
  });

  it("an unchanged over-limit name does not trip the cap, and renaming it binds the cap", async () => {
    const user = userEvent.setup();
    const long = "p".repeat(20);
    const onSubmit = renderEdit({ user: { name: long, host: "%" }, datastoreType: "MariaDB" });
    await user.type(screen.getByLabelText(/^New password/), "hunter2000");
    expect(save()).toBeEnabled();
    expect(screen.queryByText(/User must be/, { selector: "[role=alert]" })).not.toBeInTheDocument();
    await user.click(save());
    expect(onSubmit).toHaveBeenCalledWith({ password: "hunter2000" });

    // Changing it binds the cap again.
    await user.type(screen.getByLabelText(/^Name/), "x");
    expect(save()).toBeDisabled();
    expect(screen.getAllByText(/User must be 16 characters or fewer/).length).toBeGreaterThan(0);
  });

  it("refuses a 17-character rename on MySQL and accepts it on PostgreSQL", async () => {
    const user = userEvent.setup();
    const { unmount } = render(
      <EditUserDialog user={{ name: "app", host: "%" }} datastoreType="MySQL" open pending={false} onClose={vi.fn()} onSubmit={vi.fn()} />,
    );
    await user.clear(screen.getByLabelText(/^Name/));
    await user.paste("u".repeat(17));
    expect(save()).toBeDisabled();
    unmount();
    render(
      <EditUserDialog user={{ name: "app", host: "%" }} datastoreType="PostgreSQL" open pending={false} onClose={vi.fn()} onSubmit={vi.fn()} />,
    );
    await user.clear(screen.getByLabelText(/^Name/));
    await user.paste("u".repeat(17));
    expect(save()).toBeEnabled();
  });

  it("Allowed host is absent on PostgreSQL", () => {
    renderEdit({ datastoreType: "PostgreSQL" });
    expect(screen.queryByLabelText(/Allowed host/)).not.toBeInTheDocument();
  });

  it("renaming shows the reconnect warning", async () => {
    const user = userEvent.setup();
    renderEdit();
    expect(screen.queryByText(/must switch to the new name or host/)).not.toBeInTheDocument();
    await user.type(screen.getByLabelText(/^Name/), "2");
    expect(
      screen.getByText("Applications connecting as reporting_ro@10.20.% must switch to the new name or host. Grants move with the user."),
    ).toBeInTheDocument();
  });

  it("a new password alone shows no reconnect warning and must be 8 characters", async () => {
    const user = userEvent.setup();
    renderEdit();
    await user.type(screen.getByLabelText(/^New password/), "short");
    expect(screen.queryByText(/must switch to the new name or host/)).not.toBeInTheDocument();
    expect(save()).toBeDisabled();
    expect(screen.getAllByText("Password must be at least 8 characters").length).toBeGreaterThan(0);
  });

  it("sends only what changed", async () => {
    const user = userEvent.setup();
    const onSubmit = renderEdit();
    await user.clear(screen.getByLabelText(/Allowed host/));
    await user.type(screen.getByLabelText(/Allowed host/), "10.30.%");
    await user.click(save());
    expect(onSubmit).toHaveBeenCalledWith({ host: "10.30.%" });
  });

  it("stays open and disabled while the write is pending", () => {
    renderEdit({ pending: true });
    expect(save()).toBeDisabled();
  });
});

describe("ManageAccessDialog", () => {
  const user = { name: "reporting_ro", host: "10.20.%" };

  function renderAccess(over: Partial<React.ComponentProps<typeof ManageAccessDialog>> = {}) {
    const onSubmit = vi.fn();
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <ManageAccessDialog
          instanceId="db-1"
          user={user}
          availableDatabases={["app_prod", "app_reporting", "sessions"]}
          datastoreType="MariaDB"
          open
          pending={false}
          onClose={vi.fn()}
          onSubmit={onSubmit}
          {...over}
        />
      </QueryClientProvider>,
    );
    return onSubmit;
  }
  const save = () => screen.getByRole("button", { name: "Save" });

  it("Manage access seeds Granted from the access read and keeps a grant outside the list", async () => {
    listUserAccess.mockResolvedValue({ databases: [{ name: "app_reporting" }, { name: "legacy" }] });
    renderAccess();
    expect(save()).toBeDisabled(); // not until the read lands

    // `legacy` is not among the instance's databases, yet it is shown granted.
    const granted = await screen.findByRole("button", { name: "legacy" });
    expect(granted).toBeInTheDocument();
    expect(listUserAccess).toHaveBeenCalledWith("db-1", "reporting_ro", "10.20.%");
    expect(screen.getByRole("button", { name: "app_prod" })).toBeInTheDocument();
    expect(save()).toBeDisabled(); // empty diff
  });

  it("grants and revokes by moving cards, and submits the difference", async () => {
    const u = userEvent.setup();
    listUserAccess.mockResolvedValue({ databases: [{ name: "app_reporting" }] });
    const onSubmit = renderAccess();
    await screen.findByRole("button", { name: "app_reporting" });

    await u.click(screen.getByRole("button", { name: "app_prod" }));
    await u.click(screen.getByRole("button", { name: "app_reporting" }));
    expect(save()).toBeEnabled();
    await u.click(save());
    expect(onSubmit).toHaveBeenCalledWith({ grant: ["app_prod"], revoke: ["app_reporting"] });
  });

  it("warns on PostgreSQL only while a revoke is pending", async () => {
    const u = userEvent.setup();
    listUserAccess.mockResolvedValue({ databases: [{ name: "app_reporting" }] });
    renderAccess({ datastoreType: "PostgreSQL" });
    await screen.findByRole("button", { name: "app_reporting" });
    const note = "On PostgreSQL, removing a database also removes the default connect access other users have to it.";
    expect(screen.queryByText(note)).not.toBeInTheDocument();
    await u.click(screen.getByRole("button", { name: "app_reporting" }));
    expect(screen.getByText(note)).toBeInTheDocument();
  });

  it("the access read's error state offers Retry", async () => {
    const u = userEvent.setup();
    listUserAccess.mockRejectedValueOnce(new Error("422"));
    renderAccess();
    const dialog = await screen.findByRole("dialog");
    const retry = await within(dialog).findByRole("button", { name: "Retry" });
    expect(save()).toBeDisabled();

    listUserAccess.mockResolvedValue({ databases: [{ name: "sessions" }] });
    await u.click(retry);
    expect(await screen.findByRole("button", { name: "sessions" })).toBeInTheDocument();
  });
});
