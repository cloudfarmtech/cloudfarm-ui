/**
 * DatabasesCreateClient.test.tsx — the field-validation contract of `/databases/new`.
 *
 * The screen is the product's reference implementation for wired validation, so these tests
 * assert the WIRING, not the presence of a string somewhere on the page: for every refused
 * input the control carries `aria-invalid` and an `aria-describedby` that RESOLVES to a
 * `role="alert"` holding the message — which is what a screen-reader user actually gets — and
 * the submit callback is never reached. A message rendered as loose markup beside the field
 * would pass a text query and reach no one.
 *
 * `DatabasesCreateScreen` is the presentational half, fed plain props, so no
 * hook, session or network stub is needed here (jsdom + @testing-library).
 */

import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { DatabasesCreateScreen } from "./DatabasesCreateClient";
import type { RestoreSource } from "@/app/[type]/new/_lib/databases-restore";
import type { DatabaseCreatePickers } from "@/hooks/use-create-database";
import type { DatabaseCreateInput } from "@/app/[type]/new/_lib/databases-create-body";

const pickers: DatabaseCreatePickers = {
  datastores: [
    {
      name: "MariaDB",
      versions: [
        { name: "2.0", id: "dsv-20" },
        { name: "1.0", id: "dsv-10" },
      ],
    },
  ],
  // Trove's `GET /flavors` is Nova's UNFILTERED list in flavor-id order, so the first entry can
  // be a tiny flavor that returns 200 and then fails with "Flavor's memory is too small for
  // requested image. (HTTP 400)". Keeping it first is what makes the no-preselection
  // assertions below bite.
  flavors: [
    { strId: "f-tiny", name: "db.tiny", vcpus: 1, ramGb: 0 },
    { strId: "f-1", name: "db.small", vcpus: 2, ramGb: 4 },
  ],
  networks: [{ id: "net-1", name: "app-net", selectable: true }],
  precondition: "ok",
  availabilityZones: ["fra1-a"],
  configurations: [],
  isLoading: false,
};

function setup(over: Partial<DatabaseCreatePickers> = {}) {
  const onSubmit = vi.fn<(input: DatabaseCreateInput) => void>();
  const user = userEvent.setup();
  render(<DatabasesCreateScreen pickers={{ ...pickers, ...over }} onSubmit={onSubmit} />);
  return { onSubmit, user };
}

/** Two groups, one per MariaDB version, so the picker has something to get wrong. */
const GROUPS = [
  { id: "cg-20", name: "tuned-20", versionId: "dsv-20" },
  { id: "cg-10", name: "tuned-10", versionId: "dsv-10" },
];

const field = (id: string) => document.getElementById(id) as HTMLInputElement;
const cta = () => screen.getByRole("button", { name: "Create database" });

/**
 * The message a screen reader would read for this control: follow
 * `aria-describedby` to the element it names and take the one that is an alert.
 * Returns undefined when the control describes nothing.
 */
function wiredMessage(id: string): string | undefined {
  const control = field(id);
  const ids = control.getAttribute("aria-describedby")?.split(/\s+/) ?? [];
  for (const target of ids) {
    const el = document.getElementById(target);
    if (el?.getAttribute("role") === "alert") return el.textContent ?? undefined;
  }
  return undefined;
}

/**
 * Paste rather than type: these fields are controlled, so every keystroke is a render, which
 * brings a loaded run close to vitest's 5000ms default timeout. One input event travels the
 * same change path, and nothing here is testing per-keystroke behaviour.
 */
async function paste(el: HTMLElement, text: string, user: ReturnType<typeof userEvent.setup>) {
  await user.click(el);
  await user.paste(text);
}

/** Fill everything the form still needs, so only the field under test can be the reason a
 *  submit is refused. The flavor is not seeded (see the "flavor" describe below), so every
 *  complete-form case has to choose one the way a user does. */
