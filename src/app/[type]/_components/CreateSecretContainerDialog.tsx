"use client";

/**
 * CreateSecretContainerDialog — `POST /v1/containers`, from `/secret-containers`.
 *
 * A FormDialog at the wide 660 step, not a create page. Creating a container
 * provisions nothing, consumes no quota worth surfacing, has no footprint and
 * is a single synchronous write; the console's create PAGES are for things that
 * provision infrastructure and carry a footprint. The dialog size table in
 * `docs/UI-CONVENTIONS.md, "Dialogs and destructive actions"` puts create/edit forms including
 * nested-list forms at wide 660 with no per-resource exception, and a container is exactly a
 * nested-list form.
 *
 * All form logic lives in `_lib/secret-container-create.ts` — validation, the
 * per-type slots and the request body. Nothing here repeats it.
 *
 * THE TYPE IS A FORK, AND IT OPENS ON GENERIC. Type decides which reference
 * roles the group may hold, so the Secrets group changes shape with it.
 * Generic is the default because it is the one type that imposes no fixed
 * roles, and because the two typed variants are what the console's certificate
 * flows already produce. Switching type CLEARS what was filled, which is
 * honest: none of the other type's slots existed yet.
 *
 * ONE LIST FEEDS EVERY SLOT, so its emptiness is a dialog-level fact rather
 * than a per-field state. With no secrets stored, the Secrets group is ONE
 * card — the empty panel carrying the way to Secrets, plus the warning-tone
 * footer note saying why submit is held. No reference-name input and no remove:
 * there is nothing to name and nothing to remove. Four dashed panels each
 * repeating the same sentence is what this avoids.
 *
 * NO RETRY INSIDE A FIELD, for the same reason. The list is read once when the
 * dialog opens, so a retry inside one picker would reload it for that picker
 * alone and leave its siblings still reporting the failure. Reopening the
 * dialog is the whole retry, and it is one action — so `onRetry` is left unset
 * on every picker here, though the control still offers it for a field that
 * owns its own read.
 *
 * A SECRET IS CREATED ON THE KEY MANAGER PAGE, never from inside this field
 * — deliberately the opposite of the certificate field, whose inline import
 * is specific to certificates.
 *
 * THE DIALOG STAYS OPEN ON FAILURE (`keepOpenOnSubmit`) and closes on SUCCESS,
 * the shape every create dialog in this console ships and the one `docs/UI-CONVENTIONS.md,
 * "Copy, casing and terminology"` states. It matters more here than most: the likeliest
 * rejection is a stale reference — a secret deleted, in another project, or
 * merely EXPIRED between the list loading and submit, all three of which
 * Barbican answers identically — and closing would discard every reference the
 * operator picked in order to report that one went stale.
 */

import * as React from "react";

import { FormDialog, RepeatRows } from "@/components/patterns/FormDialog";
import { SecretRefPicker, type StoredSecretRef } from "@/components/patterns/SecretRefPicker";
import { Input } from "@/components/ui/input";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { VERBS } from "@/lib/notifications";
import { useSecretList } from "@/hooks/use-secrets";
import {
  useCreateSecretContainer,
  type CreateContainerRefFault,
} from "@/hooks/use-create-secret-container";
import { SECRET_TYPE_LABEL } from "./key-manager-cells";
import { CONTAINER_TYPE_LABEL } from "./secret-container-cells";
import {
  buildContainerCreateBody,
  emptyContainerForm,
  isContainerFormValid,
  slotsFor,
  validateContainerForm,
  CONTAINER_TYPE_VALUES,
  MAX_REFERENCES,
  type ContainerForm,
  type ContainerTypeValue,
} from "./_lib/secret-container-create";

const NAME_ID = "sc-name";
const TYPE_ID = "sc-type";

/** The three type words come from the list's own badge map, so the picker and
 *  the Type column can never drift apart. */
const TYPE_OPTIONS = CONTAINER_TYPE_VALUES.map((value) => ({
  value,
  label: CONTAINER_TYPE_LABEL[value] ?? value,
}));

export interface CreateSecretContainerDialogProps {
  open: boolean;
  onClose: () => void;
}

export function CreateSecretContainerDialog(props: CreateSecretContainerDialogProps) {
  // Remounted per opening so every field, the chosen type and any server fault
  // start clean — the same guard the sibling create dialogs use.
  return props.open ? <CreateSecretContainerDialogBody {...props} /> : null;
}

