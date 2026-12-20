"use client";

/**
 * databases-detail-dialogs.tsx — FormDialog field schemas for the Managed
 * Database detail screen. This file only says which fields exist and what the
 * submit sends; the dialog owns chrome, grid, required marks and per-field
 * errors (mirrors load-balancers-detail-dialogs.tsx).
 */

import * as React from "react";
import { useQuery } from "@tanstack/react-query";

import { Input } from "@/components/ui/input";
import { IconButton } from "@/components/ui/icon-button";
import { Glyph } from "@/components/icons";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { TransferList } from "@/components/ui/transfer-list";
import {
  FormDialog,
  ChoiceList,
  NumberStepper,
  PickerState,
  type FormDialogField,
} from "@/components/patterns/FormDialog";
import { TagField } from "@/components/ui/tag-field";
import { VERBS } from "@/lib/notifications";
import { requiredError, TROVE_HOST_HINT, troveHostError } from "@/lib/validation/field-rules";
import { useScope } from "@/hooks/use-overview";
import { useDatabaseReplicaNetworks } from "@/hooks/use-create-database";
import { useDialogResetKey } from "@/hooks/use-dialog-reset-key";
import * as trove from "@/lib/openstack/trove";
import { TROVE_MAX_VOLUME_GB } from "@/lib/openstack/trove-limits";
import { backupNameError } from "@/app/[type]/_components/_lib/database-backup-rules";
import { configurationFitsInstance, defaultBackupName, type DatabaseDetailView } from "./databases-detail-view";
import { accessDiff, userUpdateBody } from "./database-user-edit";
import {
  hostApplies, schemaNameHint, schemaNameLengthError, userNameHint, userNameLengthError,
} from "@/app/[type]/new/_lib/databases-create-form";
import { qk } from "@/lib/query-keys";
import dbStyles from "./databases-detail.module.css";
import type {
  ResizeValues, AccessValues, CreateReplicaValues, AddUserValues, UserRef,
} from "@/hooks/use-database-detail-actions";

/** Fills the Add User password field on demand. The value is the operator's
 *  from the moment it appears — it is shown in the field, not generated behind
 *  their back, because nothing can read a database user's password back. */
function generatePassword(): string {
  const bytes = new Uint8Array(18);
  crypto.getRandomValues(bytes);
  return btoa(String.fromCharCode(...bytes)).replace(/[+/=]/g, "").slice(0, 20);
}

/** The password field's input with the generate affordance INSIDE it, the way
 *  `CopyButton floating` sits on the surface it copies from: a control that acts
 *  on this one value belongs on it, not beside it competing with the dialog's
 *  own buttons. Lucide `dices` — "roll me a new one" — and it keeps a real
 *  accessible name, since an icon alone is not a label. */
function PasswordInput({ id, value, onChange }: { id: string; value: string; onChange: (v: string) => void }) {
  return (
    <div className={dbStyles.passwordRow}>
      <Input id={id} mono value={value} onChange={(e) => onChange(e.target.value)} />
      <IconButton
        className={dbStyles.passwordGenerate}
        size="sm"
        variant="ghost"
        label="Generate a password"
        onClick={() => onChange(generatePassword())}
      >
        <Glyph name="dices" size={16} strokeWidth={1.7} />
      </IconButton>
    </div>
  );
}

/** Shown, not masked: Trove has no read-back for a database user's password, so
 *  the field is the one moment it exists anywhere the operator can see it. */
const PASSWORD_HINT = "Copy it now — a database password cannot be read back afterwards.";

/* ------------------------------- picker reads ------------------------------ */

function usePickerState<T>(
  data: T[] | undefined,
  isLoading: boolean,
  isError: boolean,
): "ready" | "loading" | "error" {
  if (data) return "ready";
  if (isError) return "error";
  return "loading";
}

/** Datastore-version-associated flavor list — the correct resize-picker source,
 *  not the flat `/flavors` list. */
function useFlavorOptions(datastore: string, versionId: string | undefined, open: boolean) {
  const { projectId, region } = useScope();
  const q = useQuery({
    queryKey: ["database-detail", "flavor-options", projectId, region, datastore, versionId],
    enabled: open && !!versionId,
    queryFn: () => trove.listAssociatedFlavors(datastore, versionId!),
  });
  return { flavors: q.data?.flavors ?? [], state: usePickerState(q.data?.flavors, q.isLoading, q.isError), retry: () => void q.refetch() };
}


function useConfigurationOptions(open: boolean) {
  const { projectId, region } = useScope();
  const q = useQuery({
    queryKey: ["database-detail", "configuration-options", projectId, region],
    enabled: open,
    queryFn: () => trove.listConfigurations(),
  });
  return { configurations: q.data?.configurations ?? [], state: usePickerState(q.data?.configurations, q.isLoading, q.isError), retry: () => void q.refetch() };
}