async function fillValid(user: ReturnType<typeof userEvent.setup>) {
  await paste(field("db-name"), "appdb-prod", user);
  await user.selectOptions(field("db-flavor"), "f-1");
  await user.click(screen.getByRole("combobox", { name: /Network/ }));
  await user.click(screen.getByRole("option", { name: /app-net/ }));
  await paste(field("db-schema"), "appdb", user);
  await paste(field("db-user"), "appdb_app", user);
  await paste(field("db-password"), "s3cret-pw", user);
}

describe("a complete form", () => {
  it("submits the typed values, with the volume passed through unchanged", async () => {
    const { onSubmit, user } = setup();
    await fillValid(user);
    await user.click(cta());

    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(onSubmit.mock.calls[0][0]).toMatchObject({
      name: "appdb-prod",
      datastoreType: "MariaDB",
      datastoreVersion: "2.0",
      flavorStrId: "f-1",
      volumeSizeGb: 20,
      networkId: "net-1",
      schema: "appdb",
      user: "appdb_app",
      host: "%",
      availabilityZone: "fra1-a",
    });
  });
});

/* --- the flavor that returns 200 and then fails the instance -------------- */

describe("flavor", () => {
  it("preselects nothing — the first listed flavor can be too small for the image", () => {
    setup();
    const select = field("db-flavor") as unknown as HTMLSelectElement;

    // The state, not merely the rendered option: a native `<select value="">` with no matching
    // option DISPLAYS its first option while state says empty, so both halves are asserted.
    expect(select.value).toBe("");
    expect(select.selectedOptions[0]?.textContent).toBe("Select flavor");
    // And the flavor is nowhere in the read-back either — the Summary row reads "Not set", not
    // the first flavor's label. (Two elements carry the text "Flavor": the field's own label
    // and the summary key. The summary row is the one that owns an Edit button.)
    const summaryKey = screen
      .getAllByText("Flavor")
      .find((el) => el.parentElement?.querySelector("button"));
    expect(summaryKey?.parentElement?.textContent).toContain("Not set");
  });

  it("holds the submit until a flavor is chosen", async () => {
    const { onSubmit, user } = setup();
    // Everything else valid — the flavor is the only thing missing.
    await user.type(field("db-name"), "appdb-prod");
    await user.click(screen.getByRole("combobox", { name: /Network/ }));
    await user.click(screen.getByRole("option", { name: /app-net/ }));
    await user.type(field("db-schema"), "appdb");
    await user.type(field("db-user"), "appdb_app");
    await user.type(field("db-password"), "s3cret-pw");
    await user.click(cta());

    expect(onSubmit).not.toHaveBeenCalled();
    expect(wiredMessage("db-flavor")).toBe("Select a flavor");
  });

  it("submits the flavor the user picked, once picked", async () => {
    const { onSubmit, user } = setup();
    await fillValid(user);
    await user.click(cta());

    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(onSubmit.mock.calls[0][0].flavorStrId).toBe("f-1");
  });
});

/* --- the fractional volume: one rule and no truncation -------------------- */

