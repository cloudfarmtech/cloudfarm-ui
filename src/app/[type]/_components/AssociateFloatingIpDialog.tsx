"use client";

import * as React from "react";

import { Select } from "@/components/ui/select";
import { RadioGroup } from "@/components/ui/radio-group";
import { SegmentedControl, type SegmentedOption } from "@/components/ui/segmented-control";
import { PortIcon, VmIcon } from "@/components/icons";
import { ValueAddress } from "@/components/patterns/ValueCell";
import { FormDialog } from "@/components/patterns/FormDialog";
import { VERBS } from "@/lib/notifications";
import { useDialogResetKey } from "@/hooks/use-dialog-reset-key";

import {
  associateReady,
  requiresFixedIpChoice,
  resolveAssociateFixedIp,
} from "./_lib/fip-logic";
import styles from "./floating-ip-dialogs.module.css";

/** An associable target (instance or port). `fixedIps` drives the conditional
 *  Fixed IP picker: shown only when the chosen target has more than one.
 *  `takenFixedIps` is the subset already bound to another floating IP — the
 *  Fixed IP picker disables those options. It is never all of `fixedIps`:
 *  `buildAssociableTargets` drops a target whose every fixed IP is taken, so
 *  such a target never reaches this dialog. */
export interface AssociableTarget {
  value: string;
  label: string;
  fixedIps: string[];
  takenFixedIps: string[];
}

export interface AssociateValues {
  mode: "instance" | "port";
  target: string;
  /** The chosen fixed IP — only set when the target has >1 fixed IP. */
  fixedIp: string;
}

interface AssociateFloatingIpDialogProps {
  open: boolean;
  onClose: () => void;
  /** The floating IP being attached. `ip` "new" marks a just-allocated address. */
  fipAddress: string | null;
  /** Associable instances. The caller drops only targets with no free fixed IP;
   *  a target holding a floating IP on some other fixed IP is still listed. */
  instances: AssociableTarget[];
  /** Associable ports (router interfaces / VIPs), filtered as `instances` are. */
  ports: AssociableTarget[];
  /** Verbatim Neutron 400/404 surfaced on submit failure. The caller sets this from
   *  the PUT response; null hides the inline error region. */
  submitError?: string | null;
  /** Fired with the associate payload; the caller issues
   *  `PUT /v2.0/floatingips/{id}` with `{ port_id, fixed_ip_address? }`. */
  onAssociate?: (values: AssociateValues) => void;
}

/* One glyph per concept, system-wide: the instance and port options draw the same
   icons the Instances and Ports resources draw everywhere else. */
const MODE_OPTIONS: SegmentedOption[] = [
  { value: "instance", label: "Instance", icon: <VmIcon size={15} strokeWidth={1.7} /> },
  { value: "port", label: "Port", icon: <PortIcon size={15} strokeWidth={1.7} /> },
];

/**
 * Associate Floating IP — FormDialog · `standard` (520). Instance | Port mode toggle;
 * the target select omits targets with no free fixed IP; a conditional Fixed IP
 * select appears ONLY when the chosen target has more than one fixed IP
 * (Neutron requires `fixed_ip_address` to disambiguate). An inline error region
 * surfaces Neutron 400/404 verbatim on submit failure.
 *
 * Associate must NOT close on submit: `submitError` is async (the PUT hasn't
 * resolved yet) and, on failure, the dialog must stay open with the verbatim
 * Neutron message so the operator can retry. FormDialog's `keepOpenOnSubmit` opts out of its
 * optimistic auto-close so this dialog controls closing itself: `onClose()`
 * fires only from a real close request (Cancel / X / Escape / backdrop); the
 * caller flips `open` false once the associate mutation resolves successfully.
 */
export function AssociateFloatingIpDialog(props: AssociateFloatingIpDialogProps) {
  const resetKey = useDialogResetKey(props.open);
  return <AssociateFloatingIpDialogBody key={resetKey} {...props} />;
}

