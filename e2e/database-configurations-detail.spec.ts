/**
 * Focused E2E for the configuration-group CREATE dialog and DETAIL page — the
 * critical journey plus the write paths that can lose data.
 *
 * Deliberately NOT an assertion per label or spacing value. Each test pins
 * something the API punishes silently:
 *   - create sends a datastore VERSION ID and omits a blank description;
 *   - setting a parameter is a PATCH carrying only that key;
 *   - removing one is a PUT carrying the complete REMAINING map (a PUT without
 *     `values` wipes the group);
 *   - a masked value blocks both PUT paths instead of writing the mask back;
 *   - delete surfaces Trove's attached-group 400 verbatim.
 *
 * Run: PORT=3411 pnpm exec playwright test e2e/database-configurations-detail.spec.ts
 */
import { test, expect } from "@playwright/test";

import {
  installConfigurationDetailMock,
  readyGroup,
} from "./fixtures/mock-database-configuration-detail";

const DETAIL = "/database-configurations/cg1";

test.describe("configuration group detail", () => {
  test("renders the group, its parameters and the databases using it", async ({ page }) => {
    await installConfigurationDetailMock(page);
    await page.goto(DETAIL);

    await expect(page.getByRole("heading", { name: "mariadb-prod-tuning" })).toBeVisible();

    // The parameter map is the whole point of the resource and is get-one only.
    // SubResourceTable is a CSS-grid of divs, not a <table>, so there are no
    // cell roles to query — match the text.
    await expect(page.getByText("max_connections", { exact: true })).toBeVisible();
    await expect(page.getByText("500", { exact: true })).toBeVisible();

    // "Applied To" names the databases — the population that blocks a delete.
    await expect(page.getByRole("link", { name: /buzz/ })).toBeVisible();
    await expect(page.getByRole("link", { name: /woody/ })).toBeVisible();
  });

  test("shows no status chip — this resource has no status axis", async ({ page }) => {
    // Every other detail header carries one. Its absence here is load-bearing:
    // ConfigurationView serializes no lifecycle field at all, so a chip would
    // have to be invented.
    await installConfigurationDetailMock(page);
    await page.goto(DETAIL);
    await expect(page.getByRole("heading", { name: "mariadb-prod-tuning" })).toBeVisible();

    await expect(page.locator("[data-testid='status-indicator']")).toHaveCount(0);
  });

  test("a missing group renders not-found, not a header over nothing", async ({ page }) => {
    await installConfigurationDetailMock(page, { notFound: true });
    await page.goto(DETAIL);

    await expect(page.getByText("Configuration group not found")).toBeVisible();
  });

  test("never shows '0 databases' while the attachment read is still in flight", async ({ page }) => {
    // Deriving the count from the section state would report "ready" for a query
    // that is merely pending-and-idle, so the Overview would render "0 databases"
    // for a frame before flipping to the real number. A fabricated 0 implies the
    // group is safe to delete when Trove will 400 — the one value this screen
    // must never invent.
    await installConfigurationDetailMock(page, { instancesFail: true });
    await page.goto(DETAIL);
    await expect(page.getByRole("heading", { name: "mariadb-prod-tuning" })).toBeVisible();

    // The sub-read failed, so the count falls back to the primary read's
    // `instance_count` — never to the empty array's length.
    await expect(page.getByText("2 databases")).toBeVisible();
    await expect(page.getByText("0 databases")).toHaveCount(0);
  });

  test("setting a parameter sends a PATCH carrying only that key", async ({ page }) => {
    // PATCH is a merge, so it cannot wipe an unfetched value and cannot echo a
    // masked one. Routing this through PUT would do both.
    const ctx = await installConfigurationDetailMock(page);
    await page.goto(DETAIL);
    await expect(page.getByRole("heading", { name: "mariadb-prod-tuning" })).toBeVisible();

    await page.getByRole("button", { name: "Edit max_connections" }).click();
    const value = page.getByLabel("Value");
    await value.fill("750");
    await page.getByRole("button", { name: /^Save|^Edit/ }).last().click();

    await expect.poll(() => ctx.writes.length).toBeGreaterThan(0);
    const write = ctx.writes[0];
    expect(write.method).toBe("PATCH");
    expect(write.body).toEqual({ configuration: { values: { max_connections: 750 } } });

    // Assert the OUTCOME too, not just the request. PUT answers 202 with an
    // EMPTY body; a transport that called `res.json()` unconditionally would
    // throw on a successful write and show a failure toast for a change that
    // actually landed — invisible to a request-only assertion.
    await expect(
      page.locator('[data-sonner-toast][data-type="success"]'),
    ).toBeVisible({ timeout: 15_000 });
    await expect(page.locator('[data-sonner-toast][data-type="error"]')).toHaveCount(0);
  });

  test("removing a parameter sends a PUT carrying every REMAINING parameter", async ({ page }) => {
    // A PUT whose body omits `values` deletes every parameter in the group, so
    // the remaining map must be complete — this is the assertion that catches a
    // delta body.
    const ctx = await installConfigurationDetailMock(page);
    await page.goto(DETAIL);
    await expect(page.getByRole("heading", { name: "mariadb-prod-tuning" })).toBeVisible();

    await page.getByRole("button", { name: "Remove max_connections" }).click();
    await page.getByRole("button", { name: /^Remove/ }).last().click();

    await expect.poll(() => ctx.writes.length).toBeGreaterThan(0);
    const write = ctx.writes[0] as { method: string; body: { configuration: Record<string, unknown> } };
    expect(write.method).toBe("PUT");
    expect(write.body.configuration.values).toEqual({
      innodb_open_files: 5000,
      slow_query_log: true,
      character_set_server: "utf8mb4",
    });
    expect(write.body.configuration.name).toBe("mariadb-prod-tuning");
  });

  test("a masked value blocks rename and removal instead of writing the mask back", async ({ page }) => {
    // Trove masks a value whose parameter NAME contains "token"/"password"/…
    // and never returns the real one. A full PUT built from that read would
    // persist "***" over the stored value.
    await installConfigurationDetailMock(page, {
      group: readyGroup({
        values: { max_connections: 500, innodb_ft_min_token_size: "***" },
      }),
    });
    await page.goto(DETAIL);
    await expect(page.getByRole("heading", { name: "mariadb-prod-tuning" })).toBeVisible();

    await expect(page.getByText(/A hidden value prevents renaming/)).toBeVisible();
    await expect(page.getByRole("button", { name: "Remove max_connections" })).toBeDisabled();

    // PATCH is unaffected, so setting a parameter still works on such a group.
    await expect(page.getByRole("button", { name: "Edit max_connections" })).toBeEnabled();
  });

  test("the Set-parameter picker filters the catalogue by typed name", async ({ page }) => {
    // What this screen owns is WHICH options the picker offers and how they are
    // filtered — a MariaDB catalogue runs to hundreds of parameters, so the
    // filter is what makes the control usable at all.
    await installConfigurationDetailMock(page);
    await page.goto(DETAIL);
    await page.getByRole("button", { name: "Set parameter" }).first().click();

    const combo = page.locator("#cf-dbconfig-param");
    await expect(combo).toBeVisible();
    await combo.click();
    await page.keyboard.type("token");
    await expect(combo).toHaveValue("token");

    const options = page.getByRole("listbox").getByRole("option");
    await expect(options).toHaveCount(1);
    await expect(options.first()).toContainText("innodb_ft_min_token_size");
    // The catalogue's own constraint rides the option, so it is visible while
    // choosing rather than only after.
    await expect(options.first()).toContainText("integer");
  });

  test("the Set-parameter picker scrolls its list with the wheel inside the dialog", async ({ page }) => {
    // A MariaDB catalogue runs to hundreds of parameters, so the panel is
    // taller than its 320px cap on every real group — and inside a modal
    // dialog the browser would not scroll it. Radix's Dialog locks page scroll
    // with `react-remove-scroll`, exempting only the dialog CONTENT node, and
    // the picker's panel is portaled to <body> outside it: every wheel event
    // over the list was `preventDefault()`ed, so a mouse could reach the first
    // ~320px of the catalogue and nothing else. Only a real browser shows this
    // — jsdom has no such lock and no layout.
    await installConfigurationDetailMock(page, {
      parameters: Array.from({ length: 60 }, (_, i) => ({
        name: `catalogue_param_${String(i).padStart(3, "0")}`,
        type: "integer",
        min: 0,
        max: 100,
      })),
    });
    await page.goto(DETAIL);
    await page.getByRole("button", { name: "Set parameter" }).first().click();

    const picker = page.locator("#cf-dbconfig-param");
    await picker.click();
    const panel = page.getByRole("listbox");
    await expect(panel).toBeVisible();

    // The scroll container is the panel the listbox sits in.
    const box = panel.locator("xpath=..");
    expect(await box.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);

    await box.hover();
    await page.mouse.wheel(0, 200);
    await expect
      .poll(async () => box.evaluate((el) => el.scrollTop))
      .toBeGreaterThan(0);
  });

  test("the Set-parameter picker commits an option click and closes the panel", async ({ page }) => {
    // The picker's own filtering is covered above; this pins the commit path:
    // clicking an option must land the value on the form, not just filter the
    // list.
    await installConfigurationDetailMock(page);
    await page.goto(DETAIL);
    await page.getByRole("button", { name: "Set parameter" }).first().click();

    // `auto_increment_offset` is in the catalogue but not yet in the group's
    // values, so it is offered by the picker (max_connections, already set, is
    // excluded — see `SetParameterDialog`'s `existing` filter).
    const picker = page.locator("#cf-dbconfig-param");
    await picker.click();
    await picker.fill("auto_inc");
    await page.getByRole("option", { name: "auto_increment_offset" }).click();
    await expect(page.getByRole("listbox")).toHaveCount(0);
    await expect(picker).toHaveValue("auto_increment_offset");

    // Submit still gates on a value — picking the parameter alone is not enough.
    const submit = page.getByRole("button", { name: "Set", exact: true });
    await expect(submit).toBeDisabled();
    await page.getByLabel("Value").fill("100");
    await expect(submit).toBeEnabled();

    // A focus-managing ancestor (Radix Dialog's focus scope) can restore focus
    // to the field after the portaled listbox unmounts — that must not re-open
    // it and clear the just-committed value.
    await picker.focus();
    await expect(page.getByRole("listbox")).toHaveCount(0);
    await expect(picker).toHaveValue("auto_increment_offset");
  });

  test("the picker offers the group's OWN version, ignoring a published default", async ({ page }) => {
    // The group here is bound to `dsv-mariadb-114`. The datastore publishes
    // `dsv-mariadb-118` as its default, and that version serves a catalogue with
    // exactly one recognisable member. The picker reads the 11.4 catalogue and
    // `only_on_118` must never appear: parameters are per-VERSION, and Trove
    // validates the write against the version the group is bound to, not against
    // whatever a datastore nominates as its default.
    await installConfigurationDetailMock(page, {
      mariadbDefaultVersion: "dsv-mariadb-118",
      parameters118: [{ name: "only_on_118", type: "integer", min: 1, max: 9 }],
    });
    await page.goto(DETAIL);
    await page.getByRole("button", { name: "Set parameter" }).first().click();

    const combo = page.locator("#cf-dbconfig-param");
    await combo.click();
    await expect(page.getByRole("listbox").getByRole("option").first()).toBeVisible();
    await expect(page.getByRole("listbox").getByRole("option", { name: /only_on_118/ })).toHaveCount(0);
  });

  test("reads the catalogue at the group's own version id", async ({ page }) => {
    // The URL itself, not just its rendered result: a wrong version id is the one
    // way a foreign datastore's parameters can reach this picker, and asserting
    // the request pins it where a rendered-list assertion cannot.
    const asked: string[] = [];
    await installConfigurationDetailMock(page);
    await page.route(/\/datastores\/versions\/[^/]+\/parameters$/, async (route) => {
      asked.push(new URL(route.request().url()).pathname.split("/").slice(-2)[0]);
      await route.fallback();
    });
    await page.goto(DETAIL);
    await page.getByRole("button", { name: "Set parameter" }).first().click();
    await page.locator("#cf-dbconfig-param").click();
    await expect(page.getByRole("listbox").getByRole("option").first()).toBeVisible();

    expect(asked).toEqual(["dsv-mariadb-114"]);
  });

  test("delete surfaces Trove's attached-group message verbatim", async ({ page }) => {
    // The action is never pre-gated on the client-side attachment count — that
    // count is get-one only and can be stale. Trove's 400 already names the
    // remedy, so it is shown as written.
    const message =
      "A configuration group cannot be deleted if it is associated with one or more non-terminated instances. Detach the configuration group from all non-terminated instances and please try again.";
    await installConfigurationDetailMock(page);
    await page.route("**/trove/v1.0/**/configurations/cg1", async (route) => {
      if (route.request().method() !== "DELETE") return route.fallback();
      await route.fulfill({
        status: 400,
        contentType: "application/json",
        body: JSON.stringify({ badRequest: { code: 400, message } }),
      });
    });
    await page.goto(DETAIL);
    await expect(page.getByRole("heading", { name: "mariadb-prod-tuning" })).toBeVisible();

    // The Dropdown's `label` becomes the MENU's aria-label, not the trigger's,
    // because this call site passes its own trigger.
    await page.getByRole("button", { name: "More", exact: true }).click();
    await page.getByText("Delete", { exact: true }).click();
    const confirm = page.getByRole("dialog");
    // Delete is gated (type-to-confirm), so the name must be entered first.
    const gate = confirm.getByRole("textbox");
    await gate.fill("mariadb-prod-tuning");
    await confirm.getByRole("button", { name: /^Delete/ }).click();

    await expect(page.getByText(/Detach the configuration group/)).toBeVisible({ timeout: 15_000 });

    // And the confirm STAYS OPEN. The remedy is "detach it there first", so the
    // user is coming back to this button; closing on the rejection would make
    // them reopen the menu and retype the whole group name into the gate.
    await expect(confirm).toBeVisible();
    await expect(gate).toHaveValue("mariadb-prod-tuning");
  });

  test("a rejected parameter write keeps the dialog, the choice and the value", async ({ page }) => {
    // The UI can still send values Trove refuses — a `string` longer than its
    // column, or an integer over a maximum too large to check client-side. On
    // that rejection the dialog stays open, keeping the typed value AND the
    // parameter chosen out of a catalogue of hundreds.
    await installConfigurationDetailMock(page, {
      writeFail: {
        status: 422,
        body: {
          unprocessableEntity: {
            code: 422,
            message: "The value provided for the configuration parameter max_connections is not of type integer.",
          },
        },
      },
    });
    await page.goto(DETAIL);
    await expect(page.getByRole("heading", { name: "mariadb-prod-tuning" })).toBeVisible();

    await page.getByRole("button", { name: "Edit max_connections" }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel("Value").fill("750");
    await dialog.getByRole("button", { name: /^Save|^Edit/ }).last().click();

    await expect(page.getByText(/is not of type integer/)).toBeVisible({ timeout: 15_000 });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByLabel("Value")).toHaveValue("750");
  });

  test("the Set and Edit dialogs state the restart consequence before the write", async ({ page }) => {
    // The group holds innodb_open_files, which is restart-required, so EVERY
    // write leaves each attached database needing a restart — including one to a
    // parameter whose own Restart column reads "No".
    await installConfigurationDetailMock(page);
    await page.goto(DETAIL);
    await expect(page.getByRole("heading", { name: "mariadb-prod-tuning" })).toBeVisible();

    await page.getByRole("button", { name: "Edit max_connections" }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByText(/reapplies the group to/)).toBeVisible();
    await expect(dialog.getByText(/Restart each database/)).toBeVisible();
  });

  test("a successful parameter write still closes the dialog", async ({ page }) => {
    // The other half of the contract: holding the dialog open across the round
    // trip must not leave it open once the write is accepted.
    await installConfigurationDetailMock(page);
    await page.goto(DETAIL);
    await expect(page.getByRole("heading", { name: "mariadb-prod-tuning" })).toBeVisible();

    await page.getByRole("button", { name: "Edit max_connections" }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel("Value").fill("750");
    await dialog.getByRole("button", { name: /^Save|^Edit/ }).last().click();

    await expect(dialog).toBeHidden({ timeout: 15_000 });
  });
});

test.describe("create configuration group", () => {
  test("creates from the list, binding the datastore by version id", async ({ page }) => {
    // `datastore.version` must be the version UUID: the display string ("11.4")
    // repeats across datastores and cannot identify a version.
    const ctx = await installConfigurationDetailMock(page);
    await page.goto("/database-configurations");

    await page.getByRole("button", { name: "Create Configuration Group" }).first().click();
    const dialog = page.getByRole("dialog");
    // A create form with two pickers: the `wide` role step.
    await expect(dialog).toHaveCSS("max-width", "660px");
    await dialog.getByLabel("Name").fill("pg-analytics");
    await dialog.getByLabel("Datastore").selectOption("PostgreSQL");
    await dialog.getByRole("button", { name: /^Create/ }).click();

    await expect.poll(() => ctx.writes.length).toBeGreaterThan(0);
    const write = ctx.writes[0] as { method: string; body: { configuration: Record<string, unknown> } };
    expect(write.method).toBe("POST");
    expect(write.body.configuration).toEqual({
      name: "pg-analytics",
      datastore: { type: "PostgreSQL", version: "dsv-pg-17" },
      values: {},
    });
    // A blank description is OMITTED — "" and null are both a 400.
    expect(write.body.configuration).not.toHaveProperty("description");
  });

  test("a nameless create is blocked at the button, with the reason on it", async ({ page }) => {
    // This dialog's submit is disabled until the group has a name
    // (`submit.disabled`), rather than using a click-to-reveal pattern — so the
    // reason has to live on the control itself.
    const ctx = await installConfigurationDetailMock(page);
    await page.goto("/database-configurations");

    await page.getByRole("button", { name: "Create Configuration Group" }).first().click();
    const dialog = page.getByRole("dialog");
    const submit = dialog.getByRole("button", { name: /^Create/ });

    await expect(submit).toBeDisabled();
    await expect(submit).toHaveAttribute("title", "Name is required");
    expect(ctx.writes).toHaveLength(0);
  });
});
