"use client";

/**
 * database-configuration-detail-dialogs.tsx — the FormDialogs on
 * `/database-configurations/[id]`. Confirms (remove parameter, delete group) are
 * plain `ConfirmDialog`s and stay inline in the screen.
 *
 * Both dialogs are `standard` (520): one narrow column of short fields. That is
 * deliberately `standard`, not the `narrow` tier that docs/UI-CONVENTIONS.md,
 * "Dialogs and destructive actions" assigns to short single-column forms.
 *
 * The re-apply note is on the parameter WRITES (set, edit, remove) and on
 * nothing else. Every one of them re-applies the group to each attached database
 * and, when the group holds a restart-required parameter, leaves it needing a
 * restart — a consequence the user cannot infer from the Restart column, which
 * is per-parameter while Trove decides over the whole group. Edit details, which
 * changes no parameter, still carries none.
 */

import * as React from "react";

import { useLatestRef } from "@/hooks/use-latest-ref";

import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import {
  FormDialog,
  ChoiceList,
  type FormDialogField,
  type ChoiceListOption,
} from "@/components/patterns/FormDialog";
import type { HintTone } from "@/components/patterns/hint-tone";
import { VERBS } from "@/lib/notifications";
import type { TroveVersionParameter } from "@/lib/openstack/trove";
import {
  validateParameterValue,
  coerceParameterValue,
  boundForDisplay,
  validateConfigurationName,
} from "@/app/[type]/new/_lib/database-configuration-validate";

import type { DatabaseConfigurationDetailView } from "./database-configuration-detail-view";

/**
 * Whether a write will leave the attached databases needing a restart.
 *
 * Trove evaluates this over the WHOLE resulting parameter set, not over the
 * parameter being touched: `does_configuration_need_restart` loops every item in
 * the group and returns true on the first `restart_required`. So once a group
 * holds one restart-required parameter, every subsequent write — even changing
 * an unrelated dynamic parameter — leaves each attached instance at
 * `RESTART_REQUIRED`. Warning only when the EDITED parameter is restart-required
 * would therefore be wrong most of the time.
 */
export function willNeedRestart(
  resulting: readonly { restartRequired: boolean | null }[],
): boolean {
  return resulting.some((p) => p.restartRequired === true);
}

/**
 * The re-apply consequence shown on a parameter write or remove.
 *
 * `count` must be the ATTACHED-DATABASE count. It is `null` when unknown, and an
 * unknown count is never rendered as `0` — that would read as "this affects
 * nothing" when it may affect everything. The restart sentence appears only when
 * the group actually holds a restart-required parameter.
 */
export function reapplyNote(count: number | null, needsRestart: boolean): string {
  if (count === 0) {
    return "No database uses this group yet, so nothing changes until one does.";
  }
  const restart = needsRestart
    ? " Restart each database for the change to take effect."
    : "";
  if (count == null) {
    return `This reapplies the group to its databases.${restart}`;
  }
  const noun = count === 1 ? "database" : "databases";
  return `This reapplies the group to ${count} ${noun}.${restart}`;
}

/** Consequence tone — warning only when a restart is actually coming. */
export function reapplyTone(
  count: number | null,
  needsRestart: boolean,
): HintTone {
  return count === 0 ? "info" : needsRestart ? "warning" : "info";
}

/**
 * The catalogue's own constraint, in its own vocabulary — `integer · 1 – 65535`.
 *
 * Each side is decided on its own. A bound that cannot be printed truthfully is
 * dropped — MariaDB's `innodb_open_files` declares 2^63-1, which `JSON.parse`
 * has already rounded, and printing that states a limit nobody enforces — but
 * dropping BOTH sides over one bad one would hide a constraint that is enforced
 * anyway.
 */
export function parameterMeta(spec: TroveVersionParameter | null): string | undefined {
  if (!spec) return undefined;
  const min = boundForDisplay(spec.min);
  const max = boundForDisplay(spec.max);
  if (min != null && max != null) return `${spec.type} · ${min} – ${max}`;
  // A bound the catalogue declares is ENFORCED whether or not it can be shown,
  // so showing the half we can beats falling back to a bare type name and
  // letting the user meet "Minimum is 10" only after typing 5. The other half
  // is omitted rather than guessed: `innodb_open_files` declares 2^63-1, which
  // `JSON.parse` has already rounded, and printing that states a limit nobody
  // enforces.
  if (min != null) return `${spec.type} · min ${min}`;
  if (max != null) return `${spec.type} · max ${max}`;
  return spec.type;
}

/* ---------------------------- edit name/description ------------------------ */

