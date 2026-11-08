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
  type FormDialogField,
} from "@/components/patterns/FormDialog";
import { TagField } from "@/components/ui/tag-field";
import { VERBS } from "@/lib/notifications";
import { maxLengthError, requiredError, troveHostError } from "@/lib/validation/field-rules";
import { useScope } from "@/hooks/use-overview";
import { useDatabaseReplicaNetworks } from "@/hooks/use-create-database";
import { useDialogResetKey } from "@/hooks/use-dialog-reset-key";
import * as trove from "@/lib/openstack/trove";
import { configurationFitsInstance, defaultBackupName, type DatabaseDetailView } from "./databases-detail-view";
import dbStyles from "./databases-detail.module.css";
import type {
  ResizeValues, AccessValues, CreateReplicaValues, AddUserValues,
} from "@/hooks/use-database-detail-actions";

/**
 * The ceiling matching Trove's `max_accepted_volume_size` option. The server
 * refuses anything larger, so the stepper's ceiling is this and not a round
 * number of its own — a field that accepts 2000 GB against a 100 GB limit
 * only moves the refusal to the network.
 */
const MAX_VOLUME_GB = 100;

/** Fills the Add User password field on demand. The value is the operator's
 *  from the moment it appears — it is shown in the field, not generated behind
 *  their back, because nothing can read a database user's password back. */
function generatePassword(): string {
  const bytes = new Uint8Array(18);
  crypto.getRandomValues(bytes);
  return btoa(String.fromCharCode(...bytes)).replace(/[+/=]/g, "").slice(0, 20);
}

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
              hint: `Currently ${currentSize} GB, ${view.volumeUsed ?? 0} GB used. Shrinking is not possible; ${MAX_VOLUME_GB} GB is the maximum.`,
              control: (
                <NumberStepper id="volume" value={volumeSize} min={currentSize} max={MAX_VOLUME_GB} step={10} unit="GB" onChange={setVolumeSize} />
              ),
            },
          ],
        },
      ]}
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
  const canSubmit = name.trim().length > 0;
  return (
    <FormDialog
      open={open}
      onOpenChange={(o) => { if (!o) onClose(); }}
      verb={VERBS.backup}
      resourceType="databases"
      note="The backup runs against the live database; performance may dip while it copies."
      submit={{ label: "Back up", disabled: !canSubmit, disabledReason: "A backup needs a name" }}
      onSubmit={() => onSubmit(name.trim())}
      groups={[{ fields: [{ id: "bn", label: "Backup name", required: true, control: <Input id="bn" value={name} onChange={(e) => setName(e.target.value)} /> }] }]}
    />
  );
}

/* ---------------------------------- schemas ----------------------------------- */

export function AddSchemaDialog(props: {
  open: boolean;
  onClose: () => void;
  onSubmit: (name: string) => void;
}) {
  const resetKey = useDialogResetKey(props.open);
  return <AddSchemaDialogBody key={resetKey} {...props} />;
}

function AddSchemaDialogBody({
  open, onClose, onSubmit,
}: {
  open: boolean;
  onClose: () => void;
  onSubmit: (name: string) => void;
}) {
  const [name, setName] = React.useState("");
  const canSubmit = name.trim().length > 0;
  return (
    <FormDialog
      open={open}
      onOpenChange={(o) => { if (!o) onClose(); }}
      verb={VERBS.add}
      resourceType="database"
      size="narrow"
      submit={{ disabled: !canSubmit, disabledReason: "A database needs a name" }}
      onSubmit={() => onSubmit(name.trim())}
      groups={[{ fields: [{ id: "sn", label: "Name", required: true, control: <Input id="sn" value={name} onChange={(e) => setName(e.target.value)} /> }] }]}
    />
  );
}

/* ----------------------------------- users ------------------------------------ */

/**
 * Add User — `POST /users`, and the ONLY place a user is configured.
 *
 * There is no edit-user surface: a Trove user is identified by the pair
 * (name, host), so "editing" one is closer to replacing it, and the screen
 * would have to explain an identity change nobody asked for. Changing a user
 * means deleting it and adding it back with the host and grants wanted.
 *
 * That makes this dialog carry everything a user needs at birth: the password,
 * because Trove requires one and nothing anywhere can read it back; and the
 * grants, because `POST /users` takes `databases` and there is no later
 * surface to set them.
 *
 * The rules are the create form's rules, composed from the same shared set:
 * `Name` is required and capped at MySQL's 32-character `user` column, `Host`
 * follows Trove's own pattern, `Password` is required with an 8-character
 * minimum and no composition rules. Deliberately NO identifier regex on the
 * name — the create form's own comment applies here word for word: a client
 * rule stricter than the backend is a defect, not a safeguard.
 */
export function AddUserDialog(props: {
  availableDatabases: string[];
  open: boolean;
  onClose: () => void;
  onSubmit: (v: AddUserValues) => void;
}) {
  const resetKey = useDialogResetKey(props.open);
  return <AddUserDialogBody key={resetKey} {...props} />;
}

function AddUserDialogBody({
  availableDatabases, open, onClose, onSubmit,
}: {
  availableDatabases: string[];
  open: boolean;
  onClose: () => void;
  onSubmit: (v: AddUserValues) => void;
}) {
  const [name, setName] = React.useState("");
  const [host, setHost] = React.useState("");
  const [password, setPassword] = React.useState("");
  const [attached, setAttached] = React.useState<Record<string, boolean>>({});

  const nameError = requiredError(name, "User") ?? maxLengthError(name, 32, "User");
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
      id: "un", label: "Name", required: true, error: name ? nameError : undefined,
      control: <Input id="un" value={name} onChange={(e) => setName(e.target.value)} />,
    },
    {
      id: "uh", label: "Allowed host", hint: "Use % for any host.", error: hostError,
      control: <Input id="uh" mono value={host} placeholder="%" onChange={(e) => setHost(e.target.value)} />,
    },
    {
      id: "up", label: "Password", required: true, span: 2,
      // Shown, not masked. Trove has no read-back for a database user's
      // password, so this field is the one moment it exists anywhere the
      // operator can see it — masking would leave a credential the product set
      // and nobody knows.
      hint: "Copy it now — a database password cannot be read back afterwards.",
      error: password ? passwordError : undefined,
      // The generate affordance sits INSIDE the field, the way
      // `CopyButton floating` sits on the surface it copies from: a control
      // that acts on this one value belongs on it, not beside it competing with
      // the dialog's own buttons. Lucide `dices` — "roll me a new one" — and it
      // keeps a real accessible name, since an icon alone is not a label.
      control: (
        <div className={dbStyles.passwordRow}>
          <Input id="up" mono value={password} onChange={(e) => setPassword(e.target.value)} />
          <IconButton
            className={dbStyles.passwordGenerate}
            size="sm"
            variant="ghost"
            label="Generate a password"
            onClick={() => setPassword(generatePassword())}
          >
            <Glyph name="dices" size={16} strokeWidth={1.7} />
          </IconButton>
        </div>
      ),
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
            hint: "An empty list means no restriction.",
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
