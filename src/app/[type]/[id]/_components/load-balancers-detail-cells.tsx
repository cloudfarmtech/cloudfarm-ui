"use client";

/**
 * load-balancers-detail-cells.tsx — status-pair renderer + the provider display
 * name for the Load Balancer detail screen.
 *
 * IP addresses render through `ValueCell type="ip"` — Mono 13 with the universal copy
 * affordance.
 */

import { cn } from "@/lib/utils";
import { StatusIndicator } from "@/components/patterns/status-indicator";
import {
  OperatingStatusCell,
  ProvisioningStatusCell,
} from "@/app/[type]/_components/load-balancer-config";
import { AttributeMarker } from "@/components/patterns/AttributeMarker";
import { Glyph } from "@/components/icons";
import {
  CertificateExpiry,
  certificateExpiryText,
  certificateOptionLabel,
} from "@/components/patterns/CertificatePicker";
import { useCertificates } from "@/hooks/use-certificates";
import { listenerTerminatesTls } from "@/app/[type]/new/_lib/lb-tls-rules";
import type { LbL7Policy, LbL7Rule, LbListener, LbPool } from "./load-balancers-detail-view";
import lbStyles from "./load-balancers-detail.module.css";

/* -------------------------------- helpers ---------------------------------- */

/* The Listeners tree never truncates a node name in JS: `.nodeName`, `.condText` and `.param`
   each end-ellipsise in CSS, which truncates to the space actually available instead of to a
   number that is right for no particular width, and every row keeps the full value in its
   `title`. One truncation mechanism, not two stacked on top of each other. */

export const IP_RE = /^(\d{1,3}\.){3}\d{1,3}$|^[0-9a-fA-F:]+$/;

/**
 * Octavia's `provider` is a raw API token (`amphora` / `ovn`). User-facing copy
 * never shows raw API tokens (docs/UI-CONVENTIONS.md, "Copy, casing and
 * terminology") — the same rule ports apply to `device_owner` — so every
 * surface renders the display name. An unknown
 * provider (a third-party driver) falls back to its capitalized token rather
 * than being dropped.
 */
const PROVIDER_LABEL: Record<string, string> = {
  amphora: "Amphora",
  ovn: "OVN",
};

export function providerLabel(provider: string): string {
  const key = provider.trim().toLowerCase();
  if (!key) return "";
  return PROVIDER_LABEL[key] ?? key.charAt(0).toUpperCase() + key.slice(1);
}

/**
 * L7 policy `action` is the same class of raw API token as `provider` — the
 * tree's meta line renders the display name. Strings are the ones the L7 dialog's own
 * Action select offers (load-balancers-detail-dialogs.tsx), so the action reads identically
 * wherever it appears. Unknown actions fall back to the raw
 * token rather than rendering blank.
 */
const L7_ACTION_LABEL: Record<string, string> = {
  REDIRECT_TO_POOL: "Redirect to pool",
  REDIRECT_TO_URL: "Redirect to URL",
  REDIRECT_PREFIX: "Redirect prefix",
  REJECT: "Reject",
};

export function l7ActionLabel(action: string): string {
  return L7_ACTION_LABEL[action] ?? action;
}

/**
 * The authoritative L7 rule lexicon — the one map read by both the tree row (below)
 * and the Add/Edit rule dialog (load-balancers-detail-dialogs.tsx), so a rule
 * reads identically in both places. Raw API tokens (`HOST_NAME`, `EQUAL_TO`, …)
 * never reach a label, an option, or a sentence (docs/UI-CONVENTIONS.md, "Copy,
 * casing and terminology").
 */
const RULE_TYPE_LABEL: Record<string, string> = {
  HOST_NAME: "Host name",
  PATH: "Path",
  FILE_TYPE: "File type",
  HEADER: "Header",
  COOKIE: "Cookie",
  SSL_CONN_HAS_CERT: "Client certificate",
  SSL_VERIFY_RESULT: "Certificate verification result",
  SSL_DN_FIELD: "Certificate DN field",
};

export function ruleTypeLabel(type: string): string {
  return RULE_TYPE_LABEL[type] ?? type;
}

const COMPARE_TYPE_LABEL: Record<string, string> = {
  EQUAL_TO: "Equals",
  STARTS_WITH: "Starts with",
  ENDS_WITH: "Ends with",
  CONTAINS: "Contains",
  REGEX: "Matches regex",
};

export function compareTypeLabel(compareType: string): string {
  return COMPARE_TYPE_LABEL[compareType] ?? compareType;
}

/** The verb form for a condition sentence — plain, or inverted when the rule
 *  carries `invert`. `SSL_CONN_HAS_CERT` is the one two-word exception: the
 *  value is always "true", so "equals true" would be noise, and
 *  inverting reads as the plain-English opposite — callers special-case it in
 *  `ruleSentence`, never here. */
const COMPARE_VERB: Record<string, [plain: string, inverted: string]> = {
  EQUAL_TO: ["equals", "does not equal"],
  STARTS_WITH: ["starts with", "does not start with"],
  ENDS_WITH: ["ends with", "does not end with"],
  CONTAINS: ["contains", "does not contain"],
  REGEX: ["matches regex", "does not match regex"],
};