/* ---------------------------------- resize ---------------------------------- */

export function ResizeDialog({
  view, open, onClose, onSubmit,
}: {
  view: DatabaseDetailView;
  open: boolean;
  onClose: () => void;
  onSubmit: (v: ResizeValues) => void;
}) {
  // useFlavorOptions is a read hook with its own loading state — it stays in
  // this wrapper so reopening the dialog does not flash it back to "loading".
  const picker = useFlavorOptions(view.datastoreType, view.versionNumber ?? undefined, open);
  const resetKey = useDialogResetKey(open);
  return (
    <ResizeDialogBody key={resetKey} view={view} open={open} onClose={onClose} onSubmit={onSubmit} picker={picker} />
  );
}

function ResizeDialogBody({
  view, open, onClose, onSubmit, picker,
}: {
  view: DatabaseDetailView;
  open: boolean;
  onClose: () => void;
  onSubmit: (v: ResizeValues) => void;
  picker: ReturnType<typeof useFlavorOptions>;
}) {
  const [flavorStrId, setFlavorStrId] = React.useState(view.flavorStrId ?? "");
  const [volumeSize, setVolumeSize] = React.useState(view.volumeSize ?? 100);
  const { flavors, state, retry } = picker;
  const currentSize = view.volumeSize ?? 100;
  const canSubmit = !!flavorStrId && volumeSize >= currentSize;

  return (
    <FormDialog
      open={open}
      onOpenChange={(o) => { if (!o) onClose(); }}
      // `narrow` (480px) — the width for a form that is one column of short
      // fields. `wide` is written for a form with sections; these five carry a
      // handful of inputs and would leave most of the panel empty.
      verb={VERBS.resize}
      resourceType="databases"
      size="narrow"
      note="The database restarts to apply a new flavor, and volume size can only grow."
      noteTone="warning"
      submit={{ disabled: !canSubmit }}
      onSubmit={() => onSubmit({ flavorStrId, volumeSize })}
      groups={[
        {
          title: "Compute",
          fields: [
            {
              id: "flavor",
              label: "Flavor",
              required: true,
              control: (
                <ChoiceList
                  id="flavor"
                  state={state}
                  onRetry={retry}
                  value={flavorStrId}
                  onChange={setFlavorStrId}
                  options={flavors.map((f) => ({
                    value: f.str_id,
                    title: f.name,
                    description: f.vcpus != null ? `${f.vcpus} vCPU · ${Math.round(f.ram / 1024)} GB` : undefined,
                  }))}
                />
              ),
            },
          ],
        },
        {
          title: "Storage",
          fields: [
            {
              id: "volume",
              label: "Volume size",
              hint: `Currently ${currentSize} GB, ${view.volumeUsed ?? 0} GB used. Shrinking is not possible; ${TROVE_MAX_VOLUME_GB} GB is the maximum.`,
              control: (
                <NumberStepper id="volume" value={volumeSize} min={currentSize} max={TROVE_MAX_VOLUME_GB} step={10} unit="GB" onChange={setVolumeSize} />
              ),
            },
          ],
        },
      ]}
    />
  );
}

/* --------------------------------- upgrade ---------------------------------- */

/**
 * Upgrade — picks the target version and hands off to a confirm; it writes
 * nothing itself. The versions are `upgradeTargets`, already narrowed to the
 * newer active ones this database can take, so the list is the whole gate on
 * direction. The datastore list is the screen's read, which is why the picker's
 * state comes in as a prop.
 */
export function UpgradeDialog(props: {
  view: DatabaseDetailView;
  targets: trove.TroveDatastoreVersion[];
  /** The database can no longer be upgraded (it went busy, or a replica
   *  changed). Held live by the screen, so a dialog opened before that holds. */
  blocked: boolean;
  blockedReason?: string;
  state: "ready" | "loading" | "error";
  onRetry: () => void;
  open: boolean;
  onClose: () => void;
  onSubmit: (version: { id: string; name: string }) => void;
}) {
  const resetKey = useDialogResetKey(props.open);
  return <UpgradeDialogBody key={resetKey} {...props} />;
}

