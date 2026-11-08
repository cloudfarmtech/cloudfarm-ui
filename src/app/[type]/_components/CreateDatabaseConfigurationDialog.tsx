"use client";

/**
 * Create Configuration Group — single-step FormDialog, launched from the
 * `/database-configurations` header button and from the empty state's CTA
 * (both open THIS dialog; `databaseConfigurationsConfig` sets no `createHref`).
 *
 * DELIBERATELY MINIMAL: identity and datastore binding only, no parameter
 * editor. A group's parameters are set afterwards on
 * `/database-configurations/[id]`, which is the only surface that has the
 * datastore version's parameter catalogue, its type/range checks, and the
 * "this re-applies to every attached database" consequence in view. Creating a
 * bare group is a real Trove state, not a workaround — `values` may be `{}`.
 *
 * The datastore binding is IMMUTABLE after creation: no Trove route moves a
 * group to another datastore or version. That is why both selects are required
 * here rather than being deferred to the detail page like everything else.
 *
 * API semantics: see `createConfiguration` and `replaceConfiguration` in
 * src/lib/openstack/trove.ts.
 */

import * as React from "react";

import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { FormDialog, type FormDialogField } from "@/components/patterns/FormDialog";
import {
  useConfigurationDatastores,
  useCreateDatabaseConfigurationLauncher,
} from "@/hooks/use-create-database-configuration";
import { VERBS } from "@/lib/notifications";
import { useDialogResetKey } from "@/hooks/use-dialog-reset-key";
import { astralCharError, maxLengthError, requiredError } from "@/lib/validation/field-rules";

import {
  validateDatabaseConfigurationCreate,
  CONFIGURATION_NAME_MAX,
} from "../new/_lib/database-configuration-validate";

/** Trove's `configurations.description` column. */
const DESCRIPTION_MAX = 255;

interface CreateDatabaseConfigurationDialogProps {
  open: boolean;
  onClose: () => void;
}

export function CreateDatabaseConfigurationDialog({
  open,
  onClose,
}: CreateDatabaseConfigurationDialogProps) {
  // useConfigurationDatastores is a read hook — stays in this wrapper so a
  // reopen does not flash the datastore list back to "loading".
  const datastoresPicker = useConfigurationDatastores();
  const resetKey = useDialogResetKey(open);
  return (
    <CreateDatabaseConfigurationDialogBody
      key={resetKey}
      open={open}
      onClose={onClose}
      datastoresPicker={datastoresPicker}
    />
  );
}