function compareVerb(compareType: string, invert: boolean): string {
  const pair = COMPARE_VERB[compareType];
  const [plain, inverted] = pair ?? [
    compareType.toLowerCase(),
    `does not match ${compareType.toLowerCase()}`,
  ];
  return invert ? inverted : plain;
}

/**
 * Which `compareType` values are legal for a given rule `type`: FILE_TYPE narrows to
 * REGEX/EQUAL_TO only; the two certificate-presence/result types are forced
 * to EQUAL_TO alone; every other type accepts all five.
 */
export function ruleCompareOptions(type: string): string[] {
  if (type === "FILE_TYPE") return ["EQUAL_TO", "REGEX"];
  if (type === "SSL_CONN_HAS_CERT" || type === "SSL_VERIFY_RESULT") return ["EQUAL_TO"];
  return ["EQUAL_TO", "STARTS_WITH", "ENDS_WITH", "CONTAINS", "REGEX"];
}

/** `key` is required for these three types (header/cookie/DN-field
 *  name), forbidden for the two SSL types, and force-nulled server-side for
 *  every other type. */
export function ruleNeedsKey(type: string): boolean {
  return type === "HEADER" || type === "COOKIE" || type === "SSL_DN_FIELD";
}

/**
 * A rule has no name; its meaning goes in the name slot as one sentence,
 * with the literal it compares against in mono (folded in here as the caller
 * renders `value` inline — see LoadBalancersDetailClient's condNode). `invert`
 * is folded into the verb, never a separate marker.
 */
export function ruleSentence(rule: LbL7Rule): string {
  const typeLabel = ruleTypeLabel(rule.type);
  const keyPart = rule.key ? ` ${rule.key}` : "";
  if (rule.type === "SSL_CONN_HAS_CERT") {
    return rule.invert ? "No client certificate present" : "Client certificate present";
  }
  return `${typeLabel}${keyPart} ${compareVerb(rule.compareType, rule.invert)} ${rule.value}`;
}

/**
 * The rendered counterpart to `ruleSentence` — the same sentence, structured
 * so the literal(s) it compares against draw in mono and the verb draws
 * muted, matching every other tree row's name/meta split. A disabled rule's
 * `.condOff` cascades ALL of it (base, mono, verb) to the same muted color —
 * uniformly grey, not selectively.
 */
export function ConditionText({ rule }: { rule: LbL7Rule }) {
  const off = !rule.adminStateUp;
  if (rule.type === "SSL_CONN_HAS_CERT") {
    return (
      <span className={cn(lbStyles.condText, off && lbStyles.condOff)} title={ruleSentence(rule)}>
        <span className={lbStyles.condMono}>
          {rule.invert ? "No client certificate present" : "Client certificate present"}
        </span>
      </span>
    );
  }
  return (
    <span className={cn(lbStyles.condText, off && lbStyles.condOff)} title={ruleSentence(rule)}>
      {ruleTypeLabel(rule.type)}
      {rule.key ? <> <span className={lbStyles.condMono}>{rule.key}</span></> : null}{" "}
      <span className={lbStyles.condVerb}>{compareVerb(rule.compareType, rule.invert)}</span>{" "}
      {/* The literal is the one unbounded, operator-authored part of the
          sentence, so it ellipsises in CSS like the tree's name slots; the
          title above still carries the sentence in full. */}
      <span className={lbStyles.condMono}>{rule.value}</span>
    </span>
  );
}

/**
 * A policy whose configuration makes it inert: no rules at all, or every
 * rule disabled. Both cases render the SAME "Not enforced" marker (the
 * operator's problem is identical either way), with a distinct
 * reason string for the tooltip/accessible name. Returns null when the policy
 * is enforced (at least one enabled rule).
 */
export function l7PolicyInertReason(policy: LbL7Policy): string | null {
  if (policy.rules.length === 0) {
    return "This policy has no rules, so it matches nothing and is never applied to traffic.";
  }
  if (policy.rules.every((r) => !r.adminStateUp)) {
    return "Every rule on this policy is disabled, so it matches nothing and is never applied to traffic.";
  }
  return null;
}

export function StatusPair({
  operating,
  provisioning,
  provisioningOverrideLabel,
  size = "sm",
}: {
  operating: string;
  provisioning: string;
  /**
   * Header-only override for the failover in-flight window: while the
   * failover mutation itself is pending (client-side, NOT derived from
   * `provisioning`), the header's own status chip reads "Failing over…"
   * instead of the generic PENDING_UPDATE "Updating…" — regardless of what
   * `provisioning` currently is (it may still read the pre-failover status
   * until the invalidation-triggered refetch lands). Undefined everywhere
   * else (listener/pool/member rows never pass this) leaves the normal
   * `ProvisioningStatusCell` rendering untouched.
   */
  provisioningOverrideLabel?: string;
  /** Defaults to the tree/list's "sm"; the detail header passes "md" (the
   *  step every detail-header status chip renders at). */
  size?: "sm" | "md";
}) {
  return (
    <span className={lbStyles.statusPair}>
      <OperatingStatusCell status={operating} size={size} />
      <span className={lbStyles.statusDivider} />
      {provisioningOverrideLabel
        ? <StatusIndicator kind="progress" label={provisioningOverrideLabel} size={size} />
        : <ProvisioningStatusCell status={provisioning} size={size} />}
    </span>
  );
}