function UpgradeDialogBody({
  view, targets, blocked, blockedReason, state, onRetry, open, onClose, onSubmit,
}: {
  view: DatabaseDetailView;
  targets: trove.TroveDatastoreVersion[];
  blocked: boolean;
  blockedReason?: string;
  state: "ready" | "loading" | "error";
  onRetry: () => void;
  open: boolean;
  onClose: () => void;
  onSubmit: (version: { id: string; name: string }) => void;
}) {
  const [versionId, setVersionId] = React.useState("");
  const picked = targets.find((v) => v.id === versionId);
  const pickerState = state === "ready" && targets.length === 0 ? "empty" : state;
  return (
    <FormDialog
      open={open}
      onOpenChange={(o) => { if (!o) onClose(); }}
      verb={VERBS.upgrade}
      resourceType="databases"
      size="narrow"
      submit={{ disabled: !picked || blocked, disabledReason: blocked ? blockedReason : undefined }}
      onSubmit={() => { if (picked && !blocked) onSubmit({ id: picked.id, name: picked.name }); }}
      groups={[{
        fields: [{
          id: "upgrade-version",
          label: "Version",
          required: true,
          hint: `Currently ${view.datastoreType} ${view.datastoreVersion}. Only newer versions are offered${view.role === "primary" ? ", up to the version its replicas run" : ""}.`,
          control: (
            <ChoiceList
              id="upgrade-version"
              state={pickerState}
              onRetry={onRetry}
              emptyMessage={`No newer ${view.datastoreType} version is available.`}
              value={versionId}
              onChange={setVersionId}
              options={targets.map((v) => ({
                value: v.id,
                title: v.name,
                description: v.version && v.version !== v.name ? v.version : undefined,
              }))}
            />
          ),
        }],
      }]}
    />
  );
}

/* ---------------------------------- name ------------------------------------ */

export function EditNameDialog(props: {
  view: DatabaseDetailView;
  open: boolean;
  onClose: () => void;
  onSubmit: (name: string) => void;
}) {
  const resetKey = useDialogResetKey(props.open);
  return <EditNameDialogBody key={resetKey} {...props} />;
}

function EditNameDialogBody({
  view, open, onClose, onSubmit,
}: {
  view: DatabaseDetailView;
  open: boolean;
  onClose: () => void;
  onSubmit: (name: string) => void;
}) {
  const [name, setName] = React.useState(view.name);
  const canSubmit = name.trim().length > 0;
  return (
    <FormDialog
      open={open}
      onOpenChange={(o) => { if (!o) onClose(); }}
      verb={VERBS.edit}
      resourceType="databases"
      size="narrow"
      submit={{ disabled: !canSubmit, disabledReason: "A database needs a name" }}
      onSubmit={() => onSubmit(name.trim())}
      groups={[{ fields: [{ id: "nm", label: "Name", required: true, control: <Input id="nm" value={name} onChange={(e) => setName(e.target.value)} /> }] }]}
    />
  );
}

/* --------------------------------- access ------------------------------------ */

export function EditAccessDialog(props: {
  view: DatabaseDetailView;
  open: boolean;
  onClose: () => void;
  onSubmit: (v: AccessValues) => void;
}) {
  const resetKey = useDialogResetKey(props.open);
  return <EditAccessDialogBody key={resetKey} {...props} />;
}

function EditAccessDialogBody({
  view, open, onClose, onSubmit,
}: {
  view: DatabaseDetailView;
  open: boolean;
  onClose: () => void;
  onSubmit: (v: AccessValues) => void;
}) {
  const [visibility, setVisibility] = React.useState<"private" | "public">(view.isPublic ? "public" : "private");
  const widening = visibility === "public" && !view.isPublic;
  const changed = (visibility === "public") !== view.isPublic;

  /**
   * An access write on an instance whose record carries no `allowed_cidrs` is
   * destructive, and there is no request shape that avoids it: Trove clears
   * the instance's security-group ingress rules whenever the stored list
   * differs from the submitted one, re-adds rules only when the submitted list
   * is non-empty, and a record with no list stored differs from every list we
   * can send (`None != []`). The instance is left accepting no connections at
   * all, silently — no error, no fault, status still ACTIVE. See
   * `updateInstance` in src/lib/openstack/trove.ts.
   *
   * So the control is LOCKED rather than removed: an instance that has a list
   * recorded (every instance whose access has been set once, including any
   * created with source ranges) can still be published or unpublished, and one
   * that does not says why it cannot.
   */
  const locked = !view.allowedCidrsRecorded;

  return (
    <FormDialog
      open={open}
      onOpenChange={(o) => { if (!o) onClose(); }}
      verb={VERBS.edit}
      resourceType="access"
      size="narrow"
      // The Access section shows no source-range list, so this copy does not
      // mention one: a note pointing at a field the operator cannot see
      // explains nothing. Both notes talk about what the change DOES — network
      // rules and exposure — rather than about the list that governs it. The
      // plain case carries no note at all.
      note={
        locked
          ? "Changing visibility would clear this database's network rules and leave it unreachable, and no request shape avoids that. See the note on the control."
          : widening
            ? "Making a database public exposes it to every address on the internet. You will be asked to confirm."
            : undefined
      }
      noteTone={locked || widening ? "warning" : "info"}
      submit={{
        tone: widening ? "destructive" : "primary",
        disabled: locked || !changed,
        disabledReason: locked
          ? "Changing visibility would clear this database's network rules"
          : !changed
            ? "Visibility is already set to this value"
            : undefined,
      }}
      // The instance's CURRENT ranges ride the submit unchanged, which is what
      // keeps the write on the safe side of the comparison above: identical
      // lists skip the security-group block entirely.
      onSubmit={() => onSubmit({ isPublic: visibility === "public", cidrs: view.allowedCidrs })}
      groups={[
        {
          fields: [
            locked
              ? {
                  id: "vis",
                  label: "Visibility",
                  locked: true,
                  value: view.isPublic ? "Public" : "Private",
                  hint: "Trove has recorded no source ranges for this database, so an access change would clear every ingress rule on it and add none back.",
                }
              : {
                  id: "vis",
                  label: "Visibility",
                  control: (
                    <SegmentedControl
                      aria-label="Visibility"
                      id="vis"
                      value={visibility}
                      onChange={(v) => setVisibility(v as "private" | "public")}
                      options={[{ value: "private", label: "Private" }, { value: "public", label: "Public" }]}
                    />
                  ),
                },
          ],
        },
      ]}
    />
  );
}

