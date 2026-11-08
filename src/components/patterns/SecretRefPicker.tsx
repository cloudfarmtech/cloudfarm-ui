"use client";

/**
 * SecretRefPicker — point a field at a secret that ALREADY EXISTS in the key
 * manager. A search-filtered popover (the Combobox sibling) over the project's
 * stored secrets.
 *
 * WHY THIS IS A PICKER AND NEVER A TEXT INPUT. The wire value of such a field
 * is an opaque reference the key manager returned, and a hand-typed one is
 * always wrong: Barbican requires every `secret_ref` to start with its OWN
 * configured base URL, which is not the proxied path this app talks to, and it
 * rejects anything else with `Provided field value is not supported` — a
 * message that tells an operator nothing. A bare UUID fails the same check, and
 * a CONTAINER ref passes it and then dies later as a secret-not-found 404. So
 * this control REPLACES the text input; it never sits beside one, and the value
 * it hands back is the `secret_ref` string exactly as the list read returned it.
 * See `createContainer` in src/lib/openstack/barbican.ts.
 *
 * THE ROW READS: the stored name · the type · the ID. The stored name leads
 * because it is what the operator called the thing. It is free text and
 * NULLABLE, so a nameless secret reads as "Unnamed secret" and stays pickable —
 * hiding it would strand a field whose only candidate happens to have no name.
 * The ID is the trailing value because stored names are NOT unique: Barbican
 * enforces neither uniqueness nor presence, so two secrets may share a name and
 * the ID is the only thing that tells them apart.
 *
 * The sub-line is the type and nothing else: a created date does not help tell
 * two secrets apart, and the ID — which does — is already on the row.
 *
 * SINGLE-SELECT ONLY, deliberately. The SNI list is a multi selection and
 * already ships as `CertificatePicker`. A second multi list here that nothing
 * consumes would be a variant, not a shared capability; it belongs in this
 * component the day a second multi consumer exists.
 *
 * `CertificatePicker` is this control's TLS specialisation in spirit — CN-led
 * rows, the expiry tier, inline import, the pending signing request. The two
 * stand side by side: merging them would rewrite a large component that several
 * screens depend on for no behaviour change.
 *
 * This component draws no visible `<label>` of its own: the CALLER supplies a
 * real `<label htmlFor={id}>` (via `FormDialogField`), and `id`,
 * `aria-invalid` and `aria-describedby` land on the one focusable control that
 * stands in for the field — the "Change" control when a secret is selected, or
 * the trigger button otherwise. Same contract as `CertificatePicker`.
 */

import * as React from "react";

import Link from "next/link";

import { Button, buttonVariants } from "@/components/ui/button";
import { IconButton } from "@/components/ui/icon-button";
import { Input } from "@/components/ui/input";
import { Popover, PopoverAnchor, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Glyph, KeyManagerIcon, SearchIcon } from "@/components/icons";
import { PickerState } from "@/components/patterns/FormDialog";
import { CopyButton } from "@/components/patterns/CopyButton";
import { shortId } from "@/lib/format";

import styles from "./SecretRefPicker.module.css";

/* ---------------------------------- types --------------------------------- */

/** A secret stored in the key manager, as this control needs to read it. */
export interface StoredSecretRef {
  /**
   * The opaque reference the key manager returned — the value written to the
   * wire, verbatim. Never constructed by this app.
   */
  ref: string;
  /** The short identity shown on the row. Derived from the tail of `ref` when
   *  absent. */
  id?: string;
  /** The stored name — free text, NULLABLE and not unique. */
  name?: string;
  /**
   * The secret's type IN PRODUCT WORDS ("Passphrase", "Private key") — never a
   * raw service enum. Callers map it through `SECRET_TYPE_LABEL`, which is the
   * one home for those words.
   */
  type?: string;
}

export interface SecretRefPickerEmpty {
  /** Empty-panel headline. */
  text?: React.ReactNode;
  /** The line under it, saying where secrets come from. */
  hint?: React.ReactNode;
  /**
   * The way OUT of being empty. `href` for a path that LEAVES this dialog (a
   * resource created on its own page), `onClick` for one that stays. Rendered
   * as a labelled link, because the label has to be legible — an icon-only
   * affordance here is a shape for a field that already has a selection.
   */
  action?: { label: string; href?: string; onClick?: () => void } | null;
}

