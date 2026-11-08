"use client";

/**
 * CreateDatabaseBackupDialog — `POST /backups` from `/database-backups`.
 *
 * Stays open until Trove ACCEPTS the write (`keepOpenOnSubmit`): the parent
 * closes it on success and hands a rejection back as `submitError`, so a 422
 * lands on the form the operator filled in.
 *
 * The database picker lists every database. One Trove would refuse is shown
 * DISABLED with its reason rather than hidden — the backup create runs the
 * same action gate as restart/resize (see `instanceAction` in
 * src/lib/openstack/trove.ts).
 */

import * as React from "react";

import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { FormDialog, type FormDialogField } from "@/components/patterns/FormDialog";
import { VERBS } from "@/lib/notifications";
import { useDialogResetKey } from "@/hooks/use-dialog-reset-key";
import { astralCharError, maxLengthError, requiredError } from "@/lib/validation/field-rules";
import type { TroveInstance, CreateBackupInput } from "@/lib/openstack/trove";

import { TROVE_INSTANCE_STATUS } from "./database-config";
import { defaultBackupName } from "../[id]/_components/databases-detail-view";

/** Trove's `non_empty_string`: 1–255 characters. */
export const BACKUP_NAME_MAX = 255;
export const BACKUP_DESCRIPTION_MAX = 255;
const HAS_ALNUM = /[0-9a-zA-Z]/;

/** Statuses that pass Trove's action gate. `RESTART_REQUIRED` is not a lock. */
const BACKUP_READY = new Set(["ACTIVE", "HEALTHY", "RESTART_REQUIRED"]);

/** Why a database can't be backed up now, as a lowercase fragment, or `null`. */
export function backupSourceBlock(instance: Pick<TroveInstance, "status">): string | null {
  if (BACKUP_READY.has(instance.status)) return null;
  if (instance.status === "BACKUP") return "a backup is already running";
  const label = TROVE_INSTANCE_STATUS[instance.status]?.label ?? instance.status;
  return `unavailable while ${label.toLowerCase()}`;
}

/** Trove's `non_empty_string` for a name or description: at most 255
 *  characters, at least one letter or digit. Empty is left to the required
 *  rule (name) or omitted from the body (description). */
function troveStringError(value: string, max: number, label: string): string | undefined {
  return (
    maxLengthError(value, max, label) ??
    astralCharError(value, label) ??
    (value.trim() && !HAS_ALNUM.test(value) ? `${label} must contain a letter or a number` : undefined)
  );
}

export function backupNameError(name: string): string | undefined {
  return troveStringError(name, BACKUP_NAME_MAX, "Name");
}

export function backupDescriptionError(description: string): string | undefined {
  return troveStringError(description, BACKUP_DESCRIPTION_MAX, "Description");
}

interface CreateDatabaseBackupDialogProps {
  open: boolean;
  onClose: () => void;
  instances: TroveInstance[];
  instancesLoading: boolean;
  instancesError: boolean;
  pending: boolean;
  /** Trove's rejection, already phrased for the form. */
  submitError: string | null;
  onCreate: (input: CreateBackupInput) => void;
}

export function CreateDatabaseBackupDialog(props: CreateDatabaseBackupDialogProps) {
  const resetKey = useDialogResetKey(props.open);
  return <CreateDatabaseBackupDialogBody key={resetKey} {...props} />;
}

function CreateDatabaseBackupDialogBody({
  open,
  onClose,
  instances,
  instancesLoading,
  instancesError,
  pending,
  submitError,
  onCreate,
}: CreateDatabaseBackupDialogProps) {
  const [instanceId, setInstanceId] = React.useState("");
  const [name, setName] = React.useState("");
  // Once the operator types a name, picking another database must not replace it.
  const [nameEdited, setNameEdited] = React.useState(false);
  const [description, setDescription] = React.useState("");
  const [type, setType] = React.useState<"full" | "incremental">("full");
  const [touched, setTouched] = React.useState(false);

  const sorted = React.useMemo(
    () => [...instances].sort((a, b) => a.name.localeCompare(b.name)),
    [instances],
  );

  const pickInstance = (id: string) => {
    setInstanceId(id);
    const picked = instances.find((i) => i.id === id);
    if (picked && !nameEdited) setName(defaultBackupName(picked.name));
  };

  const nameRule = backupNameError(name);
  const nameEmpty = requiredError(name, "Name");
  const nameError = (touched ? nameEmpty : undefined) ?? nameRule;
  const descriptionError = backupDescriptionError(description);

  const blockedReason =
    (instanceId ? undefined : "Select a database") ?? nameEmpty ?? nameRule ?? descriptionError;

  const submit = () => {
    if (blockedReason) {
      setTouched(true);
      return;
    }
    onCreate({
      instance: instanceId,
      name: name.trim(),
      description,
      incremental: type === "incremental",
    });
  };

  const placeholder = instancesLoading
    ? "Loading…"
    : instancesError
      ? "Couldn’t load databases"
      : sorted.length === 0
        ? "No databases in this project"
        : "Select a database";

  const fields: FormDialogField[] = [
    {
      id: "cf-dbbackup-source",
      label: "Database",
      required: true,
      control: (
        <Select
          id="cf-dbbackup-source"
          value={instanceId}
          disabled={instancesLoading || sorted.length === 0}
          onChange={(e) => pickInstance(e.target.value)}
        >
          <option value="">{placeholder}</option>
          {sorted.map((i) => {
            const block = backupSourceBlock(i);
            return (
              <option key={i.id} value={i.id} disabled={!!block}>
                {block ? `${i.name} — ${block}` : i.name}
              </option>
            );
          })}
        </Select>
      ),
    },
    {
      id: "cf-dbbackup-name",
      label: "Name",
      required: true,
      error: nameError,
      control: (
        <Input
          id="cf-dbbackup-name"
          value={name}
          aria-invalid={!!nameError || undefined}
          aria-describedby={nameError ? "cf-dbbackup-name-error" : undefined}
          onChange={(e) => {
            setNameEdited(true);
            setName(e.target.value);
          }}
        />
      ),
    },
    {
      id: "cf-dbbackup-type",
      label: "Type",
      hint:
        type === "incremental"
          ? "Stores only the changes since the database’s latest completed backup. Without one, a full backup is made."
          : undefined,
      control: (
        <Select
          id="cf-dbbackup-type"
          value={type}
          onChange={(e) => setType(e.target.value as "full" | "incremental")}
        >
          <option value="full">Full</option>
          <option value="incremental">Incremental</option>
        </Select>
      ),
    },
    {
      id: "cf-dbbackup-desc",
      label: "Description",
      error: descriptionError,
      control: (
        // One line: Trove's pattern refuses a line break.
        <Input
          id="cf-dbbackup-desc"
          value={description}
          aria-invalid={!!descriptionError || undefined}
          aria-describedby={descriptionError ? "cf-dbbackup-desc-error" : undefined}
          onChange={(e) => setDescription(e.target.value)}
        />
      ),
    },
  ];

  return (
    <FormDialog
      open={open}
      onOpenChange={(o) => {
        if (!o) onClose();
      }}
      verb={VERBS.create}
      resourceType="database-backups"
      size="wide"
      submit={{ disabled: !!blockedReason, disabledReason: blockedReason }}
      keepOpenOnSubmit
      pending={pending}
      error={submitError}
      note="The backup runs against the live database; performance may dip while it copies."
      onSubmit={submit}
      groups={[{ fields }]}
    />
  );
}