function AssociateFloatingIpDialogBody({
  open,
  onClose,
  fipAddress,
  instances,
  ports,
  submitError,
  onAssociate,
}: AssociateFloatingIpDialogProps) {
  const [mode, setMode] = React.useState<"instance" | "port">("instance");
  const [target, setTarget] = React.useState("");
  const [fixedIp, setFixedIp] = React.useState("");

  const list = mode === "instance" ? instances : ports;
  const chosen = list.find((x) => x.value === target);
  const chosenFixedIps = chosen?.fixedIps ?? [];
  const chosenTakenFixedIps = chosen?.takenFixedIps ?? [];
  const multiFixed = !!chosen && requiresFixedIpChoice(chosenFixedIps);
  const ready = associateReady(target, chosenFixedIps, fixedIp, chosenTakenFixedIps);

  // A just-allocated address has no value to show yet ("new"), so the row
  // names what is being attached instead — and stays out of the mono face,
  // which is for addresses, not prose.
  const isAllocated = Boolean(fipAddress && fipAddress !== "new");
  const addressLabel = isAllocated ? (fipAddress as string) : "new address";

  return (
    <FormDialog
      open={open}
      onOpenChange={(o) => { if (!o) onClose(); }}
      verb={VERBS.associate}
      resourceType="floating-ips"
      size="standard"
      submit={{ disabled: !ready }}
      keepOpenOnSubmit
      error={submitError}
      note={
        multiFixed
          ? "This port has more than one fixed IP. Pick which one the floating IP maps to."
          : "Targets with no free fixed IP are excluded."
      }
      onSubmit={() => {
        // For a single-fixed-IP target, auto-fill the fixed IP (hidden field).
        const resolvedFixedIp = resolveAssociateFixedIp(chosenFixedIps, fixedIp, chosenTakenFixedIps);
        onAssociate?.({ mode, target, fixedIp: resolvedFixedIp });
      }}
      groups={[
        {
          fields: [
            // The floating IP being attached reads as the form's first FIELD,
            // labelled like every other one, rather than as an identity card
            // above them: the dialog is one short column of rows, and a card
            // for a single value would make the IP look like a different kind
            // of thing from the target it is about to be bound to. `locked` is
            // the FormDialog's own contract for a value shown on this surface
            // that cannot be changed here.
            {
              id: "cf-fip-address",
              label: "IP Address",
              locked: true,
              // The address itself goes through `ValueAddress` rather than as
              // a bare string so it stays copyable: an operator pasting a
              // floating IP somewhere else is the reason every address in the
              // console carries a copy control. No `mono`: `ValueAddress`
              // brings its own face.
              value: isAllocated ? <ValueAddress value={fipAddress} /> : addressLabel,
            },
            {
              label: "Attach by",
              control: (
                <SegmentedControl
                  aria-label="Attach by"
                  value={mode}
                  options={MODE_OPTIONS}
                  onChange={(v) => { setMode(v as "instance" | "port"); setTarget(""); setFixedIp(""); }}
                />
              ),
            },
            {
              id: "cf-fip-target",
              label: mode === "instance" ? "Instance" : "Port",
              required: true,
              control: (
                <Select
                  id="cf-fip-target"
                  value={target}
                  onChange={(e) => { setTarget(e.target.value); setFixedIp(""); }}
                >
                  <option value="">
                    {mode === "instance" ? "Choose an instance…" : "Choose a port…"}
                  </option>
                  {list.map((o) => (
                    <option key={o.value} value={o.value}>{o.label}</option>
                  ))}
                </Select>
              ),
            },
          ],
        },
        {
          // Conditional reveal — Neutron needs `fixed_ip_address` only when the
          // chosen target carries more than one.
          hidden: !multiFixed,
          fields: [
            {
              label: "Fixed IP",
              required: true,
              control: (
                <RadioGroup
                  aria-label="Fixed IP"
                  value={fixedIp}
                  onChange={setFixedIp}
                  options={chosenFixedIps.map((ip) => {
                    const taken = chosenTakenFixedIps.includes(ip);
                    return {
                      value: ip,
                      label: <span className={styles.fixedIpValue}>{ip}</span>,
                      hint: taken ? "Already has a floating IP." : undefined,
                      disabled: taken,
                    };
                  })}
                />
              ),
            },
          ],
        },
      ]}
    />
  );
}
