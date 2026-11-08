"use client";

/**
 * CertificatePicker — choose a stored TLS certificate for a terminating
 * listener or a pool.
 *
 * `multiple` feeds the SNI list (append + remove per row); single-select
 * (default) feeds the field's one certificate. The contract:
 *
 * 1. Every row reads in ONE order — common name, then the stored name, then
 *    expiry. The Barbican `secret_ref` never stands in for identity in a row,
 *    and never reaches the screen at all: a `secret_ref` is a fully-qualified
 *    URL on Barbican's own INTERNAL host, meaningless outside the deployment
 *    and unfetchable from an operator's browser. NO identifier of any kind is
 *    rendered — a field that has resolved the certificate to its common name
 *    does not also need to state the id behind it, and `/certificates` is where
 *    a record is looked up. The full `secret_ref` still travels verbatim in
 *    state and in every payload to Octavia; only what reaches the screen
 *    differs.
 *
 *    The meta line is the stored name ALONE: no SAN count and no "Self-signed"
 *    marker — see `identity()`. A self-signed certificate is stated on its
 *    record at `/certificates`, and the row never polices what an operator
 *    terminates TLS with.
 * 2. An unreadable payload (`facts: null`, `unreadable: true`) stays
 *    SELECTABLE — Octavia is the authority on whether a ref works, not this
 *    picker — and leads with its stored name, with a MUTED sub-line (nothing
 *    the operator did is wrong), never the danger tier.
 * 3. Import is the way out of an empty field. `onImport` is offered in TWO
 *    places: inside the popover footer, and as the empty state's own primary
 *    action. There is no link under the field once certificates exist: under
 *    a chosen certificate it would read as an action ON that certificate, and
 *    it would duplicate the popover's own footer one screen away. The empty
 *    state's action is the one that must stay, since it is the only exit from
 *    a field with nothing to pick.
 * 4. The failure copy is "Couldn't load certificates." with a Retry — no
 *    service name, no HTTP code.
 * 5. `removeDisabledReason` holds every remove/clear affordance on this field
 *    closed, with the reason on the control itself (`disabled` + `title`):
 *    the service refuses to leave a terminating listener with no certificate
 *    at all, and an operator who clicks the remove control must learn that
 *    there, not from a failed request.
 * 6. A PENDING SIGNING REQUEST gets a row too. It is SHOWN, never selectable:
 *    its own name leads, the sub-line says what it waits for, and its
 *    affordance is `onCompletePending` rather than a pick. `useCertificates`
 *    is what makes this safe rather than contradictory — the request's member
 *    secrets (a stored PRIVATE KEY and a CSR) are dropped there, so exactly
 *    one row stands for the record and no part of it is ever pickable. See
 *    that hook's header for both layers.
 * 7. NO REORDER CONTROLS. The SNI list is sent verbatim and stored in the
 *    order rows were added, but the product offers no Move up / Move down and
 *    does not describe the order as significant: with two certificates issued
 *    for the same hostname, reversing the list serves the same certificate
 *    both times. Octavia stores the order faithfully and the amphora does not
 *    use it to choose. Selection BY HOSTNAME is correct; only the tie-break
 *    among equally-matching certificates is not ours to decide. An absence
 *    needs no caption, and a caption explaining what an ordering does NOT
 *    decide would be the lexical noise the conventions forbid.
 *
 * A `"ca"` row may be a revocation list rather than a certificate — both are
 * stored as PEM text and only parsing tells them apart (`use-certificates.ts`).
 * Barbican gives a row only a name and a common name, so this row states
 * "Revocation list" plainly, in the same row order as every other row.
 *
 * Search matches the common name and the stored name, never the ref, which no
 * operator types.
 *
 * This component draws no visible `<label>` of its own; the CALLER supplies a
 * real `<label htmlFor={id}>` (via `FormDialogField`/`FormField`), and the
 * `id`, `aria-invalid` and `aria-describedby` given here land on the one
 * focusable control that stands in for the field — the "Change" control when
 * a single certificate is selected, or the trigger button otherwise.
 */

