"use client";

/**
 * DatabasesCreateClient.tsx — Managed Database (Trove) create page,
 * `/databases/new`.
 *
 * A composable single-page accordion on the shared `CreateShell` (not a stepped wizard), with
 * the sticky vertical Stepper rail and the sticky footer's live vCPU · RAM · disk footprint.
 * API semantics: see `src/lib/openstack/trove.ts`.
 *
 * Behaviour this file implements, each load-bearing:
 *  - **Engine is one choice.** Datastore cards + version select; the newest version is
 *    preselected and always sent, because a datastore's `default_version` is optional and
 *    not relied on here.
 *  - **Credentials are mandatory.** A managed database is created with no root account, so the
 *    initial database + user + password are the only way in. Host is hidden for PostgreSQL,
 *    whose users have no host concept.
 *  - **The network step blocks.** Unrouted networks are listed DISABLED with their reason
 *    rather than hidden, because a subnet with no router interface fails the build minutes
 *    AFTER a 200. The two precondition variants get different copy and different
 *    destinations.
 *  - **AZ is required and explicit.** There is no scheduler-choice option.
 *  - **The password is never echoed.** It appears in no summary row, no toast and no log, and
 *    is cleared the moment submit fires.
 *  - **A restore is this same form.** Opened with `?backup=<id>`, the datastore is locked to the
 *    backup's type, the volume starts large enough to hold it, and submit carries the backup's
 *    id. It fails closed: until the backup resolves to one that can be restored, and whose type is
 *    offered, the engine section carries the reason and submit refuses.
 *
 * Two-function split, mirroring the sibling create clients: a presentational
 * screen fed plain props (so render tests need no hooks) and a thin wrapper
 * that owns session, pickers and the launcher.
 */

import * as React from "react";
import { useSearchParams } from "next/navigation";

import { CreateShell, type CreateSection } from "@/components/patterns/CreateShell";
import { CreateFootprint, gaugeMetric } from "@/components/patterns/CreateFootprint";
import { FormField } from "@/components/patterns/FormField";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { Combobox } from "@/components/ui/combobox";
import { SelectableCard } from "@/components/ui/selectable-card";
import { PasswordField } from "@/components/ui/password-field";
import { Glyph, PlusIcon, NetworkIcon } from "@/components/icons";
import {
  useDatabaseCreatePickers,
  useDatabaseCreateLauncher,
  useRestoreSource,
  type DatabaseCreatePickers,
  type FlavorOption,
} from "@/hooks/use-create-database";
import { TROVE_MAX_VOLUME_GB } from "@/lib/openstack/trove-limits";
import { isValidCidr, TROVE_HOST_HINT } from "@/lib/validation/field-rules";
import {
  validateDatabaseCreate,
  hostApplies,
  schemaNameHint,
  userNameHint,
  type DatabaseCreateForm,
} from "@/app/[type]/new/_lib/databases-create-form";
import type { DatabaseCreateInput } from "@/app/[type]/new/_lib/databases-create-body";
import {
  restoreBlockMessage,
  restoreConstraint,
  restoreDefaultVolumeGb,
  type RestoreSource,
} from "@/app/[type]/new/_lib/databases-restore";

import { InfoNote } from "./lb-create-fields";

import styles from "./databases-create.module.css";

type SectionId = "engine" | "size" | "network" | "credentials" | "advanced" | "summary";

function flavorLabel(f: FlavorOption): string {
  return `${f.name} · ${f.vcpus} vCPU · ${f.ramGb} GB`;
}

/** Long values are truncated in the collapsed section subtitle (36) and in the rail
 *  description (18). Without this a 255-character name pushes both out of shape and every
 *  section below drifts down the page. */
function clip(value: string, max: number): string {
  return value.length > max ? `${value.slice(0, max)}…` : value;
}

/* ------------------------------- the screen -------------------------------- */