/* --------------------------------- TLS markers ------------------------------ */

/**
 * A pool that re-encrypts to its members (Octavia's `tls_enabled`) carries the
 * `Encrypted` marker. Pure — the pool's own field is the whole answer, no
 * Barbican lookup involved (the picker for a pool's client certificate lives
 * in `PoolDialog`, not here).
 */
/** The same `lock` glyph volume-cells.tsx uses for an encrypted (LUKS)
 *  volume — reused here ONLY for the pool's `Encrypted` marker, which names
 *  the same concept (traffic IS encrypted onward). The listener's `TLS`
 *  marker names a different, nearly opposite fact — decryption HAPPENS HERE,
 *  traffic onward is plaintext unless the pool is separately encrypted — so
 *  it deliberately does not borrow this glyph. There is no termination-specific
 *  glyph, so the `TLS` marker is label-only. */
const ENCRYPTION_ICON = <Glyph name="lock" size={12} strokeWidth={1.8} />;

export function PoolEncryptionMarker({ pool }: { pool: LbPool }) {
  if (!pool.tlsEnabled) return null;
  return (
    <AttributeMarker
      label="Encrypted"
      reason="This pool re-encrypts traffic to its members."
      icon={ENCRYPTION_ICON}
    />
  );
}

/**
 * A listener that terminates TLS (`TERMINATED_HTTPS` — never a passthrough
 * `HTTPS`, see `listenerTerminatesTls`) carries the `TLS` marker. Where its
 * `defaultCertificateRef` resolves through `useCertificates("server")`, the
 * row also names the certificate's common name and expiry, styled exactly as
 * `CertificatePicker` describes the same certificate elsewhere — the name
 * through `certificateOptionLabel` and the expiry through `CertificateExpiry`,
 * which owns the COMPOSITION too (plain text in date, a toned `Badge` once it
 * needs attention). Both surfaces share that composition, so they cannot drift.
 *
 * A ref is Barbican's opaque, internal-host secret URL — never rendered. When
 * it does not resolve (not found, not readable, or SNI-only with no default),
 * the marker stands alone.
 *
 * Only mount this for a listener that terminates TLS — see the perf note on
 * `useCertificates`. The internal check below is a second, defensive guard
 * for a caller that (wrongly) mounts it anyway; it does not save the fetch,
 * because the hook has already run by the time this component's body reaches
 * it. The caller-side gate is what keeps a TLS-free load balancer from paying
 * for certificate enrichment at all.
 */
/* ---------------------------- node parameters ----------------------------
   A tree node's facts sit on a sub-line under its name as `key: value` pairs,
   rather than as one run-on string after it. See
   `.paramRun` in load-balancers-detail.module.css for why the pair carries its
   contrast in ink alone, and why nothing here is mono. */

export function NodeParam({
  label,
  dim,
  title,
  children,
}: {
  label: string;
  dim?: boolean;
  title?: string;
  children: React.ReactNode;
}) {
  return (
    <span className={`${lbStyles.param} ${dim ? lbStyles.paramDim : ""}`} title={title}>
      <span className={lbStyles.paramKey}>{label}: </span>
      <span className={lbStyles.paramValue}>{children}</span>
    </span>
  );
}

export function NodeParams({ children }: { children: React.ReactNode }) {
  return <span className={lbStyles.paramRun}>{children}</span>;
}

/** The TLS ATTRIBUTE badge — it rides the node's name line. The certificate
 *  itself is a parameter and renders through `ListenerCertParam` below. */
export function ListenerTlsMarker({ listener }: { listener: LbListener }) {
  if (!listenerTerminatesTls(listener.protocol)) return null;
  return (
    <AttributeMarker
      label="TLS"
      reason="This listener decrypts TLS traffic at the load balancer."
    />
  );
}

/** The terminating listener's certificate, as one `cert:` parameter. Renders
 *  nothing until the certificate read resolves the ref to a readable secret —
 *  the TLS badge alone already states that the listener terminates. */
export function ListenerCertParam({ listener }: { listener: LbListener }) {
  const { options } = useCertificates("server");
  if (!listenerTerminatesTls(listener.protocol)) return null;

  const cert = listener.defaultCertificateRef
    ? options.find((o) => o.secretRef === listener.defaultCertificateRef && !o.unreadable)
    : undefined;
  if (!cert || !cert.facts) return null;

  const expiryText = certificateExpiryText(cert);
  const certLabel = certificateOptionLabel(cert);

  return (
    <NodeParam label="cert" title={`${certLabel} · ${expiryText}`}>
      {certLabel}
      {" · "}
      <CertificateExpiry option={cert} />
    </NodeParam>
  );
}
