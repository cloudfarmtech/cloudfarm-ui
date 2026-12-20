"use client";

import * as React from "react";

import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { FormDialog } from "@/components/patterns/FormDialog";

import { useKeypairActions } from "@/hooks/use-keypair-actions";
import { useDialogResetKey } from "@/hooks/use-dialog-reset-key";
import { VERBS } from "@/lib/notifications";
import { formatFault, serviceErrorMessage } from "@/lib/openstack/errors";

import { KpGlyph, KP_PATH } from "@/components/icons";
import type { KeypairType } from "./keypair-cells";
import { KEYPAIR_NAME_HINT, importValidity, importErrorField } from "./_lib/keypair-validate";

const TYPE_OPTIONS = [
  { value: "ssh", label: "SSH", icon: <KpGlyph d={KP_PATH.keyLuc} size={15} sw={1.7} /> },
  { value: "x509", label: "X.509", icon: <KpGlyph d={KP_PATH.badgeCheck} size={15} sw={1.7} /> },
];

const NAME_ID = "cf-kp-import-name";
const PUB_ID = "cf-kp-import-pub";

interface ImportKeyPairDialogProps {
  open: boolean;
  onClose: () => void;
  /** Fired on a successful import. */
  onImported?: (name: string, type: KeypairType) => void;
}

/**
 * Import key pair — a `FormDialog`.
 *
 * While the POST is in flight the submit KEEPS its label and shows a spinner
 * in its icon slot (no label swap), every control is disabled and the dialog
 * cannot be dismissed. A rejection Nova attributes to a field renders on that field —
 * 409 name collision → Name, 400 bad key material → Public key — and only a
 * failure no field owns reaches the dialog-level region. The two never appear
 * together, because the router returns exactly one of them.
 */
export function ImportKeyPairDialog(props: ImportKeyPairDialogProps) {
  const resetKey = useDialogResetKey(props.open);
  return <ImportKeyPairDialogBody key={resetKey} {...props} />;
}

function ImportKeyPairDialogBody({ open, onClose, onImported }: ImportKeyPairDialogProps) {
  const { importKey } = useKeypairActions();

  const [name, setName] = React.useState("");
  const [pub, setPub] = React.useState("");
  const [type, setType] = React.useState<KeypairType>("ssh");
  const [error, setError] = React.useState<string | null>(null);
  const [errorField, setErrorField] = React.useState<"name" | "pub" | null>(null);
  const [submitting, setSubmitting] = React.useState(false);

  const { trimmed, courtesy, canSubmit, nameError: nameRule, privateKeyPasted } = importValidity(
    name,
    pub,
  );

  const nameError = (errorField === "name" ? error : null) ?? nameRule ?? null;
  // The private-key guard outranks a stale server fault on this field: it is
  // the reason submit is held, and it must be what the field says.
  const pubError = privateKeyPasted ?? (errorField === "pub" ? error : null);
  // Owned by no field → the dialog-level region, never both.
  const dialogError = errorField === null ? error : null;

  const submit = async () => {
    if (!canSubmit || submitting) return;
    setSubmitting(true);
    setError(null);
    setErrorField(null);
    try {
      await importKey({ name: trimmed, public_key: pub.trim(), type });
      onImported?.(trimmed, type);
      onClose();
    } catch (err) {
      // Nova's message verbatim, routed to the field that owns the rejection.
      const { message, code } = serviceErrorMessage(err);
      setError(formatFault({ message, code }));
      setErrorField(importErrorField(code));
    } finally {
      setSubmitting(false);
    }
  };

  const clearField = (field: "name" | "pub") => {
    if (errorField === field) {
      setError(null);
      setErrorField(null);
    }
  };

  return (
    <FormDialog
      open={open}
      onOpenChange={(o) => {
        if (!o) onClose();
      }}
      onSubmit={() => void submit()}
      verb={VERBS.import}
      resourceType="key-pairs"
      pending={submitting}
      // The dialog closes itself on success; on failure it stays open carrying
      // the rejection.
      keepOpenOnSubmit
      error={dialogError}
      note="Registers a public key you already manage. The private key stays with you and is never uploaded."
      groups={[
        {
          fields: [
            {
              id: NAME_ID,
              label: "Name",
              required: true,
              hint: KEYPAIR_NAME_HINT,
              error: nameError || undefined,
              control: (
                <Input
                  id={NAME_ID}
                  value={name}
                  placeholder="e.g. laptop-2025"
                  disabled={submitting}
                  aria-invalid={!!nameError}
                  aria-describedby={nameError ? `${NAME_ID}-error` : undefined}
                  onChange={(e) => {
                    setName(e.target.value);
                    clearField("name");
                  }}
                />
              ),
            },
            {
              id: PUB_ID,
              label: "Public key",
              required: true,
              // Advisory only — Nova is the authority, so this never blocks
              // submit and never occupies the error slot.
              hint:
                !pubError && courtesy
                  ? "This doesn’t look like an OpenSSH public key or a PEM certificate. Nova will reject it if it isn’t valid."
                  : undefined,
              error: pubError || undefined,
              control: (
                <Textarea
                  id={PUB_ID}
                  rows={5}
                  value={pub}
                  placeholder="ssh-ed25519 AAAA…  or  -----BEGIN CERTIFICATE-----"
                  disabled={submitting}
                  aria-invalid={!!pubError}
                  aria-describedby={pubError ? `${PUB_ID}-error` : undefined}
                  onChange={(e) => {
                    setPub(e.target.value);
                    clearField("pub");
                  }}
                />
              ),
            },
            {
              label: "Type",
              control: (
                <SegmentedControl
                  aria-label="Type"
                  value={type}
                  options={TYPE_OPTIONS}
                  disabled={submitting}
                  onChange={(v) => setType(v as KeypairType)}
                />
              ),
            },
          ],
        },
      ]}
      submit={{
        disabled: !canSubmit,
        // The reason names what is actually holding submit, so the pasted-private-key
        // block never presents as the generic "fill the form in" nudge.
        disabledReason: nameRule ?? privateKeyPasted ?? "Enter a name and paste a public key",
      }}
    />
  );
}
