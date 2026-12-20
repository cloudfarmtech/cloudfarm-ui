"use client";

import * as React from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { SegmentedControl } from "@/components/ui/segmented-control";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

import { useKeypairActions } from "@/hooks/use-keypair-actions";
import { useDialogResetKey } from "@/hooks/use-dialog-reset-key";
import { saveTextFile } from "@/lib/download";
import { formatServiceError } from "@/lib/openstack/errors";

import { KpGlyph, KP_PATH } from "@/components/icons";
import { SecretReveal } from "@/components/patterns/SecretReveal";
import { FormField } from "@/components/patterns/FormField";
import { DialogSpinner } from "@/components/patterns/DialogShell";
import { useBlockedReason } from "@/components/patterns/blocked-reason";
import { typeLabel, type KeypairType } from "./keypair-cells";
import { KEYPAIR_NAME_HINT, nameValidity, pemFileName } from "./_lib/keypair-validate";
import styles from "./keypair.module.css";

const TYPE_OPTIONS = [
  { value: "ssh", label: "SSH", icon: <KpGlyph d={KP_PATH.keyLuc} size={15} sw={1.7} /> },
  { value: "x509", label: "X.509", icon: <KpGlyph d={KP_PATH.badgeCheck} size={15} sw={1.7} /> },
];

interface CreateKeyPairDialogProps {
  open: boolean;
  onClose: () => void;
  /** Fired when the reveal is acknowledged and closed (Done). */
  onCreated?: (name: string, type: KeypairType) => void;
}

export function CreateKeyPairDialog(props: CreateKeyPairDialogProps) {
  const resetKey = useDialogResetKey(props.open);
  return <CreateKeyPairDialogBody key={resetKey} {...props} />;
}

