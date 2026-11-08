"use client";

/**
 * AddAllowedPairDialog — adds one allowed address pair to a port (an IP + an
 * optional MAC). Mirrors AddInterfaceDialog's structure (a FormDialog); the
 * submit hands a validated row to the caller's tracked mutation, which PUTs the
 * full `allowed_address_pairs` array.
 *
 * An allowed address pair only makes sense while port security is ON — the
 * caller gates the "Add" affordance on `port_security_enabled` upstream, so this
 * dialog assumes it. Validation is the shared `validateAddressPair` (never inline).
 */

import * as React from "react";

import { Input } from "@/components/ui/input";
import { FormDialog } from "@/components/patterns/FormDialog";
import { VERBS } from "@/lib/notifications";
import { validateAddressPair } from "@/app/[type]/new/_lib/port-create-validate";
import type { AddressPairInput } from "@/hooks/use-port-detail-actions";
import { useDialogResetKey } from "@/hooks/use-dialog-reset-key";

type Props = {
  open: boolean;
  onClose: () => void;
  onSubmit: (row: AddressPairInput) => void;
};

export function AddAllowedPairDialog(props: Props) {
  // The body below is remounted fresh on every open (see the hook doc) instead
  // of an effect clearing `ip`/`mac` after the fact — no stale-value frame.
  const resetKey = useDialogResetKey(props.open);
  return <AddAllowedPairDialogBody key={resetKey} {...props} />;
}

function AddAllowedPairDialogBody({ open, onClose, onSubmit }: Props) {
  const [ip, setIp] = React.useState("");
  const [mac, setMac] = React.useState("");
  const fid = React.useId();

  const v = validateAddressPair({ ip, mac });
  const ipTouched = ip.trim() !== "";
  const macTouched = mac.trim() !== "";
  // Surface the reason on the field it belongs to (IP validated first).
  const ipError = ipTouched && v.invalid && v.reason.includes("IP") ? v.reason : undefined;
  const macError = macTouched && v.invalid && v.reason.includes("MAC") ? v.reason : undefined;

  return (
    <FormDialog
      open={open}
      onOpenChange={(o) => { if (!o) onClose(); }}
      verb={VERBS.add}
      resourceType="address pair"
      size="narrow"
      submit={{ disabled: v.invalid }}
      onSubmit={() => onSubmit({ ip, mac })}
      groups={[
        {
          fields: [
            {
              id: `${fid}-ip`,
              label: "IP address",
              required: true,
              error: ipError,
              control: (
                <Input
                  id={`${fid}-ip`}
                  mono
                  value={ip}
                  placeholder="10.0.0.99 or 10.0.0.0/24"
                  aria-invalid={ipError ? true : undefined}
                  onChange={(e) => setIp(e.target.value)}
                />
              ),
            },
            {
              id: `${fid}-mac`,
              label: "MAC address",
              error: macError,
              control: (
                <Input
                  id={`${fid}-mac`}
                  mono
                  value={mac}
                  placeholder="Optional — defaults to the port MAC"
                  aria-invalid={macError ? true : undefined}
                  onChange={(e) => setMac(e.target.value)}
                />
              ),
            },
          ],
        },
      ]}
    />
  );
}
