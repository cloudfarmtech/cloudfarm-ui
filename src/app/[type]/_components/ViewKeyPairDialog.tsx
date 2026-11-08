"use client";

import * as React from "react";

import { KeyPairIcon } from "@/components/icons";
import { ViewDialog, type ViewDialogRow } from "@/components/patterns/ViewDialog";

import type { KeypairRow } from "./keypair-config";

interface ViewKeyPairDialogProps {
  open: boolean;
  onClose: () => void;
  keypair: KeypairRow | null;
  /** Admin/all-users context — surfaces the read-only User ID row. */
  admin?: boolean;
}

/** The `type` Nova returns is coarse (`ssh` | `x509`); an SSH public key's own
 *  first token is its real algorithm (`ssh-ed25519`, `ssh-rsa`, …) — already
 *  present in `public_key`, not derived or guessed. */
function algorithm(r: KeypairRow): string {
  if (r.type === "x509") return "x509";
  return r.pub.trim().split(/\s+/)[0] || "ssh";
}

// The "detail" surface — there is no detail page for key pairs, so this
// dialog IS the detail surface and takes the wide size. Read-only,
// never shows a private key, no edit affordance (the resource is immutable).
//
// The public key/certificate, fingerprint and (admin) user id are long,
// machine-facing values a reader wants to copy rather than read — they sit
// behind the Details disclosure, middle-clipped on one line instead of
// wrapping across several.
export function ViewKeyPairDialog({ open, onClose, keypair, admin = false }: ViewKeyPairDialogProps) {
  const r = keypair;
  const pubLabel = r?.type === "x509" ? "Certificate" : "Public key";

  const rows: ViewDialogRow[] = r
    ? [
        { label: "Type", value: algorithm(r), type: "mono" },
        { label: "Created", value: r.createdAt, type: "datetime" },
      ]
    : [];

  const technical: ViewDialogRow[] = r
    ? [
        { label: "Fingerprint", value: r.fp, type: "mono", copyable: true, clip: "middle", copyLabel: "Copy fingerprint" },
        { label: pubLabel, value: r.pub, type: "mono", copyable: true, clip: "middle", copyLabel: `Copy ${pubLabel.toLowerCase()}` },
        ...(admin
          ? [{ label: "User ID", value: r.user, type: "mono" as const, copyable: true, clip: "middle" as const, copyLabel: "Copy user ID" }]
          : []),
      ]
    : [];

  return (
    <ViewDialog
      open={open}
      onOpenChange={(o) => { if (!o) onClose(); }}
      resourceType="key-pairs"
      subject={r ? (r.name || r.id) : undefined}
      icon={<KeyPairIcon size={20} strokeWidth={1.6} aria-hidden="true" />}
      size="wide"
      rows={rows}
      technical={technical}
    />
  );
}