function CreateSecretContainerDialogBody({ open, onClose }: CreateSecretContainerDialogProps) {
  const [form, setForm] = React.useState<ContainerForm>(emptyContainerForm);
  const [fault, setFault] = React.useState<CreateContainerRefFault | null>(null);

  const { rows: secretRows, isLoading, isError } = useSecretList();
  const { launch, isPending } = useCreateSecretContainer();

  // The picker reads the VERBATIM `secret_ref`, never a ref rebuilt from the
  // id: Barbican checks it against its own base URL and rejects anything else.
  const secrets = React.useMemo<StoredSecretRef[]>(
    () =>
      secretRows.map((r) => ({
        ref: r.ref,
        id: r.id,
        name: r.name || undefined,
        // Product words, from the one map that owns them.
        type: r.secretType ? (SECRET_TYPE_LABEL[r.secretType] ?? r.secretType) : undefined,
      })),
    [secretRows],
  );

  const noSecrets = !isLoading && !isError && secrets.length === 0;
  const errors = validateContainerForm(form);

  const patch = (next: Partial<ContainerForm>) => {
    setForm((f) => ({ ...f, ...next }));
    // Any edit invalidates a server fault about the previous body.
    setFault(null);
  };

  const submit = () => {
    if (!isContainerFormValid(errors) || noSecrets) return;
    launch(buildContainerCreateBody(form), {
      onSuccess: onClose,
      onRefFault: setFault,
    });
  };

  /* ------------------------------- the pickers ------------------------------ */

  const pickerCommon = {
    secrets,
    loading: isLoading,
    error: isError,
    disabled: isPending,
    // No `onRetry` — see the file header.
    empty: {
      text: "No secrets stored yet",
      hint: "Secrets are created in the key manager.",
      action: { label: "Go to Secrets", href: "/key-manager" },
    },
  } as const;

  /* -------------------------------- the groups ------------------------------ */

  // A reason that names one control belongs UNDER that control, where the
  // operator is already looking, not only on the submit at the far end of the
  // form. The footer then stays silent about it, so the sentence appears once
  // rather than in two places.
  const nameOwnsBlock = errors.blockedField === "name";

  const groups: React.ComponentProps<typeof FormDialog>["groups"] = [
    {
      columns: 1,
      fields: [
        {
          id: NAME_ID,
          label: "Name",
          required: true,
          // `error` is the length ceiling, which is a rejection; the blocking
          // reason is guidance, so it takes the hint slot and never both.
          error: errors.name,
          hint: !errors.name && nameOwnsBlock ? errors.blocked : undefined,
          control: (
            <Input
              id={NAME_ID}
              value={form.name}
              autoComplete="off"
              placeholder="e.g. app-prod-credentials"
              aria-invalid={errors.name ? true : undefined}
              aria-describedby={errors.name ? `${NAME_ID}-error` : undefined}
              onChange={(e) => patch({ name: e.target.value })}
            />
          ),
        },
        {
          id: TYPE_ID,
          label: "Type",
          required: true,
          control: (
            <SegmentedControl
              value={form.type}
              fullWidth
              aria-label="Secret container type"
              options={TYPE_OPTIONS}
              onChange={(t) =>
                // Switching type clears the other type's references: none of
                // the new slots existed yet, and a Generic reference name is
                // not a legal name in a typed container.
                patch({
                  type: t as ContainerTypeValue,
                  slots: {},
                  rows: [{ key: "r1", name: "", ref: "" }],
                })
              }
            />
          ),
        },
      ],
    },
  ];

  if (noSecrets) {
    // ONE statement of the fact, with the way out. Never one panel per slot.
    groups.push({
      fields: [
        {
          // NO `id`, deliberately. The empty panel renders no form control at
          // all — there is nothing to choose — so a `<label htmlFor>` here
          // would point at an element that does not exist. The label stays as
          // the group's heading text and names nothing, which is honest.
          label: "Secrets",
          required: true,
          control: <SecretRefPicker {...pickerCommon} id="sc-none" value="" onChange={() => {}} />,
        },
      ],
    });
  } else if (form.type === "generic") {
    const rows = form.rows;
    const updateRow = (key: string, next: Partial<(typeof rows)[number]>) =>
      patch({ rows: rows.map((r) => (r.key === key ? { ...r, ...next } : r)) });

    const items = rows.map((r) => {
      const rowError =
        errors.rows[r.key] ?? (fault && r.name.trim() === fault.refName ? fault.message : undefined);
      const rowId = `sc-ref-${r.key}`;
      return {
        key: r.key,
        cells: (
          <>
            <div>
              <Input
                id={rowId}
                value={r.name}
                autoComplete="off"
                placeholder="Reference name"
                aria-label="Reference name"
                aria-invalid={rowError ? true : undefined}
                disabled={isPending}
                onChange={(e) => updateRow(r.key, { name: e.target.value })}
              />
              {rowError ? (
                <div
                  role="alert"
                  className="mt-[var(--space-1)] text-[length:var(--fs-cell-meta)]"
                  style={{ color: "var(--text-danger)" }}
                >
                  {rowError}
                </div>
              ) : null}
            </div>
            <SecretRefPicker
              {...pickerCommon}
              id={`sc-secret-${r.key}`}
              value={r.ref}
              // Inside a repeatable row the row's own remove already takes the
              // wrong secret AND the name it was picked for, so a second,
              // narrower undo is furniture; and the ID is on every option row,
              // which is where it tells two secrets of one name apart.
              summaryId={false}
              summaryControls={false}
              onChange={(ref) => updateRow(r.key, { ref })}
            />
          </>
        ),
      };
    });

    groups.push({
      fields: [
        {
          // The label points at the first row's own control, so the group's
          // one `<label>` names a control that exists.
          id: `sc-ref-${rows[0].key}`,
          label: "Secrets",
          required: true,
          control: (
            <RepeatRows
              items={items}
              columns={2}
              // 1:2, not equal halves — a reference name is a short typed word,
              // and the picker card has to keep its sub-line legible.
              shares={[1, 2]}
              // Top-aligned, because the two cells grow unequally: choosing a
              // secret turns a one-line trigger into a two-line card, and
              // centring would float the reference-name input into the middle
              // of it. The row reads as one line across while it is empty and
              // stays anchored to its top edge once it is not.
              align="start"
              addLabel="Add another secret"
              addAffordance="plus-row"
              // The cap holds ADD alone, never the removes: a capped list an
              // operator cannot shrink is a dead end whose only exit is
              // closing the dialog and starting again.
              disabled={isPending}
              addDisabled={rows.length >= MAX_REFERENCES}
              addDisabledReason={`A secret container holds up to ${MAX_REFERENCES} secrets here`}
              onAdd={() => patch({ rows: [...rows, { key: `r${Date.now()}`, name: "", ref: "" }] })}
              onRemove={(key) =>
                // At least one row always stands: removing the last one clears
                // it rather than leaving a group with nothing in it.
                patch({
                  rows:
                    rows.length > 1
                      ? rows.filter((r) => r.key !== key)
                      : [{ key: String(key), name: "", ref: "" }],
                })
              }
            />
          ),
        },
      ],
    });
  } else {
    const slots = slotsFor(form.type);
    groups.push({
      title: "Secrets",
      columns: 1,
      fields: slots.map((s) => ({
        id: `sc-${s.key}`,
        label: s.label,
        required: s.required,
        error:
          errors.slots[s.key] ?? (fault && fault.refName === s.key ? fault.message : undefined),
        control: (
          <SecretRefPicker
            {...pickerCommon}
            id={`sc-${s.key}`}
            value={form.slots[s.key] ?? ""}
            required={s.required}
            summaryId={false}
            onChange={(ref) => patch({ slots: { ...form.slots, [s.key]: ref } })}
          />
        ),
      })),
    });
  }

  // A fault naming a reference that no longer matches any row or slot — the
  // operator renamed the row after submitting — would otherwise vanish. It
  // still has to be visible, so it falls through to the dialog-level region.
  const attributed =
    fault != null &&
    (form.type === "generic"
      ? form.rows.some((r) => r.name.trim() === fault.refName)
      : slotsFor(form.type).some((s) => s.key === fault.refName));

  return (
    <FormDialog
      open={open}
      onOpenChange={(o) => {
        if (!o) onClose();
      }}
      onSubmit={submit}
      verb={VERBS.create}
      resourceType="secret-containers"
      pending={isPending}
      keepOpenOnSubmit
      error={fault && !attributed ? fault.message : undefined}
      // The one consequence that is not obvious from the form: `PATCH` and
      // `PUT` are both refused, so this dialog is the only moment the name and
      // the type are chosen.
      note={
        noSecrets
          ? "A secret container only groups secrets that already exist."
          : "A secret container can’t be renamed or re-typed after it’s created."
      }
      noteTone={noSecrets ? "warning" : undefined}
      groups={groups}
      submit={{
        disabled: noSecrets || !isContainerFormValid(errors),
        // Held for a reason the Name field is already carrying: the submit
        // stays disabled, and says nothing a second time.
        disabledReason: noSecrets
          ? "Create a secret first"
          : nameOwnsBlock
            ? undefined
            : errors.blocked,
      }}
    />
  );
}
