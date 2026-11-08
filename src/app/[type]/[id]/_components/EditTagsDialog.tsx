"use client";

/**
 * EditTagsDialog — the ONE "Edit tags" dialog: servers · routers · networks ·
 * ports · images · load balancers all open this instance.
 *
 * A `FormDialog` carrying the canonical `TagField`, so the title ("Edit tags"),
 * the submit label ("Save") and the chrome are generated rather than written
 * here.
 *
 * Local edits are re-seeded from `tags` every time the dialog opens, by
 * remounting the body on the open edge (`useDialogResetKey`) rather than by an
 * effect that corrects the chips a frame late.
 *
 * WHOSE RULES APPLY. `rules="tag"` hands the rules to `TagField` itself:
 * 1–60 characters, no slash, no duplicate, cap 50, and a comma commits. A
 * duplicate is refused visibly in the field, never swallowed in silence.
 *
 * One dialog, several services, and they do NOT agree on what a tag may be, so
 * `validate` survives as an override of the CHARACTER rules only; the commit
 * keys, the duplicate refusal and the cap stay the component's. Images passes
 * one: Glance's image schema caps a tag at 255 characters and constrains
 * nothing else, so the default rules would refuse tags Glance accepts — a
 * 200-character tag, or `ui/test:tag.v1`.
 */

import * as React from "react";

import { FormDialog } from "@/components/patterns/FormDialog";
import { TagField } from "@/components/ui/tag-field";
import { useDialogResetKey } from "@/hooks/use-dialog-reset-key";
import { VERBS } from "@/lib/notifications";

const FIELD_ID = "cf-edit-tags";

interface EditTagsDialogProps {
  open: boolean;
  onClose: () => void;
  tags: string[];
  onSubmit: (tags: string[]) => void;
  /**
   * Overrides the default trigger-focus restore on close — same escape hatch
   * `FormDialog`/`DialogContent` already expose, threaded through so a screen
   * whose trigger is gone by close time can supply its own restore + fallback,
   * because the default capture then has nothing connected left to focus and
   * gives up rather than guess. Opening this dialog from a `DropdownMenuItem`
   * is not such a case even though the menu unmounts its content, and the
   * clicked row with it, on selection: `dropdown-menu.tsx` moves focus to the
   * still-mounted trigger before the item's handler runs, the same
   * before-the-handler restore the `Dropdown` pattern carries.
   * `ServerDetailClient` wires this exactly as it does for
   * `ConfirmDialog`/`ParamDialog` (`restoreTriggerFocus`, falling back to the
   * action bar's "More" button). Omit to keep the default: restore to the
   * element that was focused when the dialog opened, or leave focus alone if
   * that element is gone.
   */
  onCloseAutoFocus?: (event: Event) => void;
  /**
   * The owning service's CHARACTER rule for one tag, replacing `rules="tag"`'s
   * own: a message to refuse it with, or null/undefined to accept. Omit it and
   * the component's Nova-shaped rules apply, which is what every consumer but
   * Images wants.
   *
   * Checking in the field rather than on Save is the whole point: every one of
   * these services takes the tag list as ONE whole-list write, so a single bad
   * chip fails the entire save and the dialog closes carrying away every other
   * tag the operator typed. The field is the last place that input can still
   * be rescued.
   */
  validate?: (tag: string) => string | null | undefined;
}

export function EditTagsDialog(props: EditTagsDialogProps) {
  const resetKey = useDialogResetKey(props.open);
  return <EditTagsDialogBody key={resetKey} {...props} />;
}

function EditTagsDialogBody({
  open,
  onClose,
  tags: initialTags,
  onSubmit,
  onCloseAutoFocus,
  validate,
}: EditTagsDialogProps) {
  const [tags, setTags] = React.useState<string[]>(initialTags);

  // No local dedupe. A duplicate is refused inside the field with a message;
  // swallowing it here as well, by returning the current list unchanged, would
  // make the refusal invisible: the operator would see a tag they had just
  // typed simply not appear.
  const add = (tag: string) => setTags((cur) => cur.concat(tag));
  const remove = (tag: string) => setTags((cur) => cur.filter((t) => t !== tag));

  return (
    <FormDialog
      open={open}
      onOpenChange={(o) => {
        if (!o) onClose();
      }}
      onSubmit={() => onSubmit(tags)}
      onCloseAutoFocus={onCloseAutoFocus}
      verb={VERBS.edit}
      resourceType="tags"
      size="narrow"
      groups={[
        {
          fields: [
            {
              // The field's id reaches the chip editor's input, so the
              // dialog's own <label htmlFor> labels it for assistive tech.
              id: FIELD_ID,
              label: "Tags",
              control: (
                <TagField
                  id={FIELD_ID}
                  tags={tags}
                  rules="tag"
                  placeholder="Add a tag…"
                  onAdd={add}
                  onRemove={remove}
                  validate={validate}
                />
              ),
            },
          ],
        },
      ]}
    />
  );
}
