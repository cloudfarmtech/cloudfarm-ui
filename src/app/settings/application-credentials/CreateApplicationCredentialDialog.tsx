"use client";

import * as React from "react";

import { Button } from "@/components/ui/button";
import { DatePicker } from "@/components/ui/date-picker";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import { Switch } from "@/components/ui/switch";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { SecretReveal } from "@/components/patterns/SecretReveal";
import { FormField } from "@/components/patterns/FormField";
import { DialogSpinner } from "@/components/patterns/DialogShell";
import { useBlockedReason } from "@/components/patterns/blocked-reason";
import { KpGlyph, KP_PATH, SettingsSectionGlyph } from "@/components/icons";

import { useApplicationCredentialActions } from "@/hooks/use-application-credentials";
import { useDialogResetKey } from "@/hooks/use-dialog-reset-key";
import { formatKeystoneError } from "@/lib/openstack/keystone";
import { getSession } from "@/lib/auth";

import styles from "./application-credentials.module.css";

interface CreateApplicationCredentialDialogProps {
  open: boolean;
  onClose: () => void;
  /** Fired when the reveal is acknowledged and closed (Done). */
  onCreated?: (name: string) => void;
}

/** The current-scope role names, from the session (default = all selected). */
function currentRoleNames(): string[] {
  return getSession()?.roles ?? [];
}

/** datetime-local value ("2025-01-15T12:00") → ISO-8601, or undefined when blank. */
function toIso(local: string): string | undefined {
  if (!local.trim()) return undefined;
  const d = new Date(local);
  return Number.isNaN(d.getTime()) ? undefined : d.toISOString();
}

export function CreateApplicationCredentialDialog(props: CreateApplicationCredentialDialogProps) {
  const resetKey = useDialogResetKey(props.open);
  return <CreateApplicationCredentialDialogBody key={resetKey} {...props} />;
}

