"use client";

/**
 * TlsCertificateFields.tsx — the TLS field widgets shared by every place a
 * listener or pool's TLS group is edited: the load balancer detail dialogs
 * (ListenerDialog, PoolDialog) and the create wizard.
 *
 * Defined once here: a reusable composed capability is a `patterns/` concern
 * (CONTRIBUTING.md, "Component boundary"), not something screens fork copies of.
 */

import * as React from "react";

import { Checkbox } from "@/components/ui/checkbox";
import { Glyph } from "@/components/icons";
import { CertificatePicker } from "@/components/patterns/CertificatePicker";
import {
  TLS_VERSION_DEFAULT,
  ALPN_PROTOCOL_VALUES,
  isObsoleteTlsVersion,
  type TlsVersion,
} from "@/lib/openstack/octavia";

/* ------------------------- inline certificate import ---------------------- */

/**
 * Which listener field opened the import dialog, so the new secret ref lands
 * back in the right one.
 *
 * `"sni"` carries no row index: the SNI field is one `multiple`
 * `CertificatePicker`, so an import always APPENDS to the ordered list, the
 * same way picking one from the popover does.
 *
 * `"crl"` is a real member because the import dialog's `"ca"` mode identifies a
 * certificate OR a revocation list by parsing (`use-import-certificate.ts`), so
 * the Revocation list field offers import like every other certificate field.
 */
export type ListenerCertificateImportTarget = { field: "default" | "sni" | "clientCa" | "crl" };

/** Pool equivalent. */
export type PoolCertificateImportTarget = "certificate" | "ca" | "crl";

/**
 * The props an `ImportCertificateDialog` needs to be driven by one of the
 * hooks below. Structurally the dialog's own contract, restated here so this
 * module does not have to import a SCREEN component: `patterns/` sits below
 * `src/app` in the component tiering (CONTRIBUTING.md, "Component boundary" —
 * screens compose patterns, never the reverse), so the hook owns the state and
 * the routing while the two screens that already own the dialog keep rendering
 * it.
 */
export interface CertificateImportDialogProps {
  open: boolean;
  role: "server" | "ca";
  onClose: () => void;
  onImported: (secretRef: string) => void;
}

/**
 * The listener half of the inline import: the target state, the role the
 * dialog opens in, and the routing of the created ref back to the field that
 * asked for it.
 *
 * They live in ONE place rather than at every call site: four adjacent
 * `else if` branches assigning mTLS trust refs are exactly the shape a
 * copy-paste swap hides in, and the detail dialog and the create wizard both
 * need the union, the `useState`, the role ternary and the `onImported` switch.
 *
 * Spread `dialogProps` onto an always-mounted `ImportCertificateDialog` —
 * always mounted and driven by `open`, because `ui/dialog.tsx`'s portal is
 * force-mounted and AnimatePresence, not a conditional render, decides when it
 * leaves.
 */
export function useListenerCertificateImport(apply: {
  onDefault: (secretRef: string) => void;
  /** Appends the imported ref to the ordered SNI list. */
  onSni: (secretRef: string) => void;
  onClientCa: (secretRef: string) => void;
  onCrl: (secretRef: string) => void;
}): {
  open: (target: ListenerCertificateImportTarget) => void;
  /** Dismiss without importing — the create wizard clears it when the provider
   *  changes and the whole TLS group is rebuilt. */
  close: () => void;
  dialogProps: CertificateImportDialogProps;
} {
  const [target, setTarget] = React.useState<ListenerCertificateImportTarget | null>(null);
  // Stable across renders (`setTarget` is), so a caller may safely list it in
  // an effect's dependency array — the wizard does.
  const close = React.useCallback(() => setTarget(null), []);
  return {
    open: setTarget,
    close,
    dialogProps: {
      open: target != null,
      // A CRL is a PEM secret like a CA — same role, same write shape; the
      // dialog identifies which of the two the paste actually is.
      role: target?.field === "default" || target?.field === "sni" ? "server" : "ca",
      onClose: close,
      onImported: (secretRef) => {
        if (target?.field === "default") apply.onDefault(secretRef);
        else if (target?.field === "sni") apply.onSni(secretRef);
        else if (target?.field === "clientCa") apply.onClientCa(secretRef);
        else if (target?.field === "crl") apply.onCrl(secretRef);
        setTarget(null);
      },
    },
  };
}

/** The pool half — same contract, three fields. */
export function usePoolCertificateImport(apply: {
  onCertificate: (secretRef: string) => void;
  onCa: (secretRef: string) => void;
  onCrl: (secretRef: string) => void;
}): {
  open: (target: PoolCertificateImportTarget) => void;
  close: () => void;
  dialogProps: CertificateImportDialogProps;
} {
  const [target, setTarget] = React.useState<PoolCertificateImportTarget | null>(null);
  const close = React.useCallback(() => setTarget(null), []);
  return {
    open: setTarget,
    close,
    dialogProps: {
      open: target != null,
      role: target === "certificate" ? "server" : "ca",
      onClose: close,
      onImported: (secretRef) => {
        if (target === "certificate") apply.onCertificate(secretRef);
        else if (target === "ca") apply.onCa(secretRef);
        else if (target === "crl") apply.onCrl(secretRef);
        setTarget(null);
      },
    },
  };
}