/* ---------------------------- attach configuration ---------------------------- */

export function AttachConfigDialog({
  view, open, onClose, onSubmit,
}: {
  view: DatabaseDetailView;
  open: boolean;
  onClose: () => void;
  onSubmit: (configurationId: string) => void;
}) {
  // useConfigurationOptions is a read hook — stays in this wrapper so a reopen
  // does not flash the configuration-group list back to "loading".
  const picker = useConfigurationOptions(open);
  const resetKey = useDialogResetKey(open);
  return (
    <AttachConfigDialogBody key={resetKey} view={view} open={open} onClose={onClose} onSubmit={onSubmit} picker={picker} />
  );
}

function AttachConfigDialogBody({
  view, open, onClose, onSubmit, picker,
}: {
  view: DatabaseDetailView;
  open: boolean;
  onClose: () => void;
  onSubmit: (configurationId: string) => void;
  picker: ReturnType<typeof useConfigurationOptions>;
}) {
  const [group, setGroup] = React.useState("");
  const { configurations, state, retry } = picker;
  // Incompatible groups stay VISIBLE and disabled with their reason, rather
  // than being filtered out: an operator looking for the group they just
  // detached needs to find it and read why it cannot go back on, not watch it
  // vanish from the list.
  const options = configurations.map((c) => {
    const verdict = configurationFitsInstance(c, view);
    return {
      value: c.id,
      title: c.name,
      description: c.description ?? undefined,
      disabled: !verdict.fits,
      disabledReason: verdict.reason,
    };
  });
  return (
    <FormDialog
      open={open}
      onOpenChange={(o) => { if (!o) onClose(); }}
      verb={VERBS.attach}
      resourceType="configuration group"
      size="narrow"
      note="Parameters that are not dynamic apply on the next restart."
      submit={{ disabled: !group }}
      onSubmit={() => onSubmit(group)}
      groups={[{
        fields: [{
          id: "grp", label: "Configuration group", required: true,
          control: (
            <ChoiceList
              id="grp" state={state} onRetry={retry} value={group} onChange={setGroup}
              options={options}
            />
          ),
        }],
      }]}
    />
  );
}

/* ---------------------------------- backup ----------------------------------- */

export function BackupNowDialog(props: {
  view: DatabaseDetailView;
  open: boolean;
  onClose: () => void;
  onSubmit: (name: string) => void;
}) {
  const resetKey = useDialogResetKey(props.open);
  return <BackupNowDialogBody key={resetKey} {...props} />;
}

function BackupNowDialogBody({
  view, open, onClose, onSubmit,
}: {
  view: DatabaseDetailView;
  open: boolean;
  onClose: () => void;
  onSubmit: (name: string) => void;
}) {
  const [name, setName] = React.useState(() => defaultBackupName(view.name));
  const nameError = requiredError(name, "Name") ?? backupNameError(name);
  return (
    <FormDialog
      open={open}
      onOpenChange={(o) => { if (!o) onClose(); }}
      verb={VERBS.backup}
      resourceType="databases"
      note="The backup runs against the live database; performance may dip while it copies."
      submit={{ label: "Back up", disabled: !!nameError, disabledReason: nameError }}
      onSubmit={() => onSubmit(name.trim())}
      groups={[{ fields: [{ id: "bn", label: "Backup name", required: true, error: nameError, control: <Input id="bn" value={name} aria-invalid={nameError ? true : undefined} aria-describedby={nameError ? "bn-error" : undefined} onChange={(e) => setName(e.target.value)} /> }] }]}
    />
  );
}