import * as React from "react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { IconButton } from "@/components/ui/icon-button";
import { Input } from "@/components/ui/input";
import { Popover, PopoverAnchor, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { CertificateIcon, Glyph, SearchIcon } from "@/components/icons";
import { PickerState } from "@/components/patterns/FormDialog";
import { ReasonTooltip } from "@/components/patterns/reason-tooltip";
import { daysUntilExpiry, expiresWithinDays, formatDaysRemaining, isExpired } from "@/lib/certificates";
import { formatDate } from "@/lib/format";
import { useCertificates, type CertificateOption, type CertificateRole } from "@/hooks/use-certificates";

import styles from "./CertificatePicker.module.css";

// Fixed element, so it is built once rather than on every render of the picker.
const loadingBlock = <PickerState state="loading" message="Loading certificates…" />;

/**
 * How long before expiry a certificate starts reading as needing attention.
 * Exported so `ImportCertificateDialog`'s parse preview agrees with this
 * picker about one date, rather than each carrying its own copy of the
 * same "30".
 */
export const RENEWAL_WINDOW_DAYS = 30;

/**
 * The chain-order hint on both New and Import Certificate's PEM textarea —
 * exported so the two dialogs share one sentence instead of each carrying its
 * own verbatim copy.
 */
export const ISSUER_FIRST_HINT = "Optional. The certificate’s issuer first.";

/** Leads with what the payload actually is: a certificate's common name, a
 *  revocation list's issuer, or — when neither parsed — the secret's name. */
export function certificateOptionLabel(o: CertificateOption): string {
  return o.facts?.commonName || o.crl?.issuer || o.secretName;
}

export function certificateExpiryTone(
  o: CertificateOption,
  now: Date = new Date(),
): "danger" | "warning" | "neutral" {
  if (!o.facts) return "neutral";
  if (isExpired(o.facts, now)) return "danger";
  if (expiresWithinDays(o.facts, RENEWAL_WINDOW_DAYS, now)) return "warning";
  return "neutral";
}

/**
 * `Expires in 9 days`, `Expired 01 Jan 2020`, or `Expires 14 Jun 2027` — the
 * three expiry tiers. Empty for an option with no parsed certificate — the
 * picker's rows and summary cards render no chip at all in that case. That is
 * NOT because the data is unavailable (`BarbicanSecret.expiration` exists) but
 * because Barbican's own `expiration` is a secret-lifecycle date the operator
 * sets on the secret, never the certificate's own `notAfter` parsed from its
 * payload. Showing it here would label the wrong date as the certificate's
 * expiry, which is worse than showing none.
 */
export function certificateExpiryText(o: CertificateOption, now: Date = new Date()): string {
  if (!o.facts) return "";
  const tone = certificateExpiryTone(o, now);
  if (tone === "danger") return `Expired ${formatDate(o.facts.notAfter.toISOString())}`;
  if (tone === "warning") {
    return `Expires in ${formatDaysRemaining(daysUntilExpiry(o.facts, now))}`;
  }
  return `Expires ${formatDate(o.facts.notAfter.toISOString())}`;
}

/**
 * The expiry, toned: plain text while comfortably in date, a `Badge` once it
 * needs attention (`docs/UI-CONVENTIONS.md`'s stated exception to "colour
 * belongs to status").
 */
export function CertificateExpiry({
  option,
  now,
}: {
  option: CertificateOption;
  now?: Date;
}): React.ReactNode {
  const tone = certificateExpiryTone(option, now);
  const text = certificateExpiryText(option, now);
  if (!text) return null;
  if (tone === "neutral") return <>{text}</>;
  return (
    <Badge
      size="sm"
      tone={tone}
      icon={<Glyph name={tone === "danger" ? "alert" : "clock"} size={11} strokeWidth={1.9} aria-hidden="true" />}
    >
      {text}
    </Badge>
  );
}

interface RowIdentity {
  /** What the row leads with — a common name, a CRL's issuer, or the stored
   *  name when neither parsed. */
  lead: string;
  /** The line underneath. Never null — an empty identity still says why. */
  sub: React.ReactNode;
}

/**
 * A selected ref this field's own `useCertificates(role)` list does not carry
 * — the create wizard's TLS group and the detail dialogs each run their own
 * independent fetch, so a ref picked or imported through one is briefly (or,
 * on a stale/cross-role mismatch, permanently) invisible to another mounted
 * elsewhere on the same page. `secretName` reads a human sentence, never the
 * raw ref — the ref stays confined to `CertificateCard`'s own `CopyId`.
 */
function fallbackOption(ref: string): CertificateOption {
  return {
    id: ref,
    secretRef: ref,
    secretName: "Selected certificate",
    facts: null,
    crl: null,
    unreadable: true,
    pending: false,
  };
}

/** Row order: common name, then the stored name, then expiry (rendered
 *  separately, alongside `sub`, never folded into it here). */
function identity(o: CertificateOption): RowIdentity {
  // A pending request has no certificate yet, so its OWN name leads and the
  // sub-line states what it is waiting for.
  if (o.pending) {
    return { lead: o.secretName, sub: "Awaiting signature: no certificate yet." };
  }
  if (o.crl) {
    const next = o.crl.nextUpdate
      ? `Next update ${formatDate(o.crl.nextUpdate.toISOString())}`
      : "No next update";
    return { lead: o.crl.issuer, sub: `${o.secretName} · Revocation list · ${next}` };
  }
  if (o.unreadable || !o.facts) {
    return { lead: o.secretName, sub: "Contents couldn’t be read." };
  }
  // The meta line is the STORED NAME and nothing else: the SAN count is a
  // number an operator cannot act on while choosing, and self-signedness is a
  // property of the certificate they can read on `/certificates`, not a
  // qualifier on the name in a picker row. Keeping that decision in
  // `identity()` itself means the dropdown rows and the selected card agree.
  return { lead: o.facts.commonName, sub: o.secretName || "—" };
}

/* --------------------------------- props --------------------------------- */

interface CertificatePickerCommonProps {
  id: string;
  role: CertificateRole;
  /** Opens the import flow inline; omitted where importing is not offered. */
  onImport?: () => void;
  /**
   * Opens the complete-signing flow for a `pending` row. Without it the row
   * still renders, minus the affordance. The option handed back carries the
   * signing request's id in `id`; its `secretRef` is a container ref and must
   * not be treated as a certificate.
   */
  onCompletePending?: (option: CertificateOption) => void;
  placeholder?: string;
  disabled?: boolean;
  /** Forwarded onto the control that stands in for this field — see the
   *  module header's accessibility note. */
  "aria-invalid"?: boolean | "true" | "false";
  "aria-describedby"?: string;
}

export interface CertificatePickerSingleProps extends CertificatePickerCommonProps {
  multiple?: false;
  /** The Barbican `secret_ref`, verbatim, or `""` for none selected. */
  value: string;
  onChange: (secretRef: string) => void;
  /**
   * Holds the field's Clear affordance closed, with this reason as its
   * `title` (and `disabled`). The service refuses to leave a terminating
   * listener with no certificate at all — the operator must learn that on
   * the control, not from a failed submit. Left unset, Clear is free.
   */
  removeDisabledReason?: string;
}

export interface CertificatePickerMultiProps extends CertificatePickerCommonProps {
  multiple: true;
  /** Barbican `secret_ref`s in the order rows were added, sent verbatim. */
  value: string[];
  onChange: (secretRefs: string[]) => void;
  /** Same hold, applied to every row's Remove control at once — the SNI list
   *  is refused as a whole when removing would leave the listener with no
   *  certificate, not per row. */
  removeDisabledReason?: string;
}

export type CertificatePickerProps = CertificatePickerSingleProps | CertificatePickerMultiProps;

/* --------------------------------- pieces --------------------------------- */

const ROW_BASE =
  "flex w-full items-start gap-[var(--space-2)] rounded-[var(--radius-sm)] px-[var(--space-2)] py-[var(--space-2)] text-left";

/**
 * A signing request awaiting its signature — the ONE row shape that is
 * genuinely not selectable. It holds a private key and a CSR, not a
 * certificate, so it cannot terminate TLS; it is SHOWN rather than hidden
 * because an operator who just generated it comes looking for it here.
 *
 * A `<div>`, not a `<button role="option">`: there is nothing to select, and
 * a disabled option row would still be announced as one. Its affordance is
 * Complete. Without `onCompletePending` the row still renders, minus that
 * control.
 *
 * No expiry chip: a request with no certificate has no expiry to state, and
 * inventing a tier for data that does not exist would mislead (the same holds
 * for `unreadable`).
 */
function PendingRow({
  option,
  onComplete,
}: {
  option: CertificateOption;
  onComplete?: () => void;
}) {
  const idn = identity(option);
  return (
    <div className={`${ROW_BASE} items-start`}>
      <span
        className="mt-[2px] flex w-4 shrink-0 justify-center"
        style={{ color: "var(--color-disabled)" }}
        aria-hidden="true"
      >
        <Glyph name="hourglass" size={15} strokeWidth={1.7} />
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-[2px]">
        <span
          className="min-w-0 overflow-hidden text-ellipsis whitespace-nowrap font-[family-name:var(--font-heading)] text-[length:var(--fs-cell)] font-semibold"
          style={{ color: "var(--color-disabled)" }}
        >
          {idn.lead}
        </span>
        <span
          className="overflow-hidden text-ellipsis whitespace-nowrap text-[length:var(--fs-cell-meta)]"
          style={{ color: "var(--text-muted)" }}
        >
          {idn.sub}
        </span>
      </span>
      {onComplete ? (
        <Button type="button" variant="link" size="sm" onClick={onComplete}>
          Complete
        </Button>
      ) : null}
    </div>
  );
}

function OptionRow({
  option,
  selected,
  onPick,
}: {
  option: CertificateOption;
  selected: boolean;
  onPick: () => void;
}) {
  const idn = identity(option);
  return (
    <button
      type="button"
      role="option"
      aria-selected={selected}
      onClick={onPick}
      className={`${ROW_BASE} cursor-pointer ${selected ? "bg-[var(--color-info-tint)]" : "hover:bg-[var(--color-surface-muted)]"}`}
    >
      <span
        className="mt-[2px] flex w-4 shrink-0 justify-center"
        style={{ color: selected ? "var(--color-info)" : "var(--text-muted)" }}
        aria-hidden="true"
      >
        {selected ? <Glyph name="check" size={15} strokeWidth={2.2} /> : <CertificateIcon size={15} strokeWidth={1.6} />}
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-[2px]">
        <span className="flex items-center justify-between gap-[var(--space-3)]">
          <span
            className="min-w-0 overflow-hidden text-ellipsis whitespace-nowrap font-[family-name:var(--font-heading)] text-[length:var(--fs-cell)]"
            style={{ fontWeight: selected ? 700 : 600, color: "var(--text-heading)" }}
          >
            {idn.lead}
          </span>
          <span className="shrink-0 text-[length:var(--fs-cell-meta)]" style={{ color: "var(--text-muted)" }}>
            <CertificateExpiry option={option} />
          </span>
        </span>
        <span
          className="overflow-hidden text-ellipsis whitespace-nowrap text-[length:var(--fs-cell-meta)]"
          style={{ color: "var(--text-muted)" }}
        >
          {idn.sub}
        </span>
      </span>
    </button>
  );
}

function CertificateCard({
  option,
  removeDisabledReason,
  onChange: onOpenChange,
  onClear,
  changeId,
  ariaInvalid,
  ariaDescribedBy,
}: {
  option: CertificateOption;
  removeDisabledReason?: string;
  /** Opens the popover to change this pick — single mode only. */
  onChange?: () => void;
  /** Removes this pick — single mode clears, multi mode drops the row. */
  onClear: () => void;
  /** `id` for the field's one primary interactive control (Change, or —
   *  absent onChange — the Remove control). */
  changeId?: string;
  /** Forwarded onto that same primary control — single mode only, where a
   *  selected certificate replaces the trigger with this card. */
  ariaInvalid?: boolean | "true" | "false";
  ariaDescribedBy?: string;
}) {
  const idn = identity(option);
  const held = Boolean(removeDisabledReason);
  return (
    <div
      className="flex items-start gap-[var(--space-3)] rounded-[var(--radius-md)] border p-[var(--space-3)]"
      style={{ borderColor: "var(--border-subtle)", background: "var(--color-surface)" }}
    >
      <span className="mt-[1px] shrink-0" style={{ color: "var(--text-muted)" }} aria-hidden="true">
        <CertificateIcon size={17} strokeWidth={1.6} />
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-[var(--space-2)]">
        <span
          // `--fs-sm` (14). Deliberately NOT `--fs-cell` (13.5) like the
          // dropdown's option rows: those are dense menu rows, this is the
          // chosen certificate standing in the field, and the half-step between
          // them is what makes the selection read as the result rather than as
          // one more row.
          className="overflow-hidden text-ellipsis whitespace-nowrap font-[family-name:var(--font-heading)] text-[length:var(--fs-sm)] font-semibold"
          style={{ color: "var(--text-heading)" }}
        >
          {idn.lead}
        </span>
        <div className="flex flex-wrap items-baseline gap-[var(--space-2)]">
          <span className="min-w-0 text-[length:var(--fs-cell-meta)]" style={{ color: "var(--text-muted)" }}>
            {idn.sub}
          </span>
          <span className="shrink-0 text-[length:var(--fs-cell-meta)]" style={{ color: "var(--text-muted)" }}>
            <CertificateExpiry option={option} />
          </span>
        </div>
        {/* No certificate ID row. A field that has already resolved the
            certificate to its common name does not also need to state the
            identifier behind it — that belongs on `/certificates`, where an
            operator goes to look a record up. The `secret_ref` still travels
            verbatim in state and in every payload to Octavia; only the
            display omits it. */}
      </div>
      <div className="flex shrink-0 items-center gap-1">
        {/* No Move up / Move down — see the file header, item 7. The amphora
            does not use the stored order to choose a certificate, so such
            controls would promise a decision they never make. */}
        {onOpenChange ? (
          <IconButton
            id={changeId}
            size="sm"
            variant="ghost"
            label="Change certificate"
            title="Change"
            onClick={onOpenChange}
            aria-invalid={ariaInvalid}
            aria-describedby={ariaDescribedBy}
          >
            <Glyph name="chevronDown" size={15} strokeWidth={1.8} />
          </IconButton>
        ) : null}
        {/* THE CLEAR ✕ IS MULTI-MODE ONLY. Where a
            chevron stands beside it — the single-certificate field — the two
            controls read as the same errand: an operator who wants a
            different certificate opens the picker and picks one, and clearing
            to empty first is a state a terminating listener cannot be saved
            in anyway. In the SNI list there IS no chevron, and this ✕ is the
            only way to drop a row, so it stays there. */}
        {onOpenChange ? null : (
          <ReasonTooltip reason={removeDisabledReason}>
            <IconButton
              id={changeId}
              size="sm"
              variant="ghost"
              // Always "Remove <name>": this branch is multi-mode only, so the
              // row is one of a list, even a ONE-entry list.
              label={`Remove ${idn.lead}`}
              disabled={held}
              onClick={onClear}
              aria-invalid={ariaInvalid}
              aria-describedby={ariaDescribedBy}
            >
              <Glyph name="close" size={15} strokeWidth={1.8} />
            </IconButton>
          </ReasonTooltip>
        )}
      </div>
    </div>
  );
}

/* -------------------------------- component -------------------------------- */

export function CertificatePicker(props: CertificatePickerProps) {
  const {
    id,
    role,
    onImport,
    onCompletePending,
    placeholder,
    disabled,
    "aria-invalid": ariaInvalid,
    "aria-describedby": ariaDescribedBy,
  } = props;
  const multiple = props.multiple === true;
  const removeDisabledReason = props.removeDisabledReason;
  const held = Boolean(removeDisabledReason);

  const { options, isLoading, isError, refetch } = useCertificates(role);
  // Selectable options ONLY. A pending request's `secretRef` is a container
  // ref, and this map is what every selected value is resolved through — so
  // keeping pending out of it makes "a container ref reaches a selected
  // value, a payload read, or a `CertificateCard`" impossible by
  // construction, rather than only blocked at the click.
  const byRef = React.useMemo(() => {
    const m = new Map<string, CertificateOption>();
    options.forEach((o) => {
      if (!o.pending) m.set(o.secretRef, o);
    });
    return m;
  }, [options]);

  const [open, setOpen] = React.useState(false);
  const [query, setQuery] = React.useState("");

  const selectedList: string[] = multiple
    ? Array.isArray(props.value)
      ? props.value
      : []
    : props.value
      ? [props.value]
      : [];
  const selectedSet = new Set(selectedList);

  const q = query.trim().toLowerCase();
  const matches = (o: CertificateOption): boolean => {
    if (!q) return true;
    const cn = (o.facts?.commonName ?? o.crl?.issuer ?? "").toLowerCase();
    return cn.includes(q) || o.secretName.toLowerCase().includes(q);
  };
  // A pending record can never BE a selected value, so it is not eligible for
  // the multi list's "already added" test either — it simply always shows.
  const available = options.filter(
    (o) => (multiple ? o.pending || !selectedSet.has(o.secretRef) : true) && matches(o),
  );
  const pendingAvailable = available.filter((o) => o.pending);
  const selectableAvailable = available.filter((o) => !o.pending);
  /** Every option that could ever be picked, before the search narrows them. */
  const selectableOptionCount = options.filter((o) => !o.pending).length;

  const commit = (ref: string) => {
    // Belt to `byRef`'s braces: a pending option is never rendered as a
    // pickable row, but nothing downstream should depend on that being the
    // only guard.
    if (byRef.get(ref) == null) return;
    if (multiple) {
      if (!selectedSet.has(ref)) (props as CertificatePickerMultiProps).onChange(selectedList.concat(ref));
      setQuery("");
    } else {
      (props as CertificatePickerSingleProps).onChange(ref);
      setOpen(false);
      setQuery("");
    }
  };
  const clearSingle = () => {
    if (held) return;
    (props as CertificatePickerSingleProps).onChange("");
  };
  const removeAt = (index: number) => {
    if (held) return;
    (props as CertificatePickerMultiProps).onChange(selectedList.filter((_, i) => i !== index));
  };

  const state: "error" | "loading" | "empty" | "ready" = isError
    ? "error"
    : isLoading
      ? "loading"
      : options.length === 0
        ? "empty"
        : "ready";

  const importRow = onImport ? (
    <button
      type="button"
      onClick={onImport}
      disabled={disabled}
      className={`${ROW_BASE} cursor-pointer font-[family-name:var(--font-heading)] font-semibold text-[length:var(--fs-cell)] hover:bg-[var(--color-surface-muted)]`}
      // MUTED, not link-coloured. This row sits at the foot of a list of
      // certificates the operator came here to choose from; in brand link
      // colour it would compete with the picking itself for attention, when it
      // is the way out for the case where none of them fit. The glyph beside
      // it is muted too, so the row reads as one thing.
      style={{ color: disabled ? "var(--color-disabled)" : "var(--text-muted)" }}
    >
      <span className="mt-[1px] flex w-4 shrink-0 justify-center" style={{ color: "var(--text-muted)" }} aria-hidden="true">
        <Glyph name="upload" size={15} strokeWidth={1.8} />
      </span>
      {/* "Import certificate" — the same words as the header CTA on
          `/certificates`, so one act is named one way across the product. The
          empty state's own control keeps the longer "Import a certificate"
          label: it is an icon-only button whose accessible name has to stand
          alone, with no row of text beside it to lean on. */}
      Import certificate
    </button>
  ) : null;

  const panel = (
    // Fills whatever `PopoverContent` sizes itself to, which is the trigger's
    // own width (see its `style` below), so the list is never narrower than
    // the control it belongs to.
    <div className="flex w-full min-w-0 flex-col">
      <div className="border-b p-[var(--space-2)]" style={{ borderColor: "var(--border-subtle)" }}>
        <div className="relative">
          <span
            className="pointer-events-none absolute left-[10px] top-1/2 -translate-y-1/2"
            style={{ color: "var(--text-muted)" }}
            aria-hidden="true"
          >
            <SearchIcon className="h-[15px] w-[15px]" strokeWidth={1.7} />
          </span>
          <Input
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search by common name or stored name…"
            className="pl-8"
          />
        </div>
      </div>
      {/* The pending rows sit ABOVE the listbox, not inside it. They read as
          one continuous list (same row geometry, no divider, no heading), but
          a `listbox` may only contain `option` children — and a pending row
          is deliberately not an option, and carries its own Complete control,
          which an option may not either. Keeping them out is what lets the
          selectable rows below stay a truthful listbox. */}
      <div className="flex max-h-[264px] flex-col gap-[2px] overflow-y-auto p-[var(--space-1)]">
        {pendingAvailable.length ? (
          <div className="flex flex-col gap-[2px]">
            {pendingAvailable.map((o) => (
              <PendingRow
                key={o.secretRef}
                option={o}
                onComplete={onCompletePending ? () => onCompletePending(o) : undefined}
              />
            ))}
          </div>
        ) : null}
        {/* Rendered only when it has options to hold: an empty `listbox` is
            announced as a list with nothing in it, and the message below is
            not an option and must not sit inside one. */}
        {selectableAvailable.length ? (
          <div role="listbox" className="flex flex-col gap-[2px]">
            {selectableAvailable.map((o) => (
              <OptionRow
                key={o.secretRef}
                option={o}
                selected={!multiple && props.value === o.secretRef}
                onPick={() => commit(o.secretRef)}
              />
            ))}
          </div>
        ) : (
          // Keyed off the SELECTABLE rows, not off `available`: a pending row
          // is shown but can never be picked, so a popover holding only one
          // still owes the operator a line saying there is nothing to choose.
          // "All certificates added." likewise counts only certificates —
          // with none stored it would claim an addition that never happened.
          <div className="p-[var(--space-3)] text-center text-[length:var(--fs-cell)]" style={{ color: "var(--text-muted)" }}>
            {multiple && q === "" && selectableOptionCount
              ? "All certificates added."
              : `No matches${q ? ` “${query}”` : ""}`}
          </div>
        )}
      </div>
      {importRow ? (
        <div className="flex flex-col gap-[2px] border-t p-[var(--space-1)]" style={{ borderColor: "var(--border-subtle)" }}>
          {importRow}
        </div>
      ) : null}
    </div>
  );

  const triggerText = multiple ? (placeholder ?? "Add a certificate…") : (placeholder ?? "Select a certificate…");
  const showTrigger = multiple || selectedList.length === 0;

  const errorBlock = (
    <PickerState state="error" message="Couldn’t load certificates." onRetry={() => refetch()} />
  );

  const emptyBlock = (
    <div
      className="flex items-center gap-[var(--space-3)] rounded-[var(--radius-md)] border border-dashed p-[var(--space-3)]"
      style={{ borderColor: "var(--border-default)", background: "var(--color-surface-muted)" }}
    >
      <span className="shrink-0" style={{ color: "var(--text-muted)" }} aria-hidden="true">
        <CertificateIcon size={17} strokeWidth={1.6} />
      </span>
      <div className="min-w-0 flex-1">
        <div className="font-[family-name:var(--font-heading)] text-[length:var(--fs-cell)] font-semibold" style={{ color: "var(--text-heading)" }}>
          No certificates stored yet
        </div>
        <div className="mt-[1px] text-[length:var(--fs-cell-meta)]" style={{ color: "var(--text-muted)" }}>
          Import a certificate here to select it for this field.
        </div>
      </div>
      {onImport ? (
        <IconButton size="sm" variant="ghost" label="Import a certificate" title="Import a certificate" onClick={onImport} disabled={disabled}>
          {/* `import` — the import action's glyph, distinct from `upload`:
           *  import is not upload. */}
          <Glyph name="import" size={15} strokeWidth={1.8} />
        </IconButton>
      ) : null}
    </div>
  );


  return (
    <div className={styles.root}>
      {state === "error" ? (
        errorBlock
      ) : state === "empty" ? (
        emptyBlock
      ) : state === "loading" ? (
        loadingBlock
      ) : (
        <>
          {multiple ? (
            selectedList.length ? (
              <div className="flex flex-col gap-[var(--space-2)]">
                {selectedList.map((ref, i) => {
                  const o = byRef.get(ref) ?? fallbackOption(ref);
                  return (
                    <CertificateCard
                      key={ref}
                      option={o}
                      removeDisabledReason={removeDisabledReason}
                      onClear={() => removeAt(i)}
                    />
                  );
                })}
              </div>
            ) : null
          ) : null}
          {/* ONE `Popover` FOR BOTH SHAPES. It must stay mounted once a single
              certificate has been chosen, so the selected card's "Change"
              chevron has an `open` state to drive; the ✕ is not offered in
              single mode, so Change is the only way to a different
              certificate. The card is a `PopoverAnchor`, so the list opens
              against it and the operator can pick a different certificate in
              place. */}
          <Popover open={open} onOpenChange={(o) => { setOpen(o); if (!o) setQuery(""); }}>
            {!multiple && selectedList.length ? (
              <PopoverAnchor asChild>
                <div>
                  <CertificateCard
                    option={byRef.get(props.value as string) ?? fallbackOption(props.value as string)}
                    removeDisabledReason={removeDisabledReason}
                    onChange={() => setOpen((v) => !v)}
                    onClear={clearSingle}
                    changeId={id}
                    ariaInvalid={ariaInvalid}
                    ariaDescribedBy={ariaDescribedBy}
                  />
                </div>
              </PopoverAnchor>
            ) : null}
            {showTrigger ? (
              <PopoverTrigger asChild>
                {/* `aria-invalid` is valid on any ARIA role (it's a global
                    state), but jsx-a11y's role map doesn't list it for
                    "button" — a false positive; `FormField` clones this prop
                    onto whichever control stands in for the field, and here
                    that's this trigger. */}
                {/* eslint-disable-next-line jsx-a11y/role-supports-aria-props */}
                <button
                  type="button"
                  // Multi mode has no single "Change" control to carry the
                  // field's id instead — the trigger stays the one primary
                  // control throughout, so the id (and therefore the
                  // caller's `<label htmlFor>`) always lands here.
                  id={multiple || selectedList.length === 0 ? id : undefined}
                  disabled={disabled}
                  aria-invalid={ariaInvalid}
                  aria-describedby={ariaDescribedBy}
                  aria-haspopup="listbox"
                  aria-expanded={open}
                  // `--fs-control` (15), the size every other interactive
                  // field in this form uses — `Input`, `Select` and the
                  // `Combobox` trigger all author it.
                  // The trigger is a select, so it carries the shared field
                  // hover (styles/field-hover.css) like every other field: the
                  // hairline lifts to `--border-strong` when pointed at, and
                  // yields to disabled, open and invalid.
                  //
                  // Its resting and open borders are NOT inline. An inline
                  // declaration outranks every stylesheet rule, so the hover
                  // could never reach them — `.cf-field-expandable` reads the
                  // open border off the `aria-expanded` above instead, the same
                  // way the Combobox does, and the focus ring comes from the
                  // `--shadow-focus-ring` token.
                  className="cf-field cf-field-expandable flex w-full items-center gap-[var(--space-2)] rounded-[var(--radius-md)] border px-[12px] py-[var(--field-pad-y)] text-left text-[length:var(--fs-control)] outline-none"
                  style={{
                    background: disabled ? "var(--color-surface-muted)" : "var(--color-surface)",
                    cursor: disabled ? "not-allowed" : "pointer",
                  }}
                >
                  {/* No leading glyph. The trigger is a select, and a select's
                      one affordance is the chevron below — a certificate mark
                      in front of "Select a certificate" restated the field's
                      own label in picture form. The entity glyph still marks
                      the rows and the selected cards, where it distinguishes
                      one thing from another instead of decorating a control. */}
                  <span
                    className="flex-1 overflow-hidden text-ellipsis whitespace-nowrap"
                    style={{ color: "var(--text-muted)" }}
                  >
                    {triggerText}
                  </span>
                  <span className="inline-flex shrink-0" style={{ color: "var(--text-muted)", transform: open ? "rotate(180deg)" : "none" }} aria-hidden="true">
                    <Glyph name="chevronDown" size={16} strokeWidth={1.7} />
                  </span>
                </button>
              </PopoverTrigger>
            ) : null}
            <PopoverContent
              align="start"
              className="p-0"
              // Radix measures the trigger (or the anchor, when a certificate
              // is already chosen) and exposes its width here, so the dropdown
              // is exactly as wide as the control it belongs to however the
              // surrounding grid sizes that control. A floor keeps the list
              // readable in a narrow column, where matching would make it
              // narrower than its own rows need.
              style={{
                width: "var(--radix-popover-trigger-width)",
                minWidth: "320px",
              }}
            >
              {panel}
            </PopoverContent>
          </Popover>
        </>
      )}
    </div>
  );
}
