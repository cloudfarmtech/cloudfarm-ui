"use client";

/**
 * CreateBucketDialog — one field.
 *
 * There is no Public toggle: the ACL story belongs with the Access column and
 * with a check that RGW actually serves a public bucket anonymously, not with
 * creation. Nothing else about a bucket is decidable at creation time — storage
 * policy has no project-visible option source, and a self-imposed quota is not a
 * create-time choice.
 *
 * The name rule is a COMPATIBILITY guardrail, not an echo of server validation:
 * RGW-over-Swift accepts most S3-illegal names (an underscore, for one). It
 * stops the user creating a bucket that the S3 access this console advertises
 * could never address. See `_lib/bucket-rules.ts`.
 */

import * as React from "react";

import { Input } from "@/components/ui/input";
import { FormDialog } from "@/components/patterns/FormDialog";
import { useDialogResetKey } from "@/hooks/use-dialog-reset-key";
import { VERBS } from "@/lib/notifications";

import { checkBucketName } from "./_lib/bucket-rules";

interface CreateBucketDialogProps {
  open: boolean;
  onClose: () => void;
  /**
   * Names already in the loaded listing. The duplicate check is LOAD-BEARING,
   * not a nicety: Swift's `PUT` is idempotent and answers 202 for an existing
   * bucket, so the server will not reject a duplicate and the UI would
   * otherwise announce a bucket the user never made.
   */
  existingNames: string[];
  /** Verbatim RGW error surfaced via FormDialog's canonical error slot on
   *  submit failure. The parent sets it; null hides the region. */
  submitError?: string | null;
  /** Fire-and-forget (`keepOpenOnSubmit`): the parent closes on success, or
   *  sets `submitError` and leaves the dialog open with the user's input. */
  onCreate?: (name: string) => void;
}

export function CreateBucketDialog(props: CreateBucketDialogProps) {
  const resetKey = useDialogResetKey(props.open);
  return <CreateBucketDialogBody key={resetKey} {...props} />;
}

function CreateBucketDialogBody({
  open,
  onClose,
  existingNames,
  submitError,
  onCreate,
}: CreateBucketDialogProps) {
  const [name, setName] = React.useState("");

  const check = checkBucketName(name, existingNames);

  return (
    <FormDialog
      open={open}
      onOpenChange={(o) => {
        if (!o) onClose();
      }}
      verb={VERBS.create}
      resourceType="buckets"
      // One short column of one field — `standard`, not the form role's `wide`
      // default, which leaves the field stranded in 660px of panel.
      size="standard"
      groups={[
        {
          fields: [
            {
              id: "cf-bucket-name",
              label: "Name",
              required: true,
              error: check.error ?? undefined,
              // Authored, not filler: the rule set IS the schema,
              // and a name is cheaper to get right than to correct — it can
              // never be changed afterwards.
              hint: "Lowercase letters, numbers and hyphens. 3–63 characters.",
              control: (
                <Input
                  id="cf-bucket-name"
                  value={name}
                  placeholder="e.g. project-assets"
                  aria-required={true}
                  aria-invalid={check.error != null}
                  // Both, and in reading order: the hint states the rule set and
                  // the error states which one this name breaks. FormDialog
                  // derives `<id>-hint` and `<id>-error`.
                  aria-describedby={
                    check.error
                      ? "cf-bucket-name-hint cf-bucket-name-error"
                      : "cf-bucket-name-hint"
                  }
                  autoFocus
                  onChange={(e) => setName(e.target.value)}
                />
              ),
            },
          ],
        },
      ]}
      note="A bucket name can’t be changed later, and is visible in every link to its contents."
      noteTone="info"
      submit={{ disabled: !check.valid, disabledReason: check.blockedReason ?? undefined }}
      keepOpenOnSubmit
      error={submitError ?? null}
      onSubmit={() => onCreate?.(check.trimmed)}
    />
  );
}
