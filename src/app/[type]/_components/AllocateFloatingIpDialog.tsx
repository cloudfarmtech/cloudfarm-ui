"use client";

import * as React from "react";

import { Select } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { GlobeIcon } from "@/components/icons";
import { FormDialog } from "@/components/patterns/FormDialog";
import { VERBS } from "@/lib/notifications";
import { useDialogResetKey } from "@/hooks/use-dialog-reset-key";
import { astralCharError, maxLengthError } from "@/lib/validation/field-rules";

import styles from "./floating-ip-dialogs.module.css";

/** Neutron's `floatingips.description` column. */
const DESCRIPTION_MAX = 255;

export interface AllocateValues {
  externalNetwork: string;
  description: string;
}

interface AllocateFloatingIpDialogProps {
  open: boolean;
  onClose: () => void;
  /** External networks (`router:external=true`) to pick the pool from. When
   *  exactly one exists the field collapses to read-only. The caller fills this from
   *  `GET /v2.0/networks?router:external=true`. */
  externalNetworks: string[];
  /** Fired with the allocate payload; the caller issues `POST /v2.0/floatingips`. */
  onAllocate?: (values: AllocateValues) => void;
}

/**
 * Allocate Floating IP — FormDialog · `standard` (520). External network (required) +
 * Description (optional). Single-external-network collapse: when exactly one
 * external network exists the field is read-only. Specific-IP / subnet / QoS /
 * associate-now are NOT exposed here. The success "Associate now" deep-link is
 * wired by the parent.
 */
export function AllocateFloatingIpDialog(props: AllocateFloatingIpDialogProps) {
  const resetKey = useDialogResetKey(props.open);
  return <AllocateFloatingIpDialogBody key={resetKey} {...props} />;
}

function AllocateFloatingIpDialogBody({
  open,
  onClose,
  externalNetworks,
  onAllocate,
}: AllocateFloatingIpDialogProps) {
  const single = externalNetworks.length === 1;
  // Never silently preselect the first external network — the operator must
  // choose one explicitly when more than one pool exists. The single-network case
  // stays collapsed to a read-only display below. This only reads `externalNetworks`
  // at mount (a fresh mount per open), so the seed is read once.
  const [externalNetwork, setExternalNetwork] = React.useState(single ? externalNetworks[0] ?? "" : "");
  const [description, setDescription] = React.useState("");

  const value = single ? externalNetworks[0] : externalNetwork;
  // The same length + character rules every other Neutron description carries:
  // an emoji here reaches Neutron and comes back a 500 from a utf8mb3 column.
  const descError =
    maxLengthError(description, DESCRIPTION_MAX, "Description") ??
    astralCharError(description, "Description");
  const canSubmit = !!value && !descError;
  const blockedReason = canSubmit
    ? undefined
    : (!value ? "Select an external network" : descError);

  return (
    <FormDialog
      open={open}
      onOpenChange={(o) => { if (!o) onClose(); }}
      verb={VERBS.allocate}
      resourceType="floating-ips"
      size="standard"
      submit={{ disabled: !canSubmit, disabledReason: blockedReason }}
      onSubmit={() => onAllocate?.({ externalNetwork: value, description })}
      groups={[
        {
          fields: [
            {
              id: "cf-fip-extnet",
              label: "External network",
              required: true,
              control: single ? (
                <div className={styles.readonlyField}>
                  <GlobeIcon size={15} strokeWidth={1.6} />
                  <span className={styles.readonlyMono}>{externalNetworks[0]}</span>
                  <span className={styles.readonlyNote}>only pool</span>
                </div>
              ) : (
                <Select
                  id="cf-fip-extnet"
                  value={externalNetwork}
                  onChange={(e) => setExternalNetwork(e.target.value)}
                >
                  <option value="">Select an external network…</option>
                  {externalNetworks.map((n) => (
                    <option key={n} value={n}>{n}</option>
                  ))}
                </Select>
              ),
            },
            {
              id: "cf-fip-desc",
              label: "Description",
              error: descError,
              control: (
                <Textarea
                  id="cf-fip-desc"
                  rows={3}
                  value={description}
                  aria-invalid={!!descError || undefined}
                  aria-describedby={descError ? "cf-fip-desc-error" : undefined}
                  onChange={(e) => setDescription(e.target.value)}
                />
              ),
            },
          ],
        },
      ]}
    />
  );
}
