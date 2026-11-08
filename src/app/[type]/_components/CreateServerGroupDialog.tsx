"use client";

import * as React from "react";

import { Input } from "@/components/ui/input";
import { FormDialog } from "@/components/patterns/FormDialog";
import { useDialogResetKey } from "@/hooks/use-dialog-reset-key";

import { VERBS } from "@/lib/notifications";

import { POLICY, PolicyBadge, type ServerGroupPolicy } from "./server-group-cells";
import { sgValidity } from "./_lib/server-group-validate";
import styles from "./server-group.module.css";

export interface CreateServerGroupValues {
  name: string;
  policy: ServerGroupPolicy;
  /** Anti-affinity only; null = Nova default (omitted from the request body). */
  max: number | null;
}

interface CreateServerGroupDialogProps {
  open: boolean;
  onClose: () => void;
  /** Existing names — a match raises a non-blocking duplicate WARN (Nova allows
   *  duplicate server-group names). */
  existingNames: string[];
  /** Verbatim Nova error surfaced via FormDialog's error slot on
   *  submit failure. The parent sets this from the create response; null hides
   *  the region. */
  submitError?: string | null;
  /** Fired with the create payload, sent to `POST /os-server-groups` as
   *  `{ name, policy, rules?: { max_server_per_host } }`.
   *  Fire-and-forget — the dialog does NOT await this or close itself
   *  (`keepOpenOnSubmit`); the parent closes on success and sets `submitError`
   *  from the verbatim Nova message on failure, keeping the dialog open with
   *  the user's input intact. */
  onCreate?: (values: CreateServerGroupValues) => void;
}

// Columns = concept (anti-affinity | affinity), rows = strength (hard | soft).
const PICKER_ORDER: ServerGroupPolicy[] = [
  "anti-affinity",
  "affinity",
  "soft-anti-affinity",
  "soft-affinity",
];

const POLICY_DESC: Record<ServerGroupPolicy, string> = {
  "anti-affinity": "Spread instances across different hosts.",
  affinity: "Pack instances onto the same host.",
  "soft-anti-affinity": "Spread across hosts when possible; place anyway if it can’t.",
  "soft-affinity": "Pack onto one host when possible; place anyway if it can’t.",
};

export function CreateServerGroupDialog(props: CreateServerGroupDialogProps) {
  const resetKey = useDialogResetKey(props.open);
  return <CreateServerGroupDialogBody key={resetKey} {...props} />;
}

function CreateServerGroupDialogBody({
  open,
  onClose,
  existingNames,
  submitError,
  onCreate,
}: CreateServerGroupDialogProps) {
  const [name, setName] = React.useState("");
  const [policy, setPolicy] = React.useState<ServerGroupPolicy>("anti-affinity");
  const [max, setMax] = React.useState("");

  const { trimmed, isAnti, dup, maxNum, maxBad, canSubmit, nameError, maxError, blockedReason } =
    sgValidity(name, policy, max, existingNames);

  return (
    <FormDialog
      open={open}
      onOpenChange={(o) => { if (!o) onClose(); }}
      verb={VERBS.create}
      resourceType="server-groups"
      groups={[
        {
          fields: [
            {
              id: "cf-sg-name",
              label: "Name",
              required: true,
              error: nameError,
              control: (
                <Input
                  id="cf-sg-name"
                  value={name}
                  placeholder="e.g. web-frontend"
                  aria-required={true}
                  aria-invalid={!!nameError}
                  aria-describedby={nameError ? "cf-sg-name-error" : undefined}
                  autoFocus
                  onChange={(e) => setName(e.target.value)}
                />
              ),
            },
            {
              label: "Policy",
              control: (
                <div className={styles.picker} role="radiogroup" aria-label="Policy">
                  {PICKER_ORDER.map((val) => {
                    const on = policy === val;
                    return (
                      <button
                        key={val}
                        type="button"
                        role="radio"
                        aria-checked={on}
                        aria-label={POLICY[val].label}
                        className={on ? `${styles.optionCard} ${styles.optionCardOn}` : styles.optionCard}
                        onClick={() => setPolicy(val)}
                      >
                        <span className={styles.optionTop}>
                          <span className={on ? `${styles.radio} ${styles.radioOn}` : styles.radio}>
                            {on ? <span className={styles.radioDot} /> : null}
                          </span>
                          <PolicyBadge policy={val} />
                        </span>
                        <span className={styles.optionDesc}>{POLICY_DESC[val]}</span>
                      </button>
                    );
                  })}
                </div>
              ),
            },
          ],
        },
        {
          // Anti-affinity only — Nova's `max_server_per_host` rule.
          hidden: !isAnti,
          fields: [
            {
              id: "cf-sg-max",
              label: "Max instances per host",
              error: maxError,
              control: (
                <Input
                  id="cf-sg-max"
                  // `numeric`, not `type="number"`: the native number input throws
                  // away a non-numeric string before React sees it, so `abc` would
                  // read as blank — "Nova's default" — and the group would be
                  // created with `"rules": {}` and no message anywhere.
                  numeric
                  value={max}
                  placeholder="Default"
                  aria-invalid={maxBad}
                  aria-describedby={maxError ? "cf-sg-max-error" : undefined}
                  onChange={(e) => setMax(e.target.value)}
                />
              ),
            },
          ],
        },
      ]}
      note={
        dup ? (
          <>
            A server group named <strong>{trimmed}</strong> already exists.
            Duplicate names are allowed, so you can still create it.
          </>
        ) : (
          "Groups are created empty. Add instances by selecting this group when you create an instance."
        )
      }
      noteTone={dup ? "warning" : "info"}
      submit={{ disabled: !canSubmit, disabledReason: blockedReason }}
      keepOpenOnSubmit
      error={submitError ?? null}
      onSubmit={() => {
        onCreate?.({
          name: trimmed,
          policy,
          max: isAnti && maxNum !== null ? maxNum : null,
        });
      }}
    />
  );
}