export function DatabasesCreateScreen({
  pickers,
  onSubmit,
  restore,
}: {
  pickers: DatabaseCreatePickers;
  onSubmit: (input: DatabaseCreateInput) => void;
  /** Present when the page was opened to restore a backup (`?backup=<id>`). */
  restore?: RestoreSource;
}) {
  const { datastores, flavors, networks, precondition, availabilityZones, configurations } = pickers;

  const [form, setForm] = React.useState<DatabaseCreateForm>({
    name: "",
    datastore: "",
    version: "",
    flavorStrId: "",
    volume: "20",
    network: "",
    cidrs: [],
    newCidr: "",
    schema: "",
    user: "",
    host: "%",
    password: "",
    group: "",
    az: "",
  });
  const [submitAttempted, setSubmitAttempted] = React.useState(false);
  // Seeded explicitly: `CreateShell` treats a MISSING id as closed for a collapsible section
  // (`!!open[id]`), despite its prop doc saying omitted defaults to open — so every section
  // must be listed.
  const [open, setOpen] = React.useState<Record<string, boolean>>({
    engine: true,
    size: true,
    network: true,
    credentials: true,
    advanced: false,
    summary: true,
  });

  const set = React.useCallback(
    (patch: Partial<DatabaseCreateForm>) => setForm((f) => ({ ...f, ...patch })),
    [],
  );

  // Seed the choices the API leaves us to make: the first datastore with its NEWEST version
  // (a datastore's `default_version` is optional and not relied on here) and the first
  // availability zone. Only ever fills a still-empty field, so a user choice is never
  // overwritten by a late-arriving picker.
  //
  // This FILLS a still-empty field once async data lands and never touches a field the
  // operator has already set — it is neither "reset the form on open" (there is no dialog and
  // no `open` edge to key on) nor "correct a choice that fell out of range". react-doctor
  // flags the two effects below as `no-effect-chain` because both key off the same broad
  // `form` object; each is independently guarded and idempotent once its own field is set, so
  // neither chains off the other's write. A key-remount would reset `form.datastore` and
  // `form.az` back to empty on every unrelated re-render, which is wrong for a
  // still-in-progress form. Kept as effects.
  //
  // THE FLAVOR IS DELIBERATELY NOT SEEDED. Trove's `GET /flavors` is Nova's unfiltered list in
  // flavor-id order, so `flavors[0]` can be a flavor too small for the datastore image: the
  // create returns 200 and then the instance fails with "Flavor's memory is too small for
  // requested image. (HTTP 400)". There is no number to pick a better default from:
  // `DatastoreVersionView.data()` emits `image`/`image_tags` only `if self.context.is_admin`,
  // and `FlavorView` carries no `min_ram`, so a non-admin token can see no minimum RAM
  // anywhere on this path (upstream: trove/datastore/views.py, trove/flavor/views.py;
  // upstream source; not observed). `pickDefaultFlavor()` in `flavor-floor.ts` is therefore NOT
  // reusable here — its entire input is a `min_ram` that does not exist. Leaving the select
  // unchosen turns a silent wrong choice into an explicit one; `validateDatabaseCreate` holds
  // submit with "Select a flavor".
  //
  // In restore mode the seed is the backup's, not `datastores[0]`: it waits for the backup to
  // resolve to a `ready` one whose type is offered, then fills datastore, version (the backup's
  // own version when it is still offered, else the newest) and a volume that holds the backup,
  // once.
  React.useEffect(() => {
    if (form.datastore) return;
    if (restore) {
      if (restore.state !== "ready") return;
      const d = datastores.find((x) => x.name === restore.datastoreType);
      if (!d) return;
      const own =
        (restore.versionId ? d.versions.find((v) => v.id === restore.versionId) : undefined) ??
        d.versions.find((v) => v.name === restore.versionName);
      set({
        datastore: d.name,
        version: (own ?? d.versions[0])?.name ?? "",
        volume: String(restoreDefaultVolumeGb(restore.minVolumeGb)),
      });
      return;
    }
    if (datastores.length) {
      const d = datastores[0];
      set({ datastore: d.name, version: d.versions[0]?.name ?? "" });
    }
  }, [datastores, form.datastore, restore, set]);
  React.useEffect(() => {
    if (!form.az && availabilityZones.length) set({ az: availabilityZones[0] });
  }, [availabilityZones, form.az, set]);

  const datastore = datastores.find((d) => d.name === form.datastore);
  const blocked = precondition !== "ok";
  // `null` until the datastore picker settles, so a restorable backup is never called
  // "not offered" against a list that has not arrived.
  const offeredTypes = pickers.isLoading ? null : datastores.map((d) => d.name);
  const restoreBlock = restoreBlockMessage(restore, offeredTypes);
  const { sections: sectionErrors, fields, count } = validateDatabaseCreate(
    form,
    networks.some((n) => n.selectable),
    restoreConstraint(restore, offeredTypes),
  );
  const showErr = submitAttempted;
  const fieldError = (id: string) => (showErr ? fields[id] : undefined);

  const flavor = flavors.find((f) => f.strId === form.flavorStrId);
  // NEVER coerce. `parseInt("1.5", 10)` is 1: sending that would build a 1 GB instance for a
  // typed 1.5 while the summary and the footprint still read the user's number. The value
  // passes through unchanged and `validateDatabaseCreate` refuses a fraction, so submit cannot
  // fire with anything the payload would rewrite. `|| 0` only covers the display of an
  // unparseable draft ("", "abc"), which validation already blocks.
  const volumeGb = Number(form.volume.trim()) || 0;

  const addCidr = () => {
    const next = form.newCidr.trim();
    if (!next) return;
    set({ cidrs: [...form.cidrs, next], newCidr: "" });
  };

  const submit = () => {
    if (blocked) return;
    if (count > 0) {
      setSubmitAttempted(true);
      return;
    }
    const input: DatabaseCreateInput = {
      name: form.name,
      datastoreType: form.datastore,
      datastoreVersion: form.version,
      flavorStrId: form.flavorStrId,
      volumeSizeGb: volumeGb,
      networkId: form.network,
      user: form.user,
      password: form.password,
      host: hostApplies(form.datastore) ? form.host : undefined,
      schema: form.schema,
      availabilityZone: form.az,
      allowedCidrs: form.cidrs,
      configurationId: form.group || undefined,
      restoreBackupId: restore?.state === "ready" ? restore.id : undefined,
    };
    // Cleared before the op is even started — the value must not survive the
    // form, and nothing downstream ever reads it back.
    set({ password: "" });
    onSubmit(input);
  };

  /* ------------------------------- sections ------------------------------- */

  // A restore offers only the backup's own datastore, and none while the backup is unresolved.
  const lockedDatastores = restore
    ? datastores.filter((d) => restore.state === "ready" && d.name === restore.datastoreType)
    : datastores;

  const engineBody = (
    <div className={styles.stack}>
      <FormField label="Name" htmlFor="db-name" required hint="Up to 255 characters." error={fieldError("name")}>
        <Input
          id="db-name"
          value={form.name}
          placeholder="appdb-prod"
          aria-invalid={fieldError("name") ? true : undefined}
          onChange={(e) => set({ name: e.target.value })}
        />
      </FormField>

      <FormField
        label="Datastore"
        required
        hint={restore ? "A backup restores only into its own datastore" : undefined}
      >
        <div className={styles.datastoreGrid}>
          {lockedDatastores.map((d) => (
            <SelectableCard
              key={d.name}
              // Single-select: the datastore is one choice, so this renders a
              // radio dot. `multi` defaults to true (checkbox), which would
              // wrongly imply several engines could be picked at once.
              multi={false}
              name="datastore"
              value={d.name}
              title={d.name}
              selected={form.datastore === d.name}
              // Locked in restore mode: re-selecting the only card must not reset the version
              // the backup came from to the newest.
              onToggle={() => {
                if (restore) return;
                set({ datastore: d.name, version: d.versions[0]?.name ?? "", group: "" });
              }}
            />
          ))}
        </div>
      </FormField>

      <FormField
        label="Version"
        htmlFor="db-version"
        required
        hint="Versions can be upgraded after create."
        error={fieldError("version")}
      >
        <Select
          id="db-version"
          value={form.version}
          // The group is cleared with the version, exactly as it is with the datastore.
          // Disabling the option only stops it being CHOSEN; a group picked while 1.0 was
          // selected would otherwise stay in state and be submitted against 2.0.
          onChange={(e) => set({ version: e.target.value, group: "" })}
        >
          {(datastore?.versions ?? []).map((v) => (
            <option key={v.id} value={v.name}>{`${form.datastore} ${v.name}`}</option>
          ))}
        </Select>
      </FormField>
    </div>
  );

  const sizeBody = (
    <div className={styles.pairGrid}>
      <FormField label="Flavor" htmlFor="db-flavor" required error={fieldError("flavor")}>
        <Select
          id="db-flavor"
          value={form.flavorStrId}
          // Load-bearing, not decoration: a native `<select value="">` with no option matching
          // `""` renders as its FIRST option while state still says empty — a silent wrong
          // flavor choice.
          placeholder="Select flavor"
          onChange={(e) => set({ flavorStrId: e.target.value })}
        >
          {flavors.map((f) => (
            <option key={f.strId} value={f.strId}>{flavorLabel(f)}</option>
          ))}
        </Select>
      </FormField>
      <FormField
        label="Volume size (GB)"
        htmlFor="db-volume"
        required
        hint={
          restore?.state === "ready"
            ? `At least ${restore.minVolumeGb} GB to fit the backup, up to ${TROVE_MAX_VOLUME_GB} GB. Volume can be grown later.`
            : `1–${TROVE_MAX_VOLUME_GB} GB. Volume can be grown later.`
        }
        error={fieldError("volume")}
      >
        <Input
          id="db-volume"
          // `numeric`, not `type="number"`: the native number input drops `abc`
          // before React sees it, so the field would read as blank and state
          // "is required" over a value the user did type.
          numeric
          value={form.volume}
          aria-invalid={fieldError("volume") ? true : undefined}
          onChange={(e) => set({ volume: e.target.value })}
        />
      </FormField>
    </div>
  );

  const networkPicker = (
    // `htmlFor` + the matching `id` give the picker a real `<label for>` as its accessible
    // name, the same way every other field here is named, rather than through the Combobox's
    // own `label` prop, which would draw a second visible label inside this one.
    <FormField label="Network" htmlFor="db-network" required error={fieldError("network")}>
      <Combobox
        id="db-network"
        required
        value={form.network}
        placeholder="Search networks"
        emptyText="No network matches"
        disabled={blocked}
        onChange={(v) => set({ network: v })}
        options={networks.map((n) => ({
          value: n.id,
          label: n.name,
          // The reason replaces the sub-label only when the row is unusable;
          // a selectable row keeps whatever secondary detail it has.
          description: n.selectable
            ? n.subLabel
            : "No router attached: a database on this network would fail to build.",
          disabled: !n.selectable,
        }))}
      />
    </FormField>
  );

  const sourceRanges = (
    <div className={styles.divided}>
      <FormField
        label="Allowed source ranges"
        hint="IPv4 only, in CIDR form such as 10.20.0.0/24."
        error={fieldError("cidrs")}
      >
        <div>
          {form.cidrs.length ? (
            <div className={styles.chips}>
              {form.cidrs.map((c, i) => (
                <span
                  key={`${c}-${i}`}
                  className={isValidCidr(c, "4") ? styles.chip : `${styles.chip} ${styles.chipInvalid}`}
                >
                  {c}
                  <button
                    type="button"
                    aria-label={`Remove ${c}`}
                    className={styles.chipRemove}
                    onClick={() => set({ cidrs: form.cidrs.filter((_, j) => j !== i) })}
                  >
                    <Glyph name="close" size={12} strokeWidth={2} />
                  </button>
                </span>
              ))}
            </div>
          ) : null}
          <div className={styles.cidrRow}>
            <Input
              mono
              value={form.newCidr}
              placeholder="10.20.0.0/24"
              aria-label="Add an allowed source range"
              onChange={(e) => set({ newCidr: e.target.value })}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  addCidr();
                }
              }}
            />
            <Button
              variant="outline"
              iconLeft={<PlusIcon size={15} strokeWidth={1.8} />}
              disabled={!form.newCidr.trim()}
              onClick={addCidr}
            >
              Add
            </Button>
          </div>
        </div>
      </FormField>
      <p className={styles.hintLine}>
        These ranges become the security group applied to the database instance. Only they may reach{" "}
        {form.datastore} on port {form.datastore === "PostgreSQL" ? 5432 : 3306}.
      </p>
      {form.cidrs.length ? null : (
        <div className={styles.warnNote}>
          <strong>Open to the whole network.</strong> With no source ranges, every address in{" "}
          {networks.find((n) => n.id === form.network)?.name || "the attached network"} can reach{" "}
          {form.datastore} on port {form.datastore === "PostgreSQL" ? 5432 : 3306}.
        </div>
      )}
    </div>
  );

  const emptyPanel = (title: string, body: string, cta: string, href: string) => (
    <div className={styles.emptyPanel}>
      <span className={styles.emptyIcon}>
        <NetworkIcon size={26} strokeWidth={1.5} />
      </span>
      <h3 className={styles.emptyTitle}>{title}</h3>
      <p className={styles.emptyBody}>{body}</p>
      <a href={href} className={styles.emptyCta}>
        <Button variant="primary">{cta}</Button>
      </a>
    </div>
  );

  const networkBody =
    precondition === "no-networks" ? (
      emptyPanel(
        "This project has no networks",
        "A managed database needs a network with a subnet attached to a router. Create the network, attach its subnet to a router, then return here.",
        "Open Networks",
        "/networks",
      )
    ) : precondition === "none-routed" ? (
      <div className={styles.stack}>
        {emptyPanel(
          "No network can host a database",
          `A database needs a subnet attached to a router. None of this project’s ${networks.length} networks has one.`,
          "Open Routers",
          "/routers",
        )}
        {networkPicker}
      </div>
    ) : (
      <div className={styles.stack}>
        {networkPicker}
        <p className={styles.hintLine}>A database is reachable only from inside its network.</p>
        {sourceRanges}
      </div>
    );

  const credentialsBody = (
    <div className={styles.stack}>
      <p className={styles.hintLine}>
        Managed databases are created without a root account, so the user below is the only way to
        log in.
      </p>
      <FormField
        label="Database"
        htmlFor="db-schema"
        required
        hint={schemaNameHint(form.datastore)}
        error={fieldError("schema")}
      >
        <Input
          id="db-schema"
          value={form.schema}
          placeholder="appdb"
          aria-invalid={fieldError("schema") ? true : undefined}
          onChange={(e) => set({ schema: e.target.value })}
        />
      </FormField>
      <FormField
        label="User"
        htmlFor="db-user"
        required
        hint={userNameHint(form.datastore)}
        error={fieldError("user")}
      >
        <Input
          id="db-user"
          value={form.user}
          placeholder="appdb_app"
          aria-invalid={fieldError("user") ? true : undefined}
          onChange={(e) => set({ user: e.target.value })}
        />
      </FormField>
      {hostApplies(form.datastore) ? (
        <FormField
          label="Host"
          htmlFor="db-host"
          required
          hint={TROVE_HOST_HINT}
          error={fieldError("host")}
        >
          <Input
            id="db-host"
            mono
            value={form.host}
            placeholder="%"
            aria-invalid={fieldError("host") ? true : undefined}
            onChange={(e) => set({ host: e.target.value })}
          />
        </FormField>
      ) : null}
      <FormField label="Password" htmlFor="db-password" required error={fieldError("password")}>
        <PasswordField
          id="db-password"
          value={form.password}
          invalid={!!fieldError("password")}
          onChange={(e) => set({ password: e.target.value })}
        />
      </FormField>
    </div>
  );

  // A configuration group is bound to ONE datastore version and can never be attached to a
  // database running another — the Attach dialog on an existing database refuses it, with the
  // reason on the row. Offering the same group for every version would let Trove accept a
  // mismatched pair (a database on version 2.0 carrying a group bound to 1.0), and detaching it
  // is then a one-way door: re-attaching is refused for the version it was never compatible
  // with.
  //
  // Matched on the version's UUID, never its display name: "1.0" repeats across datastores. A
  // group whose `versionId` is unknown is kept selectable rather than hidden — the collection
  // read can lag, and hiding a group the user is looking for is worse than letting Trove
  // answer.
  const selectedVersionId = datastore?.versions.find((v) => v.name === form.version)?.id;
  const groupOptions = [
    { value: "", label: "Default datastore configuration", disabled: false, note: "" },
    ...configurations.map((c) => {
      const mismatched =
        !!c.versionId && !!selectedVersionId && c.versionId !== selectedVersionId;
      return {
        value: c.id,
        label: c.name,
        disabled: mismatched,
        note: mismatched ? ` — for another ${form.datastore} version` : "",
      };
    }),
  ];

  const advancedBody = (
    <div className={styles.stack}>
      <FormField
        label="Configuration group"
        htmlFor="db-group"
        hint="Applies tuned parameters at create. It can be attached or detached later."
      >
        <Select
          id="db-group"
          value={form.group}
          onChange={(e) => set({ group: e.target.value })}
        >
          {groupOptions.map((o) => (
            <option key={o.value} value={o.value} disabled={o.disabled}>
              {o.label}
              {o.note}
            </option>
          ))}
        </Select>
      </FormField>
      <FormField label="Availability zone" htmlFor="db-az" required error={fieldError("az")}>
        <Select id="db-az" value={form.az} onChange={(e) => set({ az: e.target.value })}>
          {availabilityZones.map((z) => (
            <option key={z} value={z}>{z}</option>
          ))}
        </Select>
      </FormField>
    </div>
  );

  /** Open a section and scroll to it — the Summary's Edit affordance. Mirrors
   *  CreateShell's own rail navigation (sections render as `#grp-<id>`). */
  const goToSection = (id: string) => {
    setOpen((o) => ({ ...o, [id]: true }));
    requestAnimationFrame(() => {
      document.getElementById(`grp-${id}`)?.scrollIntoView({ behavior: "smooth", block: "start" });
    });
  };

  const summaryRow = (
    label: string,
    value: React.ReactNode,
    danger?: boolean,
    section?: string,
  ) => (
    <div className={styles.summaryRow} key={label}>
      <span className={styles.summaryKey}>{label}</span>
      <span className={danger ? styles.summaryValueDanger : styles.summaryValue}>{value}</span>
      {section ? (
        <button type="button" className={styles.summaryEdit} onClick={() => goToSection(section)}>
          Edit
        </button>
      ) : (
        <span />
      )}
    </div>
  );

  const networkName = networks.find((n) => n.id === form.network)?.name;
  const summaryBody = (
    <div>
      {summaryRow("Name", form.name || "Not set", !form.name.trim(), "engine")}
      {summaryRow("Engine", `${form.datastore} ${form.version}`, false, "engine")}
      {restore?.state === "ready" ? summaryRow("Backup", restore.name, false, "engine") : null}
      {summaryRow("Flavor", flavor ? flavorLabel(flavor) : "Not set", false, "size")}
      {/* Danger follows the FIELD's own rule, not a second bounds check that could read `1.5`
          as fine while the field refuses it. */}
      {summaryRow("Volume", `${volumeGb} GB`, !!fields.volume, "size")}
      {summaryRow("Network", networkName || "Not set", !form.network, "network")}
      {summaryRow(
        "User",
        (form.user.trim() || "Not set") +
          (hostApplies(form.datastore) ? `@${form.host.trim() || "?"}` : ""),
        !form.user.trim() || !form.password,
        "credentials",
      )}
      {summaryRow("Database", form.schema.trim() || "Not set", !form.schema.trim(), "credentials")}
      {summaryRow(
        "Allowed sources",
        form.cidrs.length ? form.cidrs.join(", ") : `Any address in ${networkName || "the network"}`,
        false,
        "network",
      )}
      {summaryRow(
        "Configuration",
        configurations.find((c) => c.id === form.group)?.name || "Default datastore configuration",
        false,
        "advanced",
      )}
      {summaryRow("Availability zone", form.az || "Not set", !form.az, "advanced")}
    </div>
  );

  const sectionError = (id: SectionId) =>
    showErr && sectionErrors[id as keyof typeof sectionErrors]?.length
      ? sectionErrors[id as keyof typeof sectionErrors]![0]
      : undefined;

  const sections: CreateSection[] = [
    {
      id: "engine",
      label: "Database Instance",
      subtitle: `${form.name ? clip(form.name, 36) : "name required"}  ·  ${form.datastore} ${form.version}`,
      railDescription: `${form.datastore} ${form.version}`,
      collapsible: true,
      error: sectionError("engine"),
      body: engineBody,
    },
    {
      id: "size",
      label: "Size",
      subtitle: `${flavor?.name ?? "flavor required"}  ·  ${volumeGb} GB volume`,
      railDescription: flavor?.name,
      collapsible: true,
      error: sectionError("size"),
      body: sizeBody,
    },
    {
      id: "network",
      label: "Network",
      subtitle:
        precondition === "no-networks"
          ? "no networks"
          : precondition === "none-routed"
            ? "none available"
            : `${networkName || "network required"}${
                form.cidrs.length
                  ? `  ·  ${form.cidrs.length} source range${form.cidrs.length === 1 ? "" : "s"}`
                  : "  ·  open to network"
              }`,
      railDescription:
        precondition === "no-networks" ? "none" : precondition === "none-routed" ? "blocked" : networkName,
      collapsible: true,
      error: blocked
        ? "A network with a router is required before a database can be created."
        : sectionError("network"),
      body: networkBody,
    },
    {
      id: "credentials",
      label: "Database",
      subtitle: form.schema.trim() || "database required",
      railDescription: form.schema.trim() ? clip(form.schema.trim(), 18) : undefined,
      collapsible: true,
      error: sectionError("credentials"),
      body: credentialsBody,
    },
    {
      id: "advanced",
      label: "Advanced",
      subtitle: [form.group ? "tuned" : "datastore defaults", form.az].filter(Boolean).join("  ·  "),
      railDescription: (() => {
        const g = configurations.find((c) => c.id === form.group)?.name;
        return g ? clip(g, 18) : undefined;
      })(),
      collapsible: true,
      error: sectionError("advanced"),
      body: advancedBody,
    },
    {
      id: "summary",
      label: "Summary",
      subtitle: "review before create",
      collapsible: true,
      body: summaryBody,
    },
  ];

  const footprint = (
    <CreateFootprint
      metrics={[
        gaugeMetric(flavor?.vcpus ?? 0, "vCPU"),
        gaugeMetric(flavor?.ramGb ?? 0, "GB RAM"),
        gaugeMetric(volumeGb, "GB disk"),
      ]}
    />
  );

  const banner = restore ? (
    <div className={styles.restoreBanner}>
      {restoreBlock ? (
        <InfoNote tone="warning">
          <div className={styles.restoreNoteRow}>
            <span role={restore.state === "loading" ? "status" : "alert"}>{restoreBlock}</span>
            {restore.state === "error" ? (
              <Button variant="outline" size="sm" onClick={restore.retry}>
                Retry
              </Button>
            ) : null}
          </div>
        </InfoNote>
      ) : restore.state === "ready" ? (
        <InfoNote tone="info">Restores backup {restore.name} into this new database.</InfoNote>
      ) : null}
    </div>
  ) : undefined;

  return (
    <CreateShell
      backHref="/databases"
      backLabel="Databases"
      title="Create database"
      sections={sections}
      open={open}
      onOpenChange={(id, next) => setOpen((o) => ({ ...o, [id]: next }))}
      footprint={footprint}
      banner={banner}
      ctaLabel="Create database"
      onSubmit={submit}
    />
  );
}

/* ------------------------------- the wrapper ------------------------------- */

/** `new/page.tsx` owns the session guard and the `ConsoleShell` for every
 *  create route, so this wrapper adds only data — nesting a second shell would
 *  render the whole console chrome twice. */
export function DatabasesCreateClient() {
  const pickers = useDatabaseCreatePickers();
  const launch = useDatabaseCreateLauncher();
  const restore = useRestoreSource(useSearchParams().get("backup"));
  return <DatabasesCreateScreen pickers={pickers} onSubmit={launch} restore={restore} />;
}
