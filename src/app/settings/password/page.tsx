"use client";

import * as React from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { FormField } from "@/components/patterns/FormField";
import { DialogSpinner } from "@/components/patterns/DialogShell";
import { useBlockedReason } from "@/components/patterns/blocked-reason";

import { usePasswordChange } from "@/hooks/use-password-change";
import { classifyPasswordChangeError } from "@/lib/openstack/keystone";

import styles from "../_components/settings.module.css";

// Password — change own Keystone password: a three-field form composed from the shadcn
// form primitives.
//
// Five states: pristine, mismatch (client-side, blocks submit), rejected-current /
// rejected-policy (server-side, 401 vs security_compliance — submit stays enabled so the user
// can fix the field and retry), saving. Server rejection is a DUAL surface: the tracked toast
// carries Keystone's fault VERBATIM (CONTRIBUTING.md, "Required states", same as every
// mutation — see `usePasswordChange`), while the field responsible takes the invalid
// treatment with its own short, stable copy that deliberately does not cross-reference the
// toast. Submit disabling is never the only signal — the reason is also on the field (or, when
// fields are simply incomplete/mismatched, on the button's `title`).
export default function SettingsPasswordPage() {
  const change = usePasswordChange();

  const [current, setCurrent] = React.useState("");
  const [next, setNext] = React.useState("");
  const [confirm, setConfirm] = React.useState("");

  const mismatch = confirm.length > 0 && next !== confirm;
  const rejection = change.isError ? classifyPasswordChangeError(change.error) : null;

  const fieldsIncomplete =
    current.length === 0 || next.length === 0 || confirm.length === 0 || mismatch;
  const canSubmit = !fieldsIncomplete && !change.isPending;
  // Only claim "fields incomplete" while that's actually true — mid-save the
  // button is disabled for an unrelated reason and gets no misleading title.
  const disabledTitle =
    !change.isPending && fieldsIncomplete
      ? "Enter your current password and a matching new password"
      : undefined;
  // The same carrier every dialog CTA uses (blocked-reason.tsx), aligned to
  // this form's LEFT-aligned action row rather than a dialog footer's right
  // edge. "Current password is empty" has no field-level error of its own, so
  // a tooltip was the only place that rule was ever stated.
  const held = useBlockedReason(disabledTitle, "start");

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!canSubmit) return;
    change.mutate(
      { currentPassword: current, newPassword: next },
      {
        onSuccess: () => {
          setCurrent("");
          setNext("");
          setConfirm("");
        },
      },
    );
  };

  return (
    <div className={styles.section}>
      <h2 className={styles.sectionTitle}>Password</h2>
      <p className={styles.sectionLead}>Change password</p>

      <form className={styles.form} onSubmit={submit} noValidate>
        <FormField
          label="Current password"
          htmlFor="cf-pw-current"
          required
          error={rejection === "current-password" ? "That is not your current password." : undefined}
        >
          <Input
            id="cf-pw-current"
            type="password"
            autoComplete="current-password"
            required
            value={current}
            onChange={(e) => {
              setCurrent(e.target.value);
              change.reset();
            }}
          />
        </FormField>

        <FormField
          label="New password"
          htmlFor="cf-pw-new"
          required
          error={rejection === "policy" ? "This password doesn’t meet this cloud’s password policy." : undefined}
        >
          <Input
            id="cf-pw-new"
            type="password"
            autoComplete="new-password"
            required
            value={next}
            onChange={(e) => {
              setNext(e.target.value);
              change.reset();
            }}
          />
        </FormField>

        <FormField
          label="Confirm new password"
          htmlFor="cf-pw-confirm"
          required
          error={mismatch ? "This does not match the new password." : undefined}
        >
          <Input
            id="cf-pw-confirm"
            type="password"
            autoComplete="new-password"
            required
            value={confirm}
            onChange={(e) => {
              setConfirm(e.target.value);
              change.reset();
            }}
          />
        </FormField>

        {/* Region and action row share one column of their own: `.form` has a
            gap, and an EMPTY live region as a direct child of it would cost
            that gap permanently. */}
        <div className={styles.submitStack}>
          {held.region}
          <div className={styles.actions}>
            <Button
              type="submit"
              variant="primary"
              disabled={!canSubmit}
              title={disabledTitle}
              aria-describedby={held.describedBy}
              iconLeft={change.isPending ? <DialogSpinner /> : undefined}
            >
              Change password
            </Button>
          </div>
        </div>
      </form>
    </div>
  );
}