describe("volume size", () => {
  it("makes NO request for 1.5 — it must not become a 1 GB instance", async () => {
    const { onSubmit, user } = setup();
    await fillValid(user);
    await user.clear(field("db-volume"));
    await user.type(field("db-volume"), "1.5");
    await user.click(cta());

    // The payload assertion: no coerced `size: 1`, no call.
    expect(onSubmit).not.toHaveBeenCalled();
    expect(field("db-volume")).toHaveAttribute("aria-invalid", "true");
    expect(wiredMessage("db-volume")).toBe("Volume size must be an integer");
    // The summary reads back what was typed: a `parseInt` coercion would make this row say
    // "1 GB" while the field says 1.5 — the same coerced number the payload would carry.
    expect(screen.getByText("1.5 GB")).toBeTruthy();
    expect(screen.queryByText("1 GB")).toBeNull();
  });

  it("names `abc` as not a whole number instead of reading it as blank", async () => {
    const { onSubmit, user } = setup();
    await fillValid(user);
    await user.clear(field("db-volume"));
    await user.type(field("db-volume"), "abc");
    await user.click(cta());

    expect(onSubmit).not.toHaveBeenCalled();
    expect(field("db-volume")).toHaveValue("abc");
    expect(wiredMessage("db-volume")).toBe("Volume size must be an integer");
  });

  it("refuses a volume above the 100 GB maximum", async () => {
    const { onSubmit, user } = setup();
    await fillValid(user);
    await user.clear(field("db-volume"));
    await user.type(field("db-volume"), "101");
    await user.click(cta());

    expect(onSubmit).not.toHaveBeenCalled();
    expect(wiredMessage("db-volume")).toBe("Volume size must be between 1 and 100");
  });

  it("sends 2 for a typed 2.0 — notation is not value", async () => {
    const { onSubmit, user } = setup();
    await fillValid(user);
    await user.clear(field("db-volume"));
    await user.type(field("db-volume"), "2.0");
    await user.click(cta());

    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(onSubmit.mock.calls[0][0].volumeSizeGb).toBe(2);
  });
});

/* --- the only credential -------------------------------------------------- */

describe("password", () => {
  it("refuses a single character and makes no request", async () => {
    const { onSubmit, user } = setup();
    await fillValid(user);
    await user.clear(field("db-password"));
    await user.type(field("db-password"), "a");
    await user.click(cta());

    expect(onSubmit).not.toHaveBeenCalled();
    expect(wiredMessage("db-password")).toBe("Password must be at least 8 characters");
  });

  it("refuses whitespace-only and makes no request", async () => {
    const { onSubmit, user } = setup();
    await fillValid(user);
    await user.clear(field("db-password"));
    await user.type(field("db-password"), "   ");
    await user.click(cta());

    expect(onSubmit).not.toHaveBeenCalled();
    expect(wiredMessage("db-password")).toBe("Password is required");
  });

  it("wires the message to the control", async () => {
    const { user } = setup();
    await fillValid(user);
    await user.clear(field("db-password"));
    await user.click(cta());

    const control = field("db-password");
    expect(control).toHaveAttribute("aria-invalid", "true");
    expect(control.getAttribute("aria-describedby")).toBe("db-password-error");
    expect(wiredMessage("db-password")).toBe("Password is required");
  });
});

/* --- the account the instance is reached through -------------------------- */

describe("user", () => {
  it("refuses 40 characters — the guest holds 16 on MariaDB", async () => {
    const { onSubmit, user } = setup();
    await fillValid(user);
    await user.clear(field("db-user"));
    // Pasted, not typed: this asserts a LENGTH rule, and `user.type` would pay a full key
    // sequence per character over a controlled field.
    await user.click(field("db-user"));
    await user.paste("u".repeat(40));
    await user.click(cta());

    expect(onSubmit).not.toHaveBeenCalled();
    expect(wiredMessage("db-user")).toBe("User must be 16 characters or fewer");
  });
});

/* --- host is validated; the schema name is passed through ----------------- */

describe("host", () => {
  it("refuses what Trove's own pattern refuses, before the round trip", async () => {
    const { onSubmit, user } = setup();
    await fillValid(user);
    await user.clear(field("db-host"));
    await user.type(field("db-host"), "not a host!!");
    await user.click(cta());

    expect(onSubmit).not.toHaveBeenCalled();
    expect(wiredMessage("db-host")).toBe(
      "Host can use only letters, digits, and _ . ( ), with an optional leading or trailing %",
    );
  });

  it("keeps accepting a non-Latin host, which Trove accepts", async () => {
    const { onSubmit, user } = setup();
    await fillValid(user);
    await user.clear(field("db-host"));
    await user.type(field("db-host"), "хост");
    await user.click(cta());

    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(onSubmit.mock.calls[0][0].host).toBe("хост");
  });
});