export interface SecretRefPickerProps {
  id: string;
  /** The selected `secret_ref`, verbatim, or `""` for none. */
  value: string;
  onChange: (secretRef: string) => void;
  secrets: StoredSecretRef[];
  loading?: boolean;
  /** Message, or `true` for the default. No service name and no HTTP code:
   *  neither is something the operator can act on. */
  error?: string | boolean;
  /**
   * Offered only to a field that owns its OWN read. A picker sharing one list
   * with its siblings must leave this unset — see the note in
   * `CreateSecretContainerDialog`.
   */
  onRetry?: () => void;
  empty?: SecretRefPickerEmpty;
  /** What one entry is called, in the trigger and the default messages. */
  noun?: string;
  nounPlural?: string;
  /**
   * The copyable ID line on the SELECTED card. Off inside a narrow repeatable
   * row, where the same ID is already on every option row and the card has one
   * line to spare, not three.
   * @default true
   */
  summaryId?: boolean;
  /**
   * The change / clear cluster on the selected card. Off inside a repeatable
   * row, where the row's own remove already takes the wrong secret AND the
   * reference name it was picked for — a second, narrower undo of the same
   * mistake is furniture.
   * @default true
   */
  summaryControls?: boolean;
  placeholder?: string;
  searchPlaceholder?: string;
  disabled?: boolean;
  required?: boolean;
  "aria-invalid"?: boolean | "true" | "false";
  "aria-describedby"?: string;
}

/* -------------------------------- helpers -------------------------------- */

/** The short identity of a stored secret — `id`, or the tail of `ref`. */
export function secretRefId(secret: StoredSecretRef): string {
  if (secret.id) return secret.id;
  const tail = secret.ref.split("/").filter(Boolean).pop() ?? "";
  return tail;
}

/** What the row leads with. A nameless secret still reads as something. */
export function secretRefLead(secret: StoredSecretRef): string {
  return secret.name?.trim() ? secret.name : "Unnamed secret";
}

/** A ref the list no longer carries — the secret was deleted, or it passed its
 *  expiration and dropped out of Barbican's own query filter. The card still
 *  has to render something rather than collapsing to blank. */
function fallbackSecret(ref: string): StoredSecretRef {
  return { ref };
}

function defaultMatch(secret: StoredSecretRef, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  // The ref itself is never matched: no operator types one, so it would only
  // ever add false positives on the shared host prefix every ref carries.
  return (
    (secret.name ?? "").toLowerCase().includes(q) ||
    (secret.type ?? "").toLowerCase().includes(q) ||
    secretRefId(secret).toLowerCase().includes(q)
  );
}

const ROW_BASE =
  "flex w-full items-start gap-[var(--space-2)] rounded-[var(--radius-sm)] px-[var(--space-2)] py-[var(--space-2)] text-left";

/* --------------------------------- pieces -------------------------------- */

function SecretGlyph({ size = 17 }: { size?: number }) {
  return (
    <span className="shrink-0 pt-[1px]" style={{ color: "var(--text-muted)" }} aria-hidden="true">
      <KeyManagerIcon size={size} strokeWidth={1.6} />
    </span>
  );
}

function OptionRow({
  secret,
  selected,
  onPick,
}: {
  secret: StoredSecretRef;
  selected: boolean;
  onPick: () => void;
}) {
  const id = secretRefId(secret);
  return (
    <button
      type="button"
      role="option"
      aria-selected={selected}
      className={`${ROW_BASE} hover:bg-[var(--color-surface-hover)]`}
      style={selected ? { background: "var(--color-surface-selected)" } : undefined}
      onClick={onPick}
    >
      <SecretGlyph />
      <span className="min-w-0 flex-1">
        <span className="flex items-baseline gap-[var(--space-2)]">
          <span
            className="min-w-0 flex-1 truncate text-[length:var(--fs-cell)]"
            style={{ color: "var(--text-heading)" }}
          >
            {secretRefLead(secret)}
          </span>
          <span
            className="shrink-0 font-mono text-[length:var(--fs-cell-meta)] font-[number:var(--fw-regular)]"
            style={{ color: "var(--text-muted)" }}
          >
            {shortId(id)}
          </span>
        </span>
        <span
          className="mt-[1px] block truncate text-[length:var(--fs-cell-meta)]"
          style={{ color: "var(--text-muted)" }}
        >
          {secret.type || "—"}
        </span>
      </span>
    </button>
  );
}