export function EditConfigurationDetailsDialog({
  view,
  open,
  pending,
  onClose,
  onSubmit,
}: {
  view: DatabaseConfigurationDetailView;
  open: boolean;
  /** The write is in flight — see `SetParameterDialog`. */
  pending?: boolean;
  onClose: () => void;
  onSubmit: (v: { name: string; description: string }) => void;
}) {
  const [name, setName] = React.useState(view.name);
  const [description, setDescription] = React.useState(view.description);

  React.useEffect(() => {
    if (!open) return;
    setName(view.name);
    setDescription(view.description);
  }, [open, view.name, view.description]);

  const nameCheck = validateConfigurationName(name);

  return (
    <FormDialog
      open={open}
      onOpenChange={(o) => { if (!o) onClose(); }}
      verb={VERBS.edit}
      resourceType="database-configurations"
      size="standard"
      submit={{ disabled: nameCheck.bad, disabledReason: nameCheck.reason || undefined }}
      keepOpenOnSubmit
      pending={pending}
      onSubmit={() => { if (!nameCheck.bad) onSubmit({ name, description }); }}
      groups={[{
        fields: [
          {
            id: "cf-dbconfig-edit-name",
            label: "Name",
            required: true,
            // No `maxLength`: the attribute would silently swallow every
            // character past the cap, so the validator's own length branch could
            // never fire and the user would never be told their name had been
            // shortened. Create configuration group omits it for the same
            // reason, so create and rename state the same rule.
            error: nameCheck.bad ? nameCheck.reason : undefined,
            control: (
              <Input
                id="cf-dbconfig-edit-name"
                value={name}
                aria-invalid={nameCheck.bad || undefined}
                aria-describedby={nameCheck.bad ? "cf-dbconfig-edit-name-error" : undefined}
                onChange={(e) => setName(e.target.value)}
              />
            ),
          },
          {
            id: "cf-dbconfig-edit-desc",
            label: "Description",
            // Always shown, not only while clearing: the constraint belongs to
            // the field, and a hint that appears mid-edit reads as an error the
            // user just caused.
            hint: "A description can be changed but not removed. Leaving this empty keeps the current one.",
            control: (
              <Textarea
                id="cf-dbconfig-edit-desc"
                rows={2}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
              />
            ),
          },
        ],
      }]}
    />
  );
}

/* ------------------------------ set a parameter ---------------------------- */

export interface SetParameterSubmit {
  name: string;
  value: string | number | boolean;
}

/**
 * Set a parameter — one dialog, two shapes.
 *
 * SET (`editing` null): a `ChoiceList` over the datastore version's catalogue.
 * That control is the FormDialog contract's single-choice picker (the Combobox
 * plus the three picker states), and it is required here twice over: the
 * catalogue runs to hundreds of parameters on MariaDB, and the value
 * must come FROM the list, because a hand-typed name with the wrong casing passes
 * Trove's case-insensitive validation, is stored verbatim, and then permanently
 * 404s every later write on the group.
 *
 * EDIT (`editing` set): Parameter, Type and Allowed range render as `locked`
 * fields — the contract for a value that is immutable here — and only
 * Value is editable. A parameter cannot be renamed: that would be a remove plus a
 * set, i.e. a full PUT, and is not offered as one action.
 *
 * "Set", not "Add": the write is a PATCH upsert, so one call both creates and
 * changes, and the user cannot tell which it was.
 */