function CreateApplicationCredentialDialogBody({
  open,
  onClose,
  onCreated,
}: CreateApplicationCredentialDialogProps) {
  const { create } = useApplicationCredentialActions();
  const allRoles = React.useMemo(currentRoleNames, []);

  const [phase, setPhase] = React.useState<"form" | "reveal">("form");
  const [name, setName] = React.useState("");
  const [expires, setExpires] = React.useState("");
  const [description, setDescription] = React.useState("");
  // Roles default to ALL current-scope roles selected (the common case).
  const [roles, setRoles] = React.useState<Set<string>>(() => new Set(allRoles));
  // Unrestricted lets the credential create/manage further credentials — off by
  // default; the user opts in only when a tool needs it.
  const [unrestricted, setUnrestricted] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [submitting, setSubmitting] = React.useState(false);
  // The one-time secret Keystone returns; held only for the reveal, cleared on
  // close. NEVER logged.
  const [secret, setSecret] = React.useState("");
  const [createdExpires, setCreatedExpires] = React.useState<string | null>(null);

  const trimmed = name.trim();
  // A credential needs at least one role; name is required and unique per user.
  const canSubmit = trimmed.length > 0 && roles.size > 0 && !submitting;

  // `title` keeps the mouse-hover affordance, ungated as FormDialog's is;
  // `held.region` is the accessible, on-screen carrier. `submitting` is
  // excluded from the REGION only — a request in flight holds the CTA for a
  // reason that is not this rule. Neither the name nor the role list renders a
  // field-level error, so the region is where the operator reads the rule.
  const ctaReason = canSubmit ? undefined : "Enter a name and select at least one role";
  const held = useBlockedReason(submitting ? undefined : ctaReason);

  const toggleRole = (role: string) => {
    setRoles((prev) => {
      const next = new Set(prev);
      if (next.has(role)) next.delete(role);
      else next.add(role);
      return next;
    });
  };

  const submitForm = async () => {
    if (!canSubmit) return;
    setSubmitting(true);
    setError(null);
    try {
      const iso = toIso(expires);
      const created = await create({
        name: trimmed,
        expires_at: iso,
        roles: Array.from(roles).map((r) => ({ name: r })),
        description: description.trim() || undefined,
        unrestricted,
      });
      setSecret(created.secret);
      setCreatedExpires(created.expires_at ?? iso ?? null);
      setPhase("reveal");
    } catch (err) {
      // Verbatim Keystone error inline (e.g. a role the user lacks, or a name
      // collision). The form does NOT advance.
      setError(formatKeystoneError(err));
    } finally {
      setSubmitting(false);
    }
  };

  const finishReveal = () => {
    onCreated?.(trimmed || "credential");
    onClose();
  };

  /* ------------------------------ Phase 2: reveal ---------------------------- */
  if (open && phase === "reveal") {
    const expiryLabel = createdExpires
      ? new Date(createdExpires).toLocaleString()
      : "Never";
    return (
      <SecretReveal
        open={open && phase === "reveal"}
        onClose={finishReveal}
        title="Application credential created"
        icon={<SettingsSectionGlyph name="application-credentials" size={22} strokeWidth={2} />}
        meta={[
          { label: "Name", value: trimmed || "credential" },
          { label: "Expires", value: expiryLabel },
        ]}
        secret={secret}
        secretLabel="Secret"
        secretMaxHeight={120}
        warning="This is the only time the secret is shown. If you close without saving it, it can’t be recovered, and you’d have to delete this credential and create a new one."
        acknowledgeLabel="I’ve saved the secret and understand it can’t be shown again."
        doneLabel="Done"
      />
    );
  }

  /* ------------------------------ Phase 1: form ----------------------------- */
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
          <DialogTitle>Create application credential</DialogTitle>
        </DialogHeader>

        <fieldset disabled={submitting} style={{ display: "contents" }}>
          <div className={styles.fields}>
            <div className={styles.infoLine}>
              <span className={styles.infoIcon}><KpGlyph d={KP_PATH.info} size={14} sw={1.8} /></span>
              <span>
                The secret is generated and shown{" "}
                <strong className={styles.infoStrong}>once</strong> on the next screen.
              </span>
            </div>

            <FormField label="Name" htmlFor="cf-ac-name" required error={error ?? undefined}>
              <Input
                id="cf-ac-name"
                value={name}
                placeholder="e.g. terraform-ci"
                aria-invalid={!!error}
                aria-describedby={error ? "cf-ac-name-error" : undefined}
                autoFocus
                onChange={(e) => { setName(e.target.value); setError(null); }}
              />
            </FormField>

            <FormField
              label="Expires"
              htmlFor="cf-ac-expires"
              note="Recommended"
              hint="Leave blank for a credential that never expires."
            >
              <DatePicker
                id="cf-ac-expires"
                value={expires}
                onChange={setExpires}
              />
            </FormField>

            <FormField label="Description" htmlFor="cf-ac-desc" note="Optional">
              <Input
                id="cf-ac-desc"
                value={description}
                placeholder="What this credential is for"
                onChange={(e) => setDescription(e.target.value)}
              />
            </FormField>

            <div className={styles.field}>
              <span className={styles.fldLabel}>Roles</span>
              {allRoles.length > 0 ? (
                <div className={styles.rolesGroup} role="group" aria-label="Roles">
                  {allRoles.map((role) => (
                    <label key={role} className={styles.roleRow}>
                      <Checkbox
                        checked={roles.has(role)}
                        disabled={submitting}
                        onCheckedChange={() => toggleRole(role)}
                        aria-label={role}
                      />
                      <span>{role}</span>
                    </label>
                  ))}
                </div>
              ) : (
                <span className={styles.rolesEmpty}>No roles on the current project scope.</span>
              )}
            </div>

            <div className={styles.unrestricted}>
              <Switch
                checked={unrestricted}
                disabled={submitting}
                onCheckedChange={setUnrestricted}
                label="Unrestricted"
              />
              <p className={styles.hint}>
                Lets this credential create and manage further application credentials.
                Leave off unless a tool needs it.
              </p>
            </div>
          </div>
        </fieldset>

        <div className={styles.footerStack}>
          {held.region}
          <DialogFooter>
            <Button variant="outline" disabled={submitting} onClick={onClose}>Cancel</Button>
            <Button
              variant="primary"
              disabled={!canSubmit}
              title={ctaReason}
              aria-describedby={held.describedBy}
              iconLeft={submitting ? <DialogSpinner /> : undefined}
              onClick={() => { void submitForm(); }}
            >
              {/* The label is unchanged while in flight; the spinner rides the icon
                  slot instead. */}
              Create
            </Button>
          </DialogFooter>
        </div>
      </DialogContent>
    </Dialog>
  );
}
