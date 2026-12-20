"use client";

import * as React from "react";

import { Glyph } from "@/components/icons";
import {
  Collapsible,
  CollapsibleChevron,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { cn } from "@/lib/utils";

import { DialogIdentity } from "./DialogSection";
import { FormDialogFieldRow, HINT_TONE_CLASS, SPAN_CLASS } from "./form-dialog-field";
import type { FormDialogGroup } from "./form-dialog-types";
import { ValueCell } from "./ValueCell";
import styles from "./FormDialog.module.css";

const COLS_CLASS = { 1: styles.cols1, 2: styles.cols2, 3: styles.cols3 } as const;

function GroupHeading({ title }: { title?: string }) {
  if (!title) return null;
  return <span className={styles.groupHeading}>{title}</span>;
}

export function FormDialogGroupBlock({ group }: { group: FormDialogGroup }) {
  // A disclosure never hides a required field — the form would demand something
  // the user cannot see. That is why `collapsible` is a request, not a promise.
  const collapsible =
    !!group.collapsible && !!group.title && !group.fields.some((f) => f.required);
  const [open, setOpen] = React.useState(!!group.defaultOpen);
  if (group.hidden) return null;
  // A group whose every field is inapplicable disappears with them,
  // heading included: a schema constraint on every field in the group means
  // the group itself does not apply to this choice. A readonly group can
  // be meaningful through `subject` alone (no fields at all beyond the
  // identity line), so an empty/all-hidden field list doesn't hide it.
  if (group.fields.every((f) => f.hidden) && group.subject == null) return null;
  const cols = COLS_CLASS[group.columns ?? 1];
  // Same `ariaGroup` opt-in for the plain and the collapsible group — off by default.
  const groupA11y = {
    role: group.ariaGroup && group.title ? "group" : undefined,
    "aria-label": group.ariaGroup ? group.title : undefined,
  };
  // The grid and the group-level hint are the same in the plain and the
  // collapsible group; only what wraps them differs.
  const body = (
    <>
      <div className={cn(styles.grid, cols)}>
        {group.fields.map((f, i) => (
          <FormDialogFieldRow key={f.id ?? i} field={f} />
        ))}
      </div>
      {group.hint ? (
        <span className={cn(styles.hint, group.tone && HINT_TONE_CLASS[group.tone])}>
          {group.hint}
        </span>
      ) : null}
    </>
  );
  if (collapsible) {
    // The shared Collapsible primitive supplies the open/close semantics and
    // the trigger/content wiring from one place rather than a hand-rolled
    // aria-expanded button per dialog.
    //
    // A group title is ONE thing whether or not the group collapses: the
    // trigger carries `GroupHeading`, not a second typography of its own, so a
    // plain and a collapsible group render the same heading.
    return (
      <Collapsible
        open={open}
        onOpenChange={setOpen}
        className={cn(styles.group, styles.disclosureGroup)}
        {...groupA11y}
      >
        <CollapsibleTrigger className={styles.disclosure}>
          <CollapsibleChevron className={styles.disclosureIcon}>
            <Glyph name="chevronDown" size={14} strokeWidth={2} />
          </CollapsibleChevron>
          <GroupHeading title={group.title} />
        </CollapsibleTrigger>
        <CollapsibleContent className={styles.disclosureContent}>{body}</CollapsibleContent>
      </Collapsible>
    );
  }
  if (group.variant === "readonly") {
    return (
      <div className={styles.readonly}>
        <GroupHeading title={group.title} />
        {group.subject != null && group.subject !== "" ? (
          <DialogIdentity icon={group.icon} name={group.subject} type={group.subjectType} />
        ) : null}
        {/* Same COLS_CLASS/SPAN_CLASS mechanism the non-readonly branch below
            uses for `group.columns`/`field.span`. */}
        <div className={cn(styles.readonlyGrid, cols)}>
          {group.fields.map((f, i) => (
            <div key={f.id ?? i} className={cn(styles.readonlyRow, SPAN_CLASS[f.span ?? 1])}>
              <span className={styles.readonlyLabel}>{f.label}</span>
              <span className={styles.readonlyValue}>
                <ValueCell
                  type={f.type ?? "text"}
                  value={f.value}
                  from={f.from}
                  copyable={f.copyable}
                  copyLabel={f.copyLabel}
                  href={f.href}
                  title={f.hrefTitle}
                  name={f.projectName}
                  labels={f.labels}
                />
              </span>
            </div>
          ))}
        </div>
      </div>
    );
  }
  // Opt-in only (`ariaGroup`, e.g. Listener/Pool's "TLS" group): a real ARIA
  // group named by its heading, for a screen-reader user landing inside it to
  // hear what the surrounding fields belong to. Every other titled group
  // stays unnamed — see the field's own doc comment.
  return (
    <div className={styles.group} {...groupA11y}>
      <GroupHeading title={group.title} />
      {body}
    </div>
  );
}
