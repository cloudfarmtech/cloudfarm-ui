"use client";

import * as React from "react";

import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { FormDialog, type FormDialogField } from "@/components/patterns/FormDialog";
import { VERBS } from "@/lib/notifications";
import { useDialogResetKey } from "@/hooks/use-dialog-reset-key";
import { ADD_RULE_FALLBACK } from "@/hooks/use-security-group-detail-actions";

import {
  type AddRuleDraft,
  type AddRuleOutcome,
  hasErrors,
  ICMP_PROTOCOLS,
  initialDraft,
  PORT_PROTOCOLS,
  RULE_PRESETS,
  validateAddRule,
} from "./add-rule-validate";
import styles from "./security-groups-detail.module.css";

const PROTOCOL_OPTIONS: Array<[string, string]> = [
  ["tcp", "TCP"],
  ["udp", "UDP"],
  ["icmp", "ICMP"],
  ["icmpv6", "ICMPv6"],
  ["sctp", "SCTP"],
  ["custom", "Custom protocol number"],
  ["any", "Any protocol"],
];

const REMOTE_OPTIONS: Array<[AddRuleDraft["remoteKind"], string]> = [
  ["cidr", "CIDR"],
  ["group", "Security group"],
  ["any", "Any"],
];

/** A peer security group for the Remote → Security group picker (value = id). */
export interface PeerGroupOption {
  id: string;
  name: string;
}

interface AddRuleDialogProps {
  open: boolean;
  onClose: () => void;
  /** Peer security groups for the Remote → Security group picker (value = id). */
  peerGroups: PeerGroupOption[];
  /**
   * Submit — the validated draft is handed to the caller's tracked
   * mutation, which resolves with what actually happened. A Port-range field
   * naming several groups ("80,443") fans out into N rule POSTs inside that
   * mutation. The dialog stays open on a rejection so the operator keeps the
   * form they filled in.
   *
   * Required, not optional: `handleSubmit` awaits this and disables Cancel and
   * dismissal while pending (`DialogShell`), so a call site that wired no
   * submit at all would render an Add button that locks the dialog and then
   * does nothing.
   */
  onSubmit: (draft: AddRuleDraft) => Promise<AddRuleOutcome>;
}

/** The all-sources CIDR for each family — the value the dialog defaults to. */
const DEFAULT_CIDR: Record<AddRuleDraft["ethertype"], string> = {
  IPv4: "0.0.0.0/0",
  IPv6: "::/0",
};

/**
 * A worked CIDR example for the ether type currently selected, shown as a
 * static hint ABOVE the mistake rather than only inside an error message —
 * the CIDR field is the one input whose emptiness would silently widen a
 * rule to the whole internet, so the well-formed shape is visible before the
 * operator gets it wrong, not just after.
 */
const CIDR_EXAMPLE: Record<AddRuleDraft["ethertype"], string> = {
  IPv4: "e.g. 10.0.0.0/24",
  IPv6: "e.g. 2001:db8::/32",
};

/**
 * The CIDR to show after an Ether type change. A field still holding the other
 * family's default (or nothing) follows the new family; anything the operator
 * typed is theirs and is never overwritten — the family-mismatch error catches
 * that case instead.
 */
function cidrForEther(current: string, next: AddRuleDraft["ethertype"]): string {
  const cur = current.trim();
  const isDefault = cur === "" || cur === DEFAULT_CIDR.IPv4 || cur === DEFAULT_CIDR.IPv6;
  return isDefault ? DEFAULT_CIDR[next] : current;
}

/**
 * Add rule — the canonical FormDialog (wide). A Preset picker (All Proto / All TCP / All UDP /
 * ICMP / Web / SSH / Custom) prefills Protocol + Port range and resets the ICMP type/code it
 * governs; editing any field below switches the Preset back to Custom. Protocol and Port range are
 * always editable. The Port range accepts a single port, a comma list, or a range, and is disabled
 * (—) for ICMP and "Any". Client-side validation enforces the combinations Neutron rejects with
 * 400 BEFORE submit. A rejection from the submit (a duplicate, an invalid CIDR, ...) keeps the
 * dialog open with every field intact and shows the verbatim fault; the dialog closes only once
 * the rule actually lands.
 */