/** The selected secret, as a card above the closed trigger. */
function SelectedCard({
  secret,
  showId,
  showControls,
  disabled,
  changeProps,
  onClear,
}: {
  secret: StoredSecretRef;
  showId: boolean;
  showControls: boolean;
  disabled?: boolean;
  changeProps: React.ComponentProps<typeof Button>;
  onClear: () => void;
}) {
  const id = secretRefId(secret);
  return (
    <div
      className="flex items-start gap-[var(--space-3)] rounded-[var(--radius-md)] border p-[var(--space-3)]"
      style={{ borderColor: "var(--border-default)", background: "var(--color-surface-muted)" }}
    >
      <SecretGlyph />
      <div className="min-w-0 flex-1">
        <div
          className="truncate font-[family-name:var(--font-heading)] text-[length:var(--fs-cell)] font-semibold"
          style={{ color: "var(--text-heading)" }}
        >
          {secretRefLead(secret)}
        </div>
        <div
          className="mt-[1px] truncate text-[length:var(--fs-cell-meta)]"
          style={{ color: "var(--text-muted)" }}
        >
          {secret.type || "—"}
        </div>
        {showId ? (
          <div className="mt-[var(--space-1)] flex items-center gap-[var(--space-1)]">
            <span
              className="truncate font-mono text-[length:var(--fs-cell-meta)] font-[number:var(--fw-regular)]"
              style={{ color: "var(--text-muted)" }}
            >
              {id}
            </span>
            <CopyButton value={id} label="ID" />
          </div>
        ) : null}
      </div>
      {showControls ? (
        <div className="flex shrink-0 items-center gap-[var(--space-1)]">
          {/* A pencil, not the word "Change": the row it sits on is already a
              named slot, and three "Change" buttons down a Certificate form
              read as three identical actions. Not `IconButton` — that forces
              `aria-label`, which would override the caller's
              `<label htmlFor>` and leave the field's own name unspoken. This
              stays the control the label names, with `title` for the hover. */}
          <Button
            type="button"
            variant="ghost"
            size="sm"
            title="Change"
            disabled={disabled}
            {...changeProps}
          >
            <Glyph name="pencil" size={15} strokeWidth={1.8} />
          </Button>
          <IconButton size="sm" variant="ghost" label="Clear" disabled={disabled} onClick={onClear}>
            <Glyph name="close" size={15} strokeWidth={1.9} />
          </IconButton>
        </div>
      ) : null}
    </div>
  );
}

/* -------------------------------- component ------------------------------- */