/* ---------------------------------- schemas ----------------------------------- */

export function AddSchemaDialog(props: {
  datastoreType: string;
  open: boolean;
  onClose: () => void;
  onSubmit: (name: string) => void;
}) {
  const resetKey = useDialogResetKey(props.open);
  return <AddSchemaDialogBody key={resetKey} {...props} />;
}

function AddSchemaDialogBody({
  datastoreType, open, onClose, onSubmit,
}: {
  datastoreType: string;
  open: boolean;
  onClose: () => void;
  onSubmit: (name: string) => void;
}) {
  const [name, setName] = React.useState("");
  const nameError = requiredError(name, "Database") ?? schemaNameLengthError(name, datastoreType);
  return (
    <FormDialog
      open={open}
      onOpenChange={(o) => { if (!o) onClose(); }}
      verb={VERBS.add}
      resourceType="database"
      size="narrow"
      submit={{ disabled: !!nameError, disabledReason: name ? nameError : "A database needs a name" }}
      onSubmit={() => onSubmit(name.trim())}
      groups={[{ fields: [{ id: "sn", label: "Name", required: true, hint: schemaNameHint(datastoreType), error: name ? nameError : undefined, control: <Input id="sn" value={name} onChange={(e) => setName(e.target.value)} /> }] }]}
    />
  );
}

/* ----------------------------------- users ------------------------------------ */

/**
 * Add User — `POST /users`. A user arrives with everything it needs at birth:
 * the password, because Trove requires one and nothing can read it back; and
 * the grants, because `POST /users` takes `databases`. An existing user's
 * name, host, password and grants change through `EditUserDialog` and
 * `ManageAccessDialog`.
 *
 * The rules are the create form's rules, composed from the same shared set:
 * `Name` is required and capped at the engine's user name limit, `Host`
 * follows Trove's own pattern, `Password` is required with an 8-character
 * minimum and no composition rules. Deliberately NO identifier regex on the
 * name — the create form's own comment applies here word for word: a client
 * rule stricter than the backend is a defect, not a safeguard.
 */
export function AddUserDialog(props: {
  datastoreType: string;
  availableDatabases: string[];
  open: boolean;
  onClose: () => void;
  onSubmit: (v: AddUserValues) => void;
}) {
  const resetKey = useDialogResetKey(props.open);
  return <AddUserDialogBody key={resetKey} {...props} />;
}

function AddUserDialogBody({
  datastoreType, availableDatabases, open, onClose, onSubmit,
}: {
  datastoreType: string;
  availableDatabases: string[];
  open: boolean;
  onClose: () => void;
  onSubmit: (v: AddUserValues) => void;
}) {
  const [name, setName] = React.useState("");
  const [host, setHost] = React.useState("");
  const [password, setPassword] = React.useState("");
  const [attached, setAttached] = React.useState<Record<string, boolean>>({});

  const nameError = requiredError(name, "User") ?? userNameLengthError(name, datastoreType);
  // Blank host is legal and means `%` — the placeholder says so, and only a
  // typed value is checked against Trove's pattern.
  const hostError = host.trim() ? troveHostError(host, "Host") : undefined;
  const passwordError =
    requiredError(password, "Password") ??
    (password.length < 8 ? "Password must be at least 8 characters" : undefined);
  const firstError = nameError ?? hostError ?? passwordError;

  const databases = Object.keys(attached).filter((k) => attached[k]);

  const fields: FormDialogField[] = [
    {
      id: "un", label: "Name", required: true, hint: userNameHint(datastoreType), error: name ? nameError : undefined,
      control: <Input id="un" value={name} onChange={(e) => setName(e.target.value)} />,
    },
    {
      id: "uh", label: "Allowed host", hint: TROVE_HOST_HINT, error: hostError,
      control: <Input id="uh" mono value={host} placeholder="%" onChange={(e) => setHost(e.target.value)} />,
    },
    {
      id: "up", label: "Password", required: true, span: 2,
      hint: PASSWORD_HINT,
      error: password ? passwordError : undefined,
      control: <PasswordInput id="up" value={password} onChange={setPassword} />,
    },
  ];

  return (
    <FormDialog
      open={open}
      onOpenChange={(o) => { if (!o) onClose(); }}
      verb={VERBS.add}
      resourceType="user"
      size="wide"
      submit={{ disabled: !!firstError, disabledReason: firstError }}
      onSubmit={() => onSubmit({ name: name.trim(), host: host.trim(), password, databases })}
      groups={[
        { columns: 2, fields },
        {
          title: "Databases",
          fields: [{
            id: "ug",
            // Grants are scoped to schemas that already exist on this
            // instance, never a free-typed name.
            control: (
              <TransferList
                options={availableDatabases.map((d) => [d, undefined])}
                value={attached}
                onChange={setAttached}
                availableLabel="Available"
                attachedLabel="Granted"
                availableEmpty="No schemas on this instance yet."
                attachedEmpty="No databases granted yet."
              />
            ),
          }],
        },
      ]}
    />
  );
}

