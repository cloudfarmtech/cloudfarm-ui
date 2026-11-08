"use client";

/**
 * AddFixedIpDialog — adds one fixed IP to a port (a subnet + an optional
 * specific address). Mirrors AddInterfaceDialog's structure (a FormDialog with a
 * subnet picker); the submit hands a validated row to the caller's tracked
 * mutation, which PUTs the full `fixed_ips` array. Subnet options are the port's
 * network subnets, already read by the detail hook (no refetch).
 *
 * A specific IP is optional — leave it blank to let Neutron auto-assign from the
 * chosen subnet. Validation is the shared `validateFixedIpRow` (never inline).
 */

import * as React from "react";

import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { FormDialog } from "@/components/patterns/FormDialog";
import { VERBS } from "@/lib/notifications";
import { validateFixedIpRow } from "@/app/[type]/new/_lib/port-create-validate";
import type { PortSubnetOption } from "@/hooks/use-port-detail";
import type { FixedIpInput } from "@/hooks/use-port-detail-actions";
import { useDialogResetKey } from "@/hooks/use-dialog-reset-key";

type Props = {
  open: boolean;
  onClose: () => void;
  subnets: PortSubnetOption[];
  onSubmit: (row: FixedIpInput) => void;
};

export function AddFixedIpDialog(props: Props) {
  const resetKey = useDialogResetKey(props.open);
  return <AddFixedIpDialogBody key={resetKey} {...props} />;
}

function AddFixedIpDialogBody({ open, onClose, subnets, onSubmit }: Props) {
  const [subnetId, setSubnetId] = React.useState("");
  const [ip, setIp] = React.useState("");
  const fid = React.useId();

  const v = validateFixedIpRow({ subnetId, ip });
  const ipTouched = ip.trim() !== "";
  const ipError = ipTouched && v.invalid ? v.reason : undefined;

  return (
    <FormDialog
      open={open}
      onOpenChange={(o) => { if (!o) onClose(); }}
      verb={VERBS.add}
      resourceType="Fixed IP"
      size="standard"
      submit={{ disabled: v.invalid }}
      onSubmit={() => onSubmit({ subnetId, ip })}
      groups={[
        {
          fields: [
            {
              id: `${fid}-subnet`,
              label: "Subnet",
              control: (
                <Select id={`${fid}-subnet`} value={subnetId} onChange={(e) => setSubnetId(e.target.value)}>
                  <option value="">Any available subnet…</option>
                  {subnets.map((s) => (
                    <option key={s.id} value={s.id}>{s.name} · {s.cidr}</option>
                  ))}
                </Select>
              ),
            },
            {
              id: `${fid}-ip`,
              label: "IP address",
              error: ipError,
              control: (
                <Input
                  id={`${fid}-ip`}
                  mono
                  value={ip}
                  placeholder="Leave blank to auto-assign"
                  aria-invalid={ipError ? true : undefined}
                  onChange={(e) => setIp(e.target.value)}
                />
              ),
            },
          ],
        },
      ]}
    />
  );
}