describe("database (schema) name", () => {
  it("submits `vt-db;drop` — the client must not be stricter than Trove", async () => {
    const { onSubmit, user } = setup();
    await fillValid(user);
    await user.clear(field("db-schema"));
    await user.type(field("db-schema"), "vt-db;drop");
    await user.click(cta());

    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(onSubmit.mock.calls[0][0].schema).toBe("vt-db;drop");
    expect(wiredMessage("db-schema")).toBeUndefined();
  });
});

/* --- the constraint each field states under it ---------------------------- */

describe("constraint hints", () => {
  it("states the volume range, and its ceiling is the one the validator refuses above", () => {
    setup();
    expect(field("db-volume")).toHaveAccessibleDescription("1–100 GB. Volume can be grown later.");
  });

  it("states the engine's name limits on the database, user and host fields", () => {
    setup();
    expect(field("db-schema")).toHaveAccessibleDescription("64 characters or fewer.");
    expect(field("db-user")).toHaveAccessibleDescription("16 characters or fewer.");
    expect(field("db-host")).toHaveAccessibleDescription(
      "Use % for any host. Otherwise letters, digits and _ . ( ), with % only at the start or end.",
    );
  });

  it("states the source range form", () => {
    setup();
    expect(screen.getByText("IPv4 only, in CIDR form such as 10.20.0.0/24.")).toBeTruthy();
  });
});

/* --- the network picker's accessible name --------------------------------- */

describe("network picker", () => {
  it("has a real accessible name", () => {
    setup();
    const picker = screen.getByRole("combobox", { name: /Network/ });
    expect(picker).toBe(field("db-network"));
    expect(picker).toHaveAttribute("aria-required", "true");
  });
});

/* --- whole-form behaviour ------------------------------------------------- */

describe("an empty form", () => {
  it("still marks all six fields at once, each with its own wired message", async () => {
    const { onSubmit, user } = setup();
    // Host and volume are SEEDED ("%" and 20), so an untouched form leaves them valid;
    // emptying them is what puts all six rules in play together.
    await user.clear(field("db-host"));
    await user.clear(field("db-volume"));
    await user.click(cta());

    expect(onSubmit).not.toHaveBeenCalled();
    expect(wiredMessage("db-name")).toBe("Name is required");
    expect(wiredMessage("db-volume")).toBe("Volume size is required");
    expect(wiredMessage("db-schema")).toBe("Database is required");
    expect(wiredMessage("db-user")).toBe("User is required");
    expect(wiredMessage("db-host")).toBe("Host is required");
    expect(wiredMessage("db-password")).toBe("Password is required");
    // And the seventh: `FormField`'s wiring lands on the real control, so the picker is marked
    // AND describes its own message.
    expect(screen.getByRole("combobox", { name: /Network/ })).toHaveAttribute(
      "aria-invalid",
      "true",
    );
    expect(wiredMessage("db-network")).toBe("Select a network");
  });

  it("refuses an emoji name before it can become a 500", async () => {
    const { onSubmit, user } = setup();
    await fillValid(user);
    await user.clear(field("db-name"));
    await user.type(field("db-name"), "vt-🚀");
    await user.click(cta());

    expect(onSubmit).not.toHaveBeenCalled();
    expect(wiredMessage("db-name")).toBe("Name can’t contain emoji or other 4-byte characters");
  });

  it("offers only the configuration groups bound to the selected version", async () => {
    // A group belongs to ONE datastore version. Offering all of them would let a database
    // on version 2.0 be created carrying a group bound to 1.0 — Trove accepts the pair, and
    // detaching it afterwards is a one-way door.
    setup({ configurations: GROUPS });
    const picker = field("db-group") as unknown as HTMLSelectElement;
    const option = (value: string) =>
      [...picker.options].find((o) => o.value === value) as HTMLOptionElement;

    // The form starts on the newest version, 2.0.
    expect(option("cg-20").disabled).toBe(false);
    expect(option("cg-10").disabled).toBe(true);
    expect(option("cg-10").textContent).toMatch(/for another MariaDB version/);
    expect(option("").disabled).toBe(false);
  });

  it("drops an already-chosen group when the version changes under it", async () => {
    // Disabling the option only stops it being CHOSEN. A group picked while 2.0 was selected
    // would otherwise stay in state and be submitted against 1.0.
    const { user } = setup({ configurations: GROUPS });
    const picker = field("db-group") as unknown as HTMLSelectElement;
    await user.selectOptions(picker, "cg-20");
    expect(picker.value).toBe("cg-20");

    await user.selectOptions(field("db-version") as unknown as HTMLSelectElement, "1.0");

    expect(picker.value).toBe("");
  });

  it("accepts a Cyrillic name, which Trove creates", async () => {
    const { onSubmit, user } = setup();
    await fillValid(user);
    await user.clear(field("db-name"));
    await user.type(field("db-name"), "тест-ру");
    await user.click(cta());

    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(onSubmit.mock.calls[0][0].name).toBe("тест-ру");
  });
});