/* ------------------------------- edit user ---------------------------------- */

/**
 * Edit User — `PUT /users/{name@host}`, sending only the keys that changed.
 *
 * The password is optional and blank means "keep it": nothing can read one back,
 * so the field never prefills. PostgreSQL users have no host, so the field is
 * absent there. The dialog stays open until Trove accepts the write
 * (`keepOpenOnSubmit` + `pending`), so a rejection lands on the form the
 * operator filled in.
 */
export function EditUserDialog(props: {
  user: UserRef | null;
  datastoreType: string;
  open: boolean;
  pending: boolean;
  onClose: () => void;
  onSubmit: (changes: NonNullable<ReturnType<typeof userUpdateBody>>) => void;
}) {
  const resetKey = useDialogResetKey(props.open);
  return <EditUserDialogBody key={resetKey} {...props} />;
}

function EditUserDialogBody({
  user, datastoreType, open, pending, onClose, onSubmit,
}: {
  user: UserRef | null;
  datastoreType: string;
  open: boolean;
  pending: boolean;
  onClose: () => void;
  onSubmit: (changes: NonNullable<ReturnType<typeof userUpdateBody>>) => void;
}) {
  // The row as it was when the dialog opened: the baseline every change is
  // measured against, and the identity the write addresses.
  const [original] = React.useState<UserRef>(() => user ?? { name: "", host: "" });
  const [name, setName] = React.useState(original.name);
  const [host, setHost] = React.useState(original.host);
  const [password, setPassword] = React.useState("");
  const hasHost = hostApplies(datastoreType);

  const body = userUpdateBody(original, { name, host: hasHost ? host : original.host, password });
  const renamed = body?.name !== undefined || body?.host !== undefined;

  // The limit binds a name being typed, not one the instance already holds: an
  // existing longer name stays editable until it is renamed.
  const nameError =
    requiredError(name, "User") ??
    (name.trim() !== original.name ? userNameLengthError(name, datastoreType) : undefined);
  const hostError = hasHost && host.trim() ? troveHostError(host, "Host") : undefined;
  const passwordError = password && password.length < 8 ? "Password must be at least 8 characters" : undefined;
  const firstError = nameError ?? hostError ?? passwordError;
  const reason = firstError ?? (body ? undefined : "Change the name, host or password");

  const fields: FormDialogField[] = [
    {
      id: "eun", label: "Name", required: true, hint: userNameHint(datastoreType), error: nameError,
      control: <Input id="eun" value={name} onChange={(e) => setName(e.target.value)} />,
    },
    ...(hasHost
      ? [{
          id: "euh", label: "Allowed host", hint: TROVE_HOST_HINT, error: hostError,
          control: <Input id="euh" mono value={host} placeholder="%" onChange={(e) => setHost(e.target.value)} />,
        }]
      : []),
    {
      id: "eup", label: "New password", hint: PASSWORD_HINT, error: passwordError,
      control: <PasswordInput id="eup" value={password} onChange={setPassword} />,
    },
  ];

  return (
    <FormDialog
      open={open}
      onOpenChange={(o) => { if (!o) onClose(); }}
      verb={VERBS.edit}
      resourceType="user"
      size="narrow"
      submit={{ disabled: !body || !!firstError, disabledReason: reason }}
      keepOpenOnSubmit
      pending={pending}
      note={renamed
        ? `Applications connecting as ${original.name}@${original.host} must switch to the new name or host. Grants move with the user.`
        : undefined}
      noteTone="warning"
      onSubmit={() => { if (body && !firstError) onSubmit(body); }}
      groups={[{ fields }]}
    />
  );
}

/* ------------------------------ manage access ------------------------------- */

/**
 * Manage Access — a user's grants on this instance's databases, edited as a
 * Granted/Available transfer list.
 *
 * "Granted" is seeded from a read of the user's current access, not from the
 * Users table, whose row can be a poll behind. Nothing is writable until that
 * read lands. The options are the union of the instance's databases and the
 * current grants, so a grant on a database the list does not show cannot drop
 * out unseen. The operator's selection is held only once they move something;
 * until then the list follows the read, so after a partly applied save the
 * refreshed read leaves the diff holding just what is still to do.
 */