function CreateKeyPairDialogBody({
  open,
  onClose,
  onCreated,
}: CreateKeyPairDialogProps) {
  const { create } = useKeypairActions();

  const [phase, setPhase] = React.useState<"form" | "reveal">("form");
  const [name, setName] = React.useState("");
  const [type, setType] = React.useState<KeypairType>("ssh");
  const [error, setError] = React.useState<string | null>(null);
  const [submitting, setSubmitting] = React.useState(false);
  // The one-time private key Nova returns from server-side generation. Held only
  // for the reveal phase; cleared on close. NEVER logged.
  const [privateKey, setPrivateKey] = React.useState("");

  // One rule, one message — `keypairNameError` behind `nameValidity` is the
  // SAME function Import Key Pair calls, so the two dialogs cannot disagree
  // about the same field of the same resource.
  const { trimmed, canSubmit, nameError } = nameValidity(name);
  const inlineError = error ?? nameError ?? null;

  // `title` keeps the mouse-hover affordance and is ungated, exactly as
  // FormDialog's is; `held.region` is the accessible, on-screen carrier and is
  // gated on `!submitting` — a request in flight holds the CTA for a reason
  // that has nothing to do with the name rule, and stating a stale rule under
  // the spinner would be a new, wrong sentence.
  const ctaReason = canSubmit ? undefined : (nameError ?? "Name is required");
  const held = useBlockedReason(submitting ? undefined : ctaReason);

  const submitForm = async () => {
    if (!canSubmit || submitting) return;
    setSubmitting(true);
    setError(null);
    try {
      const created = await create({ name: trimmed, type });
      // Carry the one-time private key into the reveal phase.
      setPrivateKey(created.private_key);
      setPhase("reveal");
    } catch (err) {
      // Verbatim Nova error inline on the Name field (e.g. a 409 collision); the
      // form does NOT advance.
      setError(formatServiceError(err));
    } finally {
      setSubmitting(false);
    }
  };

  const fileName = pemFileName(name);
  const revealName = trimmed || "key";
  const downloadPem = () => {
    try {
      saveTextFile(privateKey, fileName, "application/x-pem-file");
    } catch {
      /* ignore */
    }
  };

  // Reachable only once SecretReveal's own interlock has been acknowledged (it
  // never calls onClose before that) — every post-ack exit path (X, backdrop,
  // Esc, Done) lands here identically.
  const finishReveal = () => {
    onCreated?.(trimmed || "key", type);
    onClose();
  };

  /* ------------------------------ Phase 2: reveal ----------------------------- */
  if (open && phase === "reveal") {
    return (
      <SecretReveal
        open={open && phase === "reveal"}
        onClose={finishReveal}
        title="Key pair created"
        // No glyph beside the title: the headline already says the key pair was
        // created, and a tick would repeat it in the one dialog whose subject is
        // a warning about losing the key.
        meta={[
          { label: "Name", value: revealName },
          // Plain text, not `TypeBadge`: a chip is a status tier, and the key
          // pair's type is neither a state nor something that changed here.
          // `typeLabel` is the same label the chip renders, so the word cannot
          // drift from the one the list shows.
          { label: "Type", value: typeLabel(type) },
        ]}
        secret={privateKey}
        secretLabel="Private key"
        secretMaxHeight={168}
        warning="This is the only time you can save this private key. If you close without saving it, the key is lost and the key pair is unusable, and you’d have to delete and recreate it."
        onDownload={downloadPem}
        downloadLabel="Download .pem"
        acknowledgeLabel="I've saved the private key and understand it can't be shown again."
        doneLabel="Done"
      />
    );
  }

  /* ------------------------------ Phase 1: form ------------------------------- */
  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        // A request in flight cannot be dismissed (Esc, backdrop, or the
        // header X all route through this one guard).
        if (!o && !submitting) onClose();
      }}
    >
      <DialogContent
        size="lg"
        showClose={!submitting}
        aria-busy={submitting || undefined}
        onEscapeKeyDown={(e) => { if (submitting) e.preventDefault(); }}
        onPointerDownOutside={(e) => { if (submitting) e.preventDefault(); }}
        onInteractOutside={(e) => { if (submitting) e.preventDefault(); }}
      >
        <DialogHeader>
          <DialogTitle>Create key pair</DialogTitle>
        </DialogHeader>

        <fieldset disabled={submitting} style={{ display: "contents" }}>
          <div className={styles.fields}>
            <div className={styles.infoLine}>
              <span className={styles.infoIcon}><KpGlyph d={KP_PATH.info} size={14} sw={1.8} /></span>
              <span>
                The key pair is generated and the private key is shown{" "}
                <strong className={styles.infoStrong}>once</strong> on the next screen.
              </span>
            </div>

            <FormField
              label="Name"
              htmlFor="cf-kp-name"
              required
              hint={KEYPAIR_NAME_HINT}
              error={inlineError || undefined}
            >
              <Input
                id="cf-kp-name"
                value={name}
                placeholder="e.g. prod-deploy"
                aria-invalid={!!inlineError}
                aria-describedby={inlineError ? "cf-kp-name-error" : undefined}
                autoFocus
                onChange={(e) => { setName(e.target.value); setError(null); }}
              />
            </FormField>

            <div className={styles.field}>
              <span className={styles.fldLabel}>Type</span>
              <SegmentedControl
                aria-label="Type"
                value={type}
                options={TYPE_OPTIONS}
                disabled={submitting}
                onChange={(v) => setType(v as KeypairType)}
              />
            </div>
          </div>
        </fieldset>

        {/* The reason on the held CTA is the SAME string the field shows, so
            one rule is never worded two ways (docs/UI-CONVENTIONS.md § Field
            validation) — and it is ON SCREEN and linked to the CTA, the way
            every FormDialog's is, not a tooltip alone: `nameValidity("")`
            returns no error for the pristine empty field, so the field-level
            error never renders at open. */}
        <div className={styles.footerStack}>
          {held.region}
          <DialogFooter>
            <Button variant="outline" disabled={submitting} onClick={onClose}>Cancel</Button>
            <Button
              variant="primary"
              disabled={!canSubmit || submitting}
              title={ctaReason}
              aria-describedby={held.describedBy}
              iconLeft={submitting ? <DialogSpinner /> : undefined}
              onClick={() => { void submitForm(); }}
            >
              {/* Label unchanged while in flight; the spinner rides the icon slot
                  instead. A dialog submit is the BARE verb, never verb + noun. */}
              Create
            </Button>
          </DialogFooter>
        </div>
      </DialogContent>
    </Dialog>
  );
}