/* --- restoring a backup ---------------------------------------------------- */

describe("restore from a backup", () => {
  const RESTORE_PICKERS: Partial<DatabaseCreatePickers> = {
    datastores: [
      {
        name: "MariaDB",
        versions: [
          { name: "11.8", id: "v-118" },
          { name: "11.4", id: "v-114" },
        ],
      },
      { name: "PostgreSQL", versions: [{ name: "17", id: "v-17" }] },
    ],
  };

  const ready = (over: Partial<Extract<RestoreSource, { state: "ready" }>> = {}): RestoreSource => ({
    state: "ready",
    id: "bk-1",
    name: "appdb-nightly",
    datastoreType: "MariaDB",
    versionId: "v-114",
    versionName: "11.4",
    minVolumeGb: 2,
    ...over,
  });

  function setupRestore(restore: RestoreSource, over: Partial<DatabaseCreatePickers> = {}) {
    const onSubmit = vi.fn<(input: DatabaseCreateInput) => void>();
    const user = userEvent.setup();
    render(
      <DatabasesCreateScreen
        pickers={{ ...pickers, ...RESTORE_PICKERS, ...over }}
        onSubmit={onSubmit}
        restore={restore}
      />,
    );
    return { onSubmit, user };
  }

  it("offers only the backup's own datastore, selected, and says why", () => {
    setupRestore(ready());
    const cards = screen.getAllByRole("radio");
    expect(cards).toHaveLength(1);
    expect(cards[0]).toHaveAccessibleName("MariaDB");
    expect(cards[0]).toHaveAttribute("aria-checked", "true");
    expect(screen.getByText("A backup restores only into its own datastore")).toBeTruthy();
  });

  it("keeps the backup's version when its only card is clicked", async () => {
    const { user } = setupRestore(ready());
    await user.click(screen.getByRole("radio", { name: "MariaDB" }));
    expect((field("db-version") as unknown as HTMLSelectElement).value).toBe("11.4");
  });

  it("preselects the backup's version, not the newest", () => {
    setupRestore(ready());
    expect((field("db-version") as unknown as HTMLSelectElement).value).toBe("11.4");
  });

  it("falls back to the version name, then the newest, when the backup's version id is not offered", () => {
    setupRestore(ready({ versionId: "v-gone", versionName: "11.4" }));
    expect((field("db-version") as unknown as HTMLSelectElement).value).toBe("11.4");
  });

  it("falls back to the newest version when neither the id nor the name is offered", () => {
    setupRestore(ready({ versionId: undefined, versionName: "9.9" }));
    expect((field("db-version") as unknown as HTMLSelectElement).value).toBe("11.8");
  });

  it("starts the volume at 20 for a backup that needs less", () => {
    setupRestore(ready({ minVolumeGb: 2 }));
    expect(field("db-volume")).toHaveValue("20");
  });

  it("starts the volume at 45 for a 44.3 GB backup, and says it must fit the backup", () => {
    setupRestore(ready({ minVolumeGb: 45 }));
    expect(field("db-volume")).toHaveValue("45");
    expect(screen.getByText("At least 45 GB to fit the backup, up to 100 GB. Volume can be grown later.")).toBeTruthy();
  });

  it("refuses a volume below the backup's size and makes no submit", async () => {
    const { onSubmit, user } = setupRestore(ready());
    await fillValid(user);
    await user.clear(field("db-volume"));
    await user.type(field("db-volume"), "1");
    await user.click(cta());

    expect(onSubmit).not.toHaveBeenCalled();
    expect(wiredMessage("db-volume")).toBe("Volume size must be between 2 and 100");
  });

  it("names the backup in the banner and the summary, leaves the name empty, and submits its id", async () => {
    const { onSubmit, user } = setupRestore(ready());
    expect(screen.getByText("Restores backup appdb-nightly into this new database.")).toBeTruthy();
    expect(screen.getByText("Backup")).toBeTruthy();
    expect(screen.getAllByText("appdb-nightly").length).toBeGreaterThanOrEqual(1);
    expect(field("db-name")).toHaveValue("");

    await fillValid(user);
    await user.click(cta());

    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(onSubmit.mock.calls[0][0]).toMatchObject({
      datastoreType: "MariaDB",
      datastoreVersion: "11.4",
      volumeSizeGb: 20,
      restoreBackupId: "bk-1",
    });
  });

  it("sends no restoreBackupId on a plain create", async () => {
    const { onSubmit, user } = setup();
    await fillValid(user);
    await user.click(cta());
    expect(onSubmit.mock.calls[0][0].restoreBackupId).toBeUndefined();
  });

  describe.each([
    ["loading", { state: "loading" } as RestoreSource, "The backup is still loading"],
    ["error", { state: "error", retry: () => {} } as RestoreSource, "Couldn’t load the backup"],
    ["missing", { state: "missing" } as RestoreSource, "This backup no longer exists"],
    [
      "blocked",
      { state: "blocked", name: "appdb-broken", reason: "the backup failed" } as RestoreSource,
      "This backup can’t be restored: the backup failed",
    ],
    ["not offered", ready({ datastoreType: "Redis" }), "Redis isn’t offered for new databases"],
  ])("%s", (_label, restore, copy) => {
    it("says so in the banner, seeds nothing, and never submits", async () => {
      const { onSubmit, user } = setupRestore(restore);
      expect(screen.getAllByText(copy).length).toBeGreaterThanOrEqual(1);
      expect(screen.queryAllByRole("radio")).toHaveLength(0);
      expect(field("db-volume")).toHaveValue("20");
      expect((field("db-version") as unknown as HTMLSelectElement).value).toBe("");

      await fillValid(user);
      await user.click(cta());

      expect(onSubmit).not.toHaveBeenCalled();
      // The same sentence leads the engine section's error.
      expect(screen.getAllByText(copy).length).toBeGreaterThanOrEqual(2);
    });
  });

  it("offers Retry on a failed load and calls the source's retry", async () => {
    const retry = vi.fn();
    const { user } = setupRestore({ state: "error", retry });
    await user.click(screen.getByRole("button", { name: "Retry" }));
    expect(retry).toHaveBeenCalledTimes(1);
  });

  it("does not call a ready backup 'not offered' while the datastore picker is still loading", () => {
    setupRestore(ready(), { datastores: [], isLoading: true });
    expect(screen.queryByText(/isn’t offered for new databases/)).toBeNull();
    expect(screen.getByText("The backup is still loading")).toBeTruthy();
  });
});