export function ManageAccessDialog(props: {
  instanceId: string;
  user: UserRef | null;
  availableDatabases: string[];
  datastoreType: string;
  open: boolean;
  pending: boolean;
  onClose: () => void;
  onSubmit: (diff: { grant: string[]; revoke: string[] }) => void;
}) {
  const resetKey = useDialogResetKey(props.open);
  return <ManageAccessDialogBody key={resetKey} {...props} />;
}

function ManageAccessDialogBody({
  instanceId, user, availableDatabases, datastoreType, open, pending, onClose, onSubmit,
}: {
  instanceId: string;
  user: UserRef | null;
  availableDatabases: string[];
  datastoreType: string;
  open: boolean;
  pending: boolean;
  onClose: () => void;
  onSubmit: (diff: { grant: string[]; revoke: string[] }) => void;
}) {
  const { projectId, region } = useScope();
  const [target] = React.useState<UserRef | null>(user);
  const access = useQuery({
    queryKey: [...qk.databaseDetail.all, "user-access", projectId, region, instanceId, target?.name, target?.host],
    enabled: open && !!target,
    // Seeded fresh on every open: a cached read from an earlier visit would
    // make the diff against grants that have since changed.
    gcTime: 0,
    queryFn: () => trove.listUserAccess(instanceId, target!.name, target!.host),
  });
  const state = usePickerState(access.data?.databases, access.isLoading, access.isError);

  const current = React.useMemo(() => (access.data?.databases ?? []).map((d) => d.name), [access.data]);
  const [selected, setSelected] = React.useState<Record<string, boolean> | null>(null);
  const granted = selected ?? Object.fromEntries(current.map((d) => [d, true]));
  const options = [...new Set([...availableDatabases, ...current])];
  const diff = accessDiff(current, Object.keys(granted).filter((d) => granted[d]));
  const unchanged = diff.grant.length === 0 && diff.revoke.length === 0;
  // A revoke on PostgreSQL also takes `CONNECT` away from PUBLIC on that database.
  const postgresRevoke = !hostApplies(datastoreType) && diff.revoke.length > 0;

  const reason = state !== "ready"
    ? "Wait for the current access to load"
    : unchanged ? "Change which databases this user can access" : undefined;

  return (
    <FormDialog
      open={open}
      onOpenChange={(o) => { if (!o) onClose(); }}
      verb={VERBS.update}
      resourceType="database access"
      size="wide"
      submit={{ disabled: state !== "ready" || unchanged, disabledReason: reason }}
      keepOpenOnSubmit
      pending={pending}
      note={postgresRevoke
        ? "On PostgreSQL, removing a database also removes the default connect access other users have to it."
        : undefined}
      noteTone="warning"
      onSubmit={() => { if (state === "ready" && !unchanged) onSubmit(diff); }}
      groups={[{
        fields: [{
          id: "ma-access",
          control: state === "ready" ? (
            <TransferList
              options={options.map((d) => [d, undefined])}
              value={granted}
              onChange={setSelected}
              availableLabel="Available"
              attachedLabel="Granted"
              availableEmpty="No schemas on this instance yet."
              attachedEmpty="No databases granted yet."
            />
          ) : (
            <PickerState
              state={state}
              message={state === "error" ? "Couldn’t load this user’s database access." : "Loading this user’s database access…"}
              onRetry={() => void access.refetch()}
              retrying={access.isFetching}
            />
          ),
        }],
      }]}
    />
  );
}

/* ------------------------------ create replica ------------------------------ */

/**
 * Create Replica — `POST /instances` with `replica_of`.
 *
 * The field set is short because Trove makes it short, not because the form is
 * unfinished: flavor, volume, datastore version and volume type are inherited
 * from the source and REJECTED if sent, and so are initial schemas and users
 * (see `databases-replica-body.ts` for the exact faults). The four fields
 * stand on their own, with no readonly group naming what is inherited.
 *
 * The network is NOT inherited — a replica with no user port is unreachable —
 * so the picker is required, and defaults to the source's own network, which
 * `view.networkId` reads off `addresses[].network`. When the source has no
 * private address yet (still building, or filtered by `ip_regex`) there is
 * simply no default and the operator picks.
 */
export function CreateReplicaDialog({
  view, open, onClose, onSubmit,
}: {
  view: DatabaseDetailView;
  open: boolean;
  onClose: () => void;
  onSubmit: (v: CreateReplicaValues) => void;
}) {
  // Both pickers are read hooks with their own loading state — they stay in
  // this wrapper so reopening the dialog does not flash either list back to
  // "loading". The networkId-narrowing effect below still needs their live
  // `networkState`/`networks`, so those are threaded down as props.
  const networksPicker = useDatabaseReplicaNetworks(open);
  const configPicker = useConfigurationOptions(open);
  const resetKey = useDialogResetKey(open);
  return (
    <CreateReplicaDialogBody
      key={resetKey}
      view={view}
      open={open}
      onClose={onClose}
      onSubmit={onSubmit}
      networksPicker={networksPicker}
      configPicker={configPicker}
    />
  );
}