/**
 * SNI certificates, served by the hostname the client asks for — zero or
 * more, on top of (or instead of) the one default certificate.
 *
 * A thin wrapper over `CertificatePicker`'s own `multiple` mode — the picker
 * owns the add/remove list.
 */
export function SniCertificateList({
  id,
  refs,
  onChange,
  onImport,
  removeDisabledReason,
}: {
  id: string;
  refs: string[];
  onChange: (refs: string[]) => void;
  onImport: () => void;
  /** Holds every row's Remove closed at once — see `CertificatePicker`'s own
   *  note. */
  removeDisabledReason?: string;
}) {
  return (
    <CertificatePicker
      id={id}
      role="server"
      multiple
      value={refs}
      onChange={onChange}
      onImport={onImport}
      removeDisabledReason={removeDisabledReason}
    />
  );
}

/**
 * A checkbox row, matching the ones the create pages already draw
 * (`servers-create.module.css`'s `.checkRow` / `.checkRowLabel`, which
 * `LoadBalancersCreateClient` uses for the X-Forwarded-* group on this very
 * screen): body face, `--fs-sm` (14), heading colour. The labels declare their
 * size explicitly; inheriting whatever surrounds them would read a step smaller
 * than every other checkbox beside them.
 *
 * Expressed as tokens here rather than by importing that CSS module — it
 * belongs to a screen, and a pattern may not reach into one. `--space-3` (12)
 * stands in for the screen's raw 11px gap: the nearest step on the scale, and
 * no new spacing literal.
 */
const CHECK_ROW = "flex items-center gap-[var(--space-3)]";
const CHECK_LABEL =
  "font-[family-name:var(--font-body)] text-[length:var(--fs-sm)] text-[var(--text-heading)]";

/** `list` with `v` removed when present, appended when absent. */
function toggleIn<T>(list: T[], v: T): T[] {
  return list.includes(v) ? list.filter((x) => x !== v) : [...list, v];
}

/**
 * TLS versions.
 *
 * Only `TLS_VERSION_DEFAULT` is offered. The three obsolete versions are not an
 * opt-in: the backend does not decide whether they work. Octavia stores them,
 * answers 200 and reports `ACTIVE`, yet the amphora serves none of them — so
 * offering them could only produce a balancer which looks healthy and answers
 * nothing.
 *
 * They are still RENDERED, but only when `value` already carries one: a
 * resource created outside this form (from the CLI, say) can have an active
 * setting the operator must be able to see and clear. Clearing is one-way — the
 * row leaves with the value, and there is no control to put it back.
 */
export function TlsVersionField({
  value,
  onChange,
}: {
  value: TlsVersion[];
  onChange: (v: TlsVersion[]) => void;
}) {
  const toggle = (v: TlsVersion) => onChange(toggleIn(value, v));
  const inEffect = value.filter(isObsoleteTlsVersion);
  return (
    <div className="flex flex-col gap-[var(--space-2)]">
      <div role="group" aria-label="TLS versions" className="flex flex-col gap-[var(--space-3)]">
        {TLS_VERSION_DEFAULT.map((v) => (
          <label key={v} className={CHECK_ROW}>
            <Checkbox checked={value.includes(v)} onCheckedChange={() => toggle(v)} />
            <span className={CHECK_LABEL}>{v}</span>
          </label>
        ))}
      </div>
      {inEffect.length > 0 ? (
        <div className="flex flex-col gap-[var(--space-2)]">
          <div
            role="group"
            aria-label="Obsolete TLS versions"
            className="flex flex-col gap-[var(--space-3)]"
          >
            {inEffect.map((v) => (
              <label key={v} className={CHECK_ROW}>
                <Checkbox checked onCheckedChange={() => toggle(v)} />
                <span
                  className={`${CHECK_LABEL} inline-flex items-center gap-[var(--space-1)] text-[var(--color-warning-fg)]`}
                >
                  <Glyph name="alert" size={13} strokeWidth={1.9} aria-hidden="true" />
                  {v}
                </span>
              </label>
            ))}
          </div>
          <p className="font-[family-name:var(--font-body)] text-[length:var(--fs-xs)] text-[var(--text-muted)]">
            This balancer does not serve these versions; once cleared they can’t be added back.
          </p>
        </div>
      ) : null}
    </div>
  );
}

/** ALPN — the protocol the client and the balancer negotiate over TLS.
 *  Octavia's own preference order (`ALPN_PROTOCOL_VALUES`); an empty
 *  selection means Octavia's default. */
export function AlpnField({ value, onChange }: { value: string[]; onChange: (v: string[]) => void }) {
  const toggle = (v: string) => onChange(toggleIn(value, v));
  return (
    // One per line, same as TLS versions directly above it — the two groups
    // sit together and a stacked list beside a wrapped one would read as two
    // different kinds of control.
    <div role="group" aria-label="ALPN protocols" className="flex flex-col gap-[var(--space-3)]">
      {ALPN_PROTOCOL_VALUES.map((v) => (
        <label key={v} className={CHECK_ROW}>
          <Checkbox checked={value.includes(v)} onCheckedChange={() => toggle(v)} />
          <span className={CHECK_LABEL}>{v}</span>
        </label>
      ))}
    </div>
  );
}
