"use client";

import * as React from "react";

import { Select } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { FormDialog, type FormDialogField } from "@/components/patterns/FormDialog";
import { ValueAddress } from "@/components/patterns/ValueCell";
import { VERBS } from "@/lib/notifications";

import type { FloatingIpRow } from "./floating-ip-config";

export interface EditValues {
  description: string;
  /** Empty string clears the policy (`qos_policy_id: null`). */
  qos: string;
}

interface EditFloatingIpDialogProps {
  open: boolean;
  onClose: () => void;
  fip: Pick<FloatingIpRow, "id" | "ip" | "description" | "qos"> | null;
  /** QoS policy names, from `GET /v2.0/qos/policies`. */
  qosPolicies: string[];
  /** When the `qos-fip` extension is absent, the QoS field is hidden entirely
   *  (never a disabled control). */
  qosExt: boolean;
  /** Fired with the edit payload, sent to `PUT /v2.0/floatingips/{id}`. */
  onSave?: (values: EditValues) => void;
}

/**
 * Edit Floating IP — FormDialog · `standard` (520). Description + clearable QoS Policy only
 * (the QoS field is hidden entirely when the `qos-fip` extension is absent).
 * Association concerns live in Associate / Disassociate, never here. Immutable
 * fields (address, external network, status, router, timestamps) are not shown.
 */
export function EditFloatingIpDialog({ open, onClose, fip, qosPolicies, qosExt, onSave }: EditFloatingIpDialogProps) {
  const [description, setDescription] = React.useState("");
  const [qos, setQos] = React.useState("");

  React.useEffect(() => {
    if (!open) return;
    setDescription(fip?.description ?? "");
    setQos(fip?.qos ?? "");
  }, [open, fip]);

  const qosField: FormDialogField = {
    id: "cf-fip-edit-qos",
    label: "QoS policy",
    control: (
      <Select id="cf-fip-edit-qos" value={qos} onChange={(e) => setQos(e.target.value)}>
        <option value="">No QoS policy</option>
        {qosPolicies.map((p) => (
          <option key={p} value={p}>{p}</option>
        ))}
      </Select>
    ),
  };

  return (
    <FormDialog
      open={open}
      onOpenChange={(o) => { if (!o) onClose(); }}
      verb={VERBS.edit}
      resourceType="floating-ips"
      size="standard"
      groups={[
        {
          fields: [
            {
              // The address the edit is about — the value itself and its copy
              // affordance, nothing else.
              //
              // It is not a readonly identity CARD (icon + address in its own
              // panel). A card announces the resource a form is about to act
              // on, and it would out-measure what it carries here: one short
              // address, above two fields, in a dialog whose title already says
              // Floating IP. The sibling Associate dialog shows its address as
              // a row the same way.
              //
              // Labelled "IP", the same way Description and QoS policy are:
              // every other row in this dialog names itself, and an unlabelled
              // one would read as a stray value floating above the form rather
              // than as part of it.
              //
              // No `id`, deliberately — unlike its siblings this row holds no
              // labelable control (`ValueAddress` is a span plus a copy
              // button), so an `htmlFor` here would point at nothing. The
              // label renders as the row's name and nothing dangles.
              //
              // Copy stays, because every address in this console is copyable
              // and an operator reading this dialog may want to paste it.
              hidden: !fip,
              label: "IP",
              control: <ValueAddress value={fip?.ip} copyLabel="Copy floating IP" />,
            },
            {
              id: "cf-fip-edit-desc",
              label: "Description",
              control: (
                <Textarea
                  id="cf-fip-edit-desc"
                  rows={3}
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                />
              ),
            },
            ...(qosExt ? [qosField] : []),
          ],
        },
      ]}
      secondary={
        qosExt && qos ? { label: "Clear policy", onClick: () => setQos("") } : undefined
      }
      onSubmit={() => onSave?.({ description, qos })}
    />
  );
}