function CreateReplicaDialogBody({
  view, open, onClose, onSubmit, networksPicker, configPicker,
}: {
  view: DatabaseDetailView;
  open: boolean;
  onClose: () => void;
  onSubmit: (v: CreateReplicaValues) => void;
  networksPicker: ReturnType<typeof useDatabaseReplicaNetworks>;
  configPicker: ReturnType<typeof useConfigurationOptions>;
}) {
  const [name, setName] = React.useState("");
  const [networkId, setNetworkId] = React.useState(view.networkId ?? "");
  const [group, setGroup] = React.useState(view.configuration?.id ?? "");
  const [cidrs, setCidrs] = React.useState<string[]>(view.allowedCidrs);

  const { networks, state: networkState, retry: retryNetworks } = networksPicker;
  const { configurations, state: configState, retry: retryConfigs } = configPicker;

  // NOT derived state and NOT reset-on-open: `networkId` is the
  // operator's own choice (or the source's network, seeded above), and this
  // effect only steps in to clear it once the live read confirms it fell out
  // of the option set. Converting this to a key/derived value would either
  // remove the operator's ability to override the pick, or wipe it on every
  // render.
  //
  // Only offer the source's network as a default once the read confirms it is
  // still selectable — a network can lose its router interface between the
  // instance's creation and now, and a preselected unusable option would send
  // the operator into a build that fails minutes later.
  React.useEffect(() => {
    if (!open || !networkId) return;
    // Only once the read has SETTLED — `empty` counts, or a project with no
    // candidate network would keep a default that cannot be shown or changed.
    if (networkState !== "ready" && networkState !== "empty") return;
    if (!networks.some((n) => n.id === networkId && n.selectable)) setNetworkId("");
  }, [open, networkState, networks, networkId]);

  const canSubmit = !!name.trim() && !!networkId;

  return (
    <FormDialog
      open={open}
      onOpenChange={(o) => { if (!o) onClose(); }}
      verb={VERBS.create}
      resourceType="replica"
      size="wide"
      submit={{ disabled: !canSubmit, disabledReason: !name.trim() ? "A replica needs a name" : "A replica needs a network" }}
      onSubmit={() => onSubmit({ name: name.trim(), networkId, configurationId: group || undefined, allowedCidrs: cidrs })}
      groups={[
        {
          fields: [{
            id: "replica-name", label: "Name", required: true,
            control: (
              <Input
                id="replica-name"
                value={name}
                placeholder="appdb-prod-replica"
                onChange={(e) => setName(e.target.value)}
              />
            ),
          }],
        },
        {
          fields: [{
            id: "replica-network", label: "Network", required: true,
            control: (
              <ChoiceList
                id="replica-network"
                state={networkState}
                onRetry={retryNetworks}
                value={networkId}
                onChange={setNetworkId}
                emptyMessage="This project has no network that can host a database."
                options={networks.map((n) => ({
                  value: n.id,
                  title: n.name,
                  description: n.id === view.networkId ? "Same as the source" : undefined,
                  disabled: !n.selectable,
                  disabledReason: n.reason,
                }))}
              />
            ),
          }],
        },
        {
          fields: [{
            id: "replica-group", label: "Configuration group",
            // `clearable`, NOT a "None" row in the options array: a picker's
            // rows are what the API returned, so an optional picker returns to
            // no selection through the control's own clear.
            control: (
              <ChoiceList
                id="replica-group"
                state={configState}
                onRetry={retryConfigs}
                value={group}
                onChange={setGroup}
                clearable
                options={configurations.map((c) => ({ value: c.id, title: c.name, description: c.description ?? undefined }))}
              />
            ),
          }],
        },
        {
          fields: [{
            id: "replica-cidrs", label: "Allowed source ranges",
            hint: "IPv4 only, such as 10.0.0.0/8. An empty list means no restriction.",
            control: (
              // rules="plain" (the default), deliberately. A CIDR contains a
              // slash, so the tag ruleset would reject every value here.
              <TagField
                id="replica-cidrs"
                tags={cidrs}
                noun="range"
                placeholder="10.0.0.0/8"
                onAdd={(t) => setCidrs((prev) => [...prev, t])}
                onRemove={(t) => setCidrs((prev) => prev.filter((x) => x !== t))}
              />
            ),
          }],
        },
      ]}
    />
  );
}