function CreateDatabaseConfigurationDialogBody({
  open,
  onClose,
  datastoresPicker,
}: CreateDatabaseConfigurationDialogProps & {
  datastoresPicker: ReturnType<typeof useConfigurationDatastores>;
}) {
  const { launch } = useCreateDatabaseConfigurationLauncher();
  const { datastores, isLoading } = datastoresPicker;

  const [name, setName] = React.useState("");
  const [description, setDescription] = React.useState("");
  const [datastore, setDatastore] = React.useState("");
  const [versionId, setVersionId] = React.useState("");
  const [touched, setTouched] = React.useState(false);
  // DialogShell auto-focuses the first control, so the blur fired by the user's
  // FIRST click elsewhere is not a user signal — see CreateRouterDialog for the
  // full reasoning. Only a field the user pressed or typed in is "touched" on
  // blur; submit marks it regardless.
  const [engaged, setEngaged] = React.useState(false);

  const versions = React.useMemo(
    () => datastores.find((d) => d.name === datastore)?.versions ?? [],
    [datastores, datastore],
  );

  // Preselect the newest version whenever the datastore changes: `versions` is
  // already sorted newest-first, and a single-version datastore would otherwise
  // force a pointless second choice. The user can still change it.
  React.useEffect(() => {
    setVersionId(versions[0]?.id ?? "");
  }, [versions]);

  const v = validateDatabaseConfigurationCreate({ name, datastore, versionId });

  // STATED, not silently applied. A bare `maxLength={64}` on Name or a
  // server-side cut of Description would create the group with a shortened
  // value and nothing on screen would say so, so both caps are rules with a
  // message.
  //
  // The create validator owns Trove's "must contain a letter or a number"
  // rule; its required and length branches are superseded by the shared rules
  // ahead of it in the chain, so only that branch can still surface here.
  const nameRule =
    maxLengthError(name, CONFIGURATION_NAME_MAX, "Name") ??
    astralCharError(name, "Name") ??
    (v.nameBad && name.trim() ? "Name must contain a letter or a number" : undefined);
  const nameEmpty = requiredError(name, "Name");
  const nameError = (touched ? nameEmpty : undefined) ?? nameRule;
  const descriptionError =
    maxLengthError(description, DESCRIPTION_MAX, "Description") ??
    astralCharError(description, "Description");

  const blockedReason =
    nameEmpty ??
    nameRule ??
    descriptionError ??
    (v.datastoreBad ? "Select a datastore" : v.versionBad ? "Select a version" : undefined);
  const formInvalid = !!blockedReason;

  const submit = () => {
    if (formInvalid) { setTouched(true); return; }
    launch({ name, description, datastore, versionId });
    onClose();
  };

  const identityFields: FormDialogField[] = [
    {
      id: "cf-dbconfig-name",
      label: "Name",
      required: true,
      error: nameError,
      control: (
        <Input
          id="cf-dbconfig-name"
          value={name}
          aria-invalid={!!nameError || undefined}
          aria-describedby={nameError ? "cf-dbconfig-name-error" : undefined}
          onPointerDown={() => setEngaged(true)}
          onChange={(e) => { setEngaged(true); setName(e.target.value); }}
          onBlur={() => { if (engaged) setTouched(true); }}
        />
      ),
    },
    {
      id: "cf-dbconfig-desc",
      label: "Description",
      error: descriptionError,
      control: (
        <Textarea
          id="cf-dbconfig-desc"
          rows={2}
          value={description}
          placeholder="What this group tunes (optional)"
          aria-invalid={!!descriptionError || undefined}
          aria-describedby={descriptionError ? "cf-dbconfig-desc-error" : undefined}
          onChange={(e) => setDescription(e.target.value)}
        />
      ),
    },
  ];

  // The datastore binding is set once and never again — no Trove route moves a
  // group to another datastore or version — so both are required, and they get
  // their own titled group rather than trailing the identity fields.
  const datastoreFields: FormDialogField[] = [
    {
      id: "cf-dbconfig-datastore",
      label: "Datastore",
      required: true,
      control: (
        <Select
          id="cf-dbconfig-datastore"
          value={datastore}
          disabled={isLoading}
          onChange={(e) => setDatastore(e.target.value)}
        >
          <option value="">{isLoading ? "Loading…" : "Select a datastore"}</option>
          {datastores.map((d) => <option key={d.name} value={d.name}>{d.name}</option>)}
        </Select>
      ),
    },
    {
      id: "cf-dbconfig-version",
      label: "Version number",
      required: true,
      control: (
        <Select
          id="cf-dbconfig-version"
          value={versionId}
          disabled={!datastore}
          onChange={(e) => setVersionId(e.target.value)}
        >
          {/* "Select a version", not "Select a datastore first": the field is
              already disabled, which is what says it is waiting, and every unfilled
              picker carries the same "Select a <thing>" placeholder. */}
          {!versionId ? <option value="">Select a version</option> : null}
          {versions.map((ver) => <option key={ver.id} value={ver.id}>{ver.name}</option>)}
        </Select>
      ),
    },
  ];

  return (
    <FormDialog
      open={open}
      onOpenChange={(o) => { if (!o) onClose(); }}
      verb={VERBS.create}
      resourceType="database-configurations"
      size="standard"
      submit={{ disabled: formInvalid, disabledReason: blockedReason }}
      keepOpenOnSubmit
      note="The group is created empty. Add parameters from its page. The datastore and version can’t be changed afterwards."
      onSubmit={submit}
      groups={[
        { fields: identityFields },
        { title: "Datastore", columns: 2, fields: datastoreFields },
      ]}
    />
  );
}