export function AddRuleDialog(props: AddRuleDialogProps) {
  const resetKey = useDialogResetKey(props.open);
  return <AddRuleDialogBody key={resetKey} {...props} />;
}

function AddRuleDialogBody({ open, onClose, peerGroups, onSubmit }: AddRuleDialogProps) {
  const [v, setV] = React.useState<AddRuleDraft>(initialDraft);
  const fid = React.useId();

  const setRule = (patch: Partial<AddRuleDraft>) => setV((cur) => ({ ...cur, ...patch }));
  // Editing any rule field flips the Preset back to Custom (it was only a prefill).
  const setRuleCustom = (patch: Partial<AddRuleDraft>) => setV((cur) => ({ ...cur, preset: "custom", ...patch }));

  const showPorts = PORT_PROTOCOLS.has(v.protocol);
  const showIcmp = ICMP_PROTOCOLS.has(v.protocol);
  const errs = validateAddRule(v);
  const invalid = hasErrors(errs);

  const [pending, setPending] = React.useState(false);
  const [submitError, setSubmitError] = React.useState<string | null>(null);

  const handleSubmit = async () => {
    if (pending) return;
    setPending(true);
    setSubmitError(null);
    try {
      const outcome = await onSubmit(v);
      setPending(false);
      // `partial` closes: some rules landed, so re-submitting this form would
      // 409 on them — the toast already names what did and did not land.
      if (outcome.status === "error") setSubmitError(outcome.message);
      else onClose();
    } catch {
      // `onSubmit` is documented never to throw (it resolves an outcome
      // instead), but `DialogShell` disables Cancel and dismissal while
      // `pending` is true — a rejection here with no catch would leave the
      // dialog undismissable. Structural backstop, not an expected path.
      setPending(false);
      setSubmitError(ADD_RULE_FALLBACK);
    }
  };

  // A preset sets Protocol + Port range and resets the ICMP pair it governs, so
  // choosing "ICMP" always means all ICMP rather than whatever type/code the
  // form last held.
  const onPickPreset = (key: string) => {
    const ps = RULE_PRESETS.find((p) => p.key === key);
    if (key !== "custom" && ps) {
      setRule({
        preset: key,
        protocol: ps.proto ?? v.protocol,
        portRange: ps.ports,
        icmpType: "",
        icmpCode: "",
      });
    } else {
      setRule({ preset: key });
    }
  };

  /* -------------------------------- remote -------------------------------- */
  // Remote → CIDR reveals a CIDR field, Remote → Security group a peer picker,
  // Remote → Any neither.
  const remoteDetail: FormDialogField[] = [];
  if (v.remoteKind === "cidr") {
    remoteDetail.push({
      id: `${fid}-cidr`,
      label: "CIDR",
      error: errs.cidr,
      hint: CIDR_EXAMPLE[v.ethertype],
      control: (
        <Input
          id={`${fid}-cidr`}
          mono
          value={v.cidr}
          placeholder={DEFAULT_CIDR[v.ethertype]}
          aria-invalid={!!errs.cidr || undefined}
          onChange={(e) => setRuleCustom({ cidr: e.target.value })}
        />
      ),
    });
  } else if (v.remoteKind === "group") {
    remoteDetail.push({
      id: `${fid}-peer`,
      label: "Security group",
      control: (
        <Select id={`${fid}-peer`} value={v.peerGroup} onChange={(e) => setRuleCustom({ peerGroup: e.target.value })}>
          <option value="self">This group (self)</option>
          {peerGroups.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
        </Select>
      ),
    });
  }

  return (
    <FormDialog
      open={open}
      onOpenChange={(o) => { if (!o) onClose(); }}
      verb={VERBS.add}
      resourceType="Rule"
      submit={{ disabled: invalid }}
      keepOpenOnSubmit
      pending={pending}
      error={submitError}
      onSubmit={() => void handleSubmit()}
      groups={[
        {
          fields: [
            {
              id: `${fid}-preset`,
              label: "Preset",
              hint: "Sets Protocol and Port range. Everything else stays as you left it.",
              control: (
                <Select id={`${fid}-preset`} value={v.preset} onChange={(e) => onPickPreset(e.target.value)}>
                  {RULE_PRESETS.map((ps) => <option key={ps.key} value={ps.key}>{ps.label}</option>)}
                </Select>
              ),
            },
          ],
        },
        {
          columns: 3,
          fields: [
            {
              id: `${fid}-ether`,
              label: "Ether type",
              required: true,
              control: (
                <Select
                  id={`${fid}-ether`}
                  value={v.ethertype}
                  onChange={(e) => {
                    const next = e.target.value as AddRuleDraft["ethertype"];
                    setRuleCustom({ ethertype: next, cidr: cidrForEther(v.cidr, next) });
                  }}
                >
                  <option value="IPv4">IPv4</option>
                  <option value="IPv6">IPv6</option>
                </Select>
              ),
            },
            {
              id: `${fid}-dir`,
              label: "Direction",
              required: true,
              control: (
                <Select id={`${fid}-dir`} value={v.direction} onChange={(e) => setRuleCustom({ direction: e.target.value as AddRuleDraft["direction"] })}>
                  <option value="ingress">Ingress</option>
                  <option value="egress">Egress</option>
                </Select>
              ),
            },
            {
              id: `${fid}-proto`,
              label: "Protocol",
              required: true,
              control: (
                <Select id={`${fid}-proto`} value={v.protocol} onChange={(e) => setRuleCustom({ protocol: e.target.value })}>
                  {PROTOCOL_OPTIONS.map(([val, lab]) => <option key={val} value={val}>{lab}</option>)}
                </Select>
              ),
            },
            {
              id: `${fid}-ports`,
              label: "Port range",
              error: errs.portRange,
              control: showPorts ? (
                <Input
                  id={`${fid}-ports`}
                  mono
                  value={v.portRange}
                  placeholder="Any"
                  aria-invalid={!!errs.portRange || undefined}
                  onChange={(e) => setRuleCustom({ portRange: e.target.value })}
                />
              ) : (
                <Input id={`${fid}-ports`} mono className={styles.arPortDisabled} value="—" readOnly disabled aria-label="Port range — not applicable" />
              ),
            },
            {
              id: `${fid}-remote`,
              label: "Remote",
              required: true,
              control: (
                <Select id={`${fid}-remote`} value={v.remoteKind} onChange={(e) => setRuleCustom({ remoteKind: e.target.value as AddRuleDraft["remoteKind"] })}>
                  {REMOTE_OPTIONS.map(([val, lab]) => <option key={val} value={val}>{lab}</option>)}
                </Select>
              ),
            },
            ...remoteDetail,
          ],
        },
        {
          hidden: v.protocol !== "custom",
          fields: [
            {
              id: `${fid}-cproto`,
              label: "Protocol number",
              required: true,
              error: errs.customProto,
              control: (
                <Input
                  id={`${fid}-cproto`}
                  inputMode="numeric"
                  mono
                  value={v.customProto}
                  placeholder="0–255"
                  aria-invalid={!!errs.customProto || undefined}
                  onChange={(e) => setRuleCustom({ customProto: e.target.value })}
                />
              ),
            },
          ],
        },
        {
          hidden: !showIcmp,
          columns: 2,
          fields: [
            {
              id: `${fid}-itype`,
              label: "ICMP type",
              control: <Input id={`${fid}-itype`} inputMode="numeric" mono value={v.icmpType} placeholder="Any" onChange={(e) => setRuleCustom({ icmpType: e.target.value })} />,
            },
            {
              id: `${fid}-icode`,
              label: "ICMP code",
              control: <Input id={`${fid}-icode`} inputMode="numeric" mono value={v.icmpCode} placeholder="Any" onChange={(e) => setRuleCustom({ icmpCode: e.target.value })} />,
            },
          ],
        },
        {
          fields: [
            {
              id: `${fid}-desc`,
              label: "Description",
              error: errs.desc,
              control: (
                <Textarea
                  id={`${fid}-desc`}
                  rows={2}
                  value={v.desc}
                  placeholder="What this rule is for (optional)"
                  aria-invalid={!!errs.desc || undefined}
                  onChange={(e) => setRule({ desc: e.target.value })}
                />
              ),
            },
          ],
        },
      ]}
    />
  );
}