export function SetParameterDialog({
  view,
  catalogue,
  catalogueLoading,
  editing,
  open,
  pending,
  appliedCount,
  onClose,
  onSubmit,
}: {
  view: DatabaseConfigurationDetailView;
  catalogue: TroveVersionParameter[];
  /** The catalogue read is in flight — the picker shows its loading state
   *  rather than claiming there is nothing to select. */
  catalogueLoading?: boolean;
  /** Parameter name being changed, or null when setting a new one. */
  editing: string | null;
  open: boolean;
  /** The write is in flight. Holds the dialog open across the round trip so a
   *  rejection lands on the form the user filled in, not on an empty screen. */
  pending?: boolean;
  /** Attached-database count, or `null` while unknown — for the re-apply note.
   *  Never substitute 0: that reads as "this affects nothing". */
  appliedCount?: number | null;
  onClose: () => void;
  onSubmit: (v: SetParameterSubmit) => void;
}) {
  const existing = React.useMemo(
    () => new Set(view.parameters.map((p) => p.name)),
    [view.parameters],
  );

  // Only parameters the group does not already hold — an existing one is changed
  // from its own row, not set again. Sorted by name: the endpoint returns DB
  // order, which is arbitrary to someone scanning a list of hundreds.
  const options = React.useMemo<ChoiceListOption[]>(
    () => catalogue
      .filter((p) => !existing.has(p.name))
      .slice()
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((p) => ({ value: p.name, title: p.name, description: parameterMeta(p) })),
    [catalogue, existing],
  );

  const editingRow = React.useMemo(
    () => (editing ? view.parameters.find((p) => p.name === editing) ?? null : null),
    [editing, view.parameters],
  );

  const [param, setParam] = React.useState(editing ?? "");
  const [value, setValue] = React.useState("");

  // Latest row, read by the seed effect without becoming a dependency of it.
  const rowRef = useLatestRef(editingRow);

  React.useEffect(() => {
    if (!open) return;
    setParam(editing ?? "");
    // A MASKED value opens EMPTY. `***` is not the stored value, and pre-filling
    // it would invite submitting the mask back as though it were data.
    setValue(rowRef.current && !rowRef.current.masked ? rowRef.current.value : "");
    // Seeds ONCE per opening. `editingRow` is deliberately NOT a dependency: it
    // is derived from `view.parameters`, whose identity changes on every
    // background refetch, so depending on it would re-run this effect mid-edit
    // and wipe the user's in-progress selection back to "". A refetch can land
    // between choosing a parameter and submitting; a mock that resolves
    // instantly never reproduces it.
    // `rowRef` is a ref object with a stable identity — listing it satisfies the
    // dependency check without re-running the seed.
  }, [open, editing, rowRef]);

  const spec = React.useMemo(
    () => catalogue.find((p) => p.name === param) ?? null,
    [catalogue, param],
  );
  const check = validateParameterValue(value, spec);

  const noOptions = !editing && options.length === 0;
  const blockedReason = !param
    ? "Pick a parameter first"
    : !value.trim()
      ? "A parameter needs a value"
      : check.invalid
        ? check.reason
        : "";

  const fields: FormDialogField[] = editing
    ? [
        { id: "cf-dbconfig-param", label: "Parameter", locked: true, mono: true, value: param },
        { id: "cf-dbconfig-type", label: "Type", locked: true, value: editingRow?.type ?? "—" },
        {
          id: "cf-dbconfig-range",
          label: "Allowed range",
          locked: true,
          value: parameterMeta(spec) ?? "—",
        },
      ]
    : [
        {
          id: "cf-dbconfig-param",
          label: "Parameter",
          required: true,
          control: (
            <ChoiceList
              id="cf-dbconfig-param"
              value={param}
              options={options}
              state={catalogueLoading ? "loading" : noOptions ? "empty" : "ready"}
              placeholder="Search parameters…"
              emptyMessage="No parameters left to set."
              onChange={(next) => { setParam(next); setValue(""); }}
            />
          ),
        },
      ];

  fields.push({
    id: "cf-dbconfig-param-value",
    label: "Value",
    required: true,
    // The catalogue's own type and range — the constraint Trove will enforce, in
    // its own vocabulary. Only on the SET shape: the edit shape renders both as
    // locked fields above.
    hint: !editing && param ? parameterMeta(spec) : undefined,
    error: value.trim() && check.invalid ? check.reason : undefined,
    control: (
      <Input
        id="cf-dbconfig-param-value"
        value={value}
        mono
        aria-invalid={(value.trim() !== "" && check.invalid) || undefined}
        onChange={(e) => setValue(e.target.value)}
      />
    ),
  });

  // What the group will hold AFTER this write — the set Trove evaluates. A SET
  // adds a row that is not in the view yet; an EDIT changes a value and leaves
  // membership alone. Restart is a property of the whole resulting set, so a
  // dynamic parameter still needs a restart when the group holds a static one.
  const resulting = React.useMemo(
    () =>
      editing || !spec
        ? view.parameters
        : [...view.parameters, { restartRequired: spec.restart_required ?? null }],
    [editing, spec, view.parameters],
  );
  const needsRestart = willNeedRestart(resulting);

  return (
    <FormDialog
      open={open}
      onOpenChange={(o) => { if (!o) onClose(); }}
      verb={editing ? VERBS.edit : VERBS.set}
      resourceType="parameter"
      size="standard"
      submit={{ disabled: !!blockedReason, disabledReason: blockedReason || undefined }}
      keepOpenOnSubmit
      pending={pending}
      // The consequence the user is about to cause, before they cause it. A
      // Restart column reading "No" on the edited row is not the answer, because
      // Trove decides over the whole group.
      note={param ? reapplyNote(appliedCount ?? null, needsRestart) : undefined}
      noteTone={reapplyTone(appliedCount ?? null, needsRestart)}
      onSubmit={() => {
        if (blockedReason) return;
        onSubmit({ name: param, value: coerceParameterValue(value, spec) });
      }}
      groups={[{ fields }]}
    />
  );
}