export function SecretRefPicker({
  id,
  value,
  onChange,
  secrets,
  loading,
  error,
  onRetry,
  empty,
  noun = "secret",
  nounPlural = "secrets",
  summaryId = true,
  summaryControls = true,
  placeholder,
  searchPlaceholder,
  disabled,
  required,
  "aria-invalid": ariaInvalid,
  "aria-describedby": ariaDescribedBy,
}: SecretRefPickerProps) {
  const [open, setOpen] = React.useState(false);
  const [query, setQuery] = React.useState("");

  const byRef = React.useMemo(() => {
    const m = new Map<string, StoredSecretRef>();
    secrets.forEach((s) => m.set(s.ref, s));
    return m;
  }, [secrets]);

  const visible = React.useMemo(
    () => secrets.filter((s) => defaultMatch(s, query)),
    [secrets, query],
  );

  const selected = value ? (byRef.get(value) ?? fallbackSecret(value)) : null;

  const state: "loading" | "error" | "empty" | "ready" = loading
    ? "loading"
    : error
      ? "error"
      : secrets.length === 0
        ? "empty"
        : "ready";

  const commit = (ref: string) => {
    onChange(ref);
    setOpen(false);
    setQuery("");
  };

  if (state === "loading") {
    return (
      <div className={styles.root}>
        <PickerState state="loading" message={`Loading ${nounPlural}…`} />
      </div>
    );
  }

  if (state === "error") {
    return (
      <div className={styles.root}>
        <PickerState
          state="error"
          message={typeof error === "string" ? error : `Couldn’t load ${nounPlural}.`}
          onRetry={onRetry}
        />
      </div>
    );
  }

  if (state === "empty") {
    const action = empty?.action;
    return (
      <div className={styles.root}>
        <div
          className="flex items-center gap-[var(--space-3)] rounded-[var(--radius-md)] border border-dashed p-[var(--space-3)]"
          style={{ borderColor: "var(--border-default)", background: "var(--color-surface-muted)" }}
        >
          <SecretGlyph />
          <div className="min-w-0 flex-1">
            <div
              className="font-[family-name:var(--font-heading)] text-[length:var(--fs-cell)] font-semibold"
              style={{ color: "var(--text-heading)" }}
            >
              {empty?.text ?? `No ${nounPlural} stored yet`}
            </div>
            {empty?.hint ? (
              <div
                className="mt-[1px] text-[length:var(--fs-cell-meta)]"
                style={{ color: "var(--text-muted)" }}
              >
                {empty.hint}
              </div>
            ) : null}
          </div>
          {action ? (
            action.href ? (
              // A path that LEAVES this dialog is a real link, so it keeps
              // middle-click, "open in new tab" and the status bar. `Button`
              // renders a `<button>` only, so the variant classes go on the
              // `Link` rather than the label going inside a button.
              <Link
                href={action.href}
                className={buttonVariants({ variant: "ghost", size: "sm" })}
              >
                {action.label}
                <Glyph name="ext" size={14} strokeWidth={1.8} />
              </Link>
            ) : (
              <Button type="button" variant="ghost" size="sm" disabled={disabled} onClick={action.onClick}>
                {action.label}
              </Button>
            )
          ) : null}
        </div>
      </div>
    );
  }

  const listbox = (
    <div className="flex max-h-[320px] flex-col">
      <div className="border-b p-[var(--space-2)]" style={{ borderColor: "var(--border-subtle)" }}>
        <div className="relative">
          <span
            className="pointer-events-none absolute left-[var(--space-2)] top-1/2 -translate-y-1/2"
            style={{ color: "var(--text-muted)" }}
            aria-hidden="true"
          >
            <SearchIcon className="h-[15px] w-[15px]" strokeWidth={1.7} />
          </span>
          <Input
            value={query}
            autoFocus
            autoComplete="off"
            placeholder={searchPlaceholder ?? `Search ${nounPlural}…`}
            className="pl-8"
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto p-[var(--space-1)]" role="listbox">
        {visible.length ? (
          visible.map((s) => (
            <OptionRow
              key={s.ref}
              secret={s}
              selected={value === s.ref}
              onPick={() => commit(s.ref)}
            />
          ))
        ) : (
          <div
            className="p-[var(--space-3)] text-center text-[length:var(--fs-cell)]"
            style={{ color: "var(--text-muted)" }}
          >
            {`No matches${query ? ` “${query}”` : ""}`}
          </div>
        )}
      </div>
    </div>
  );

  // The focusable control that stands in for the field: "Change" on the card
  // when something is selected, the trigger otherwise. `id`, `aria-invalid`
  // and `aria-describedby` follow it, so the caller's `<label htmlFor>` always
  // names a control that exists.
  const fieldProps = {
    id,
    "aria-invalid": ariaInvalid,
    "aria-describedby": ariaDescribedBy,
    "aria-required": required || undefined,
  } as const;

  return (
    <div className={styles.root}>
      {/* ONE Popover for both shapes — the selected card is a PopoverAnchor, so
          the list opens against it and a different secret can be picked in
          place. Mounting the popover only while the trigger shows would leave the
          card's Change setting an `open` nothing consumes. */}
      <Popover
        open={open}
        onOpenChange={(o) => {
          setOpen(o);
          if (!o) setQuery("");
        }}
      >
        {selected ? (
          // With the controls off the card carries NO affordance of its own and
          // none is added back. Inside a repeatable row the row's remove takes
          // the wrong secret AND the reference name it was picked for, together,
          // and the operator adds the row again — a second, narrower undo of the
          // same mistake is furniture. `id` moves onto the card so the caller's
          // label still points at an element that exists.
          <PopoverAnchor asChild>
            <div id={summaryControls ? undefined : id}>
              <SelectedCard
                secret={selected}
                showId={summaryId}
                showControls={summaryControls}
                disabled={disabled}
                changeProps={{ ...fieldProps, onClick: () => setOpen(true) }}
                onClear={() => commit("")}
              />
            </div>
          </PopoverAnchor>
        ) : (
          <PopoverTrigger asChild>
            {/* NOT `Button`: its size scale (`sm` 28px / `md` 34px) is a button
                geometry, and this control sits in a field row beside Inputs.
                `.cf-field` is the shared field recipe those Inputs wear, so the
                trigger is the same height by construction rather than by a
                matched literal — the same call `CertificatePicker` makes.
                `.cf-field-expandable` reads the open border off `aria-expanded`,
                which Radix sets here; an inline border would outrank the
                stylesheet and kill the hover. */}
            <button
              type="button"
              disabled={disabled}
              className="cf-field cf-field-expandable flex w-full items-center gap-[var(--space-2)] rounded-[var(--radius-md)] border px-[12px] py-[var(--field-pad-y)] text-left text-[length:var(--fs-control)] outline-none"
              style={{
                background: disabled ? "var(--color-surface-muted)" : "var(--color-surface)",
                cursor: disabled ? "not-allowed" : "pointer",
              }}
              {...fieldProps}
            >
              <span className="shrink-0" style={{ color: "var(--text-muted)" }} aria-hidden="true">
                <KeyManagerIcon size={15} strokeWidth={1.6} />
              </span>
              <span className="min-w-0 flex-1 truncate" style={{ color: "var(--text-muted)" }}>
                {placeholder ?? `Select a ${noun}…`}
              </span>
              <span className="shrink-0" style={{ color: "var(--text-muted)" }} aria-hidden="true">
                <Glyph name="chevronDown" size={15} strokeWidth={1.8} />
              </span>
            </button>
          </PopoverTrigger>
        )}
        <PopoverContent align="start" className="w-[var(--radix-popover-trigger-width)] p-0">
          {listbox}
        </PopoverContent>
      </Popover>
    </div>
  );
}
