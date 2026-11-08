"use client";

/**
 * FeedbackDialog — bug report or feature request from anywhere in the console.
 *
 * One consumer (the topbar), so it lives here and not in `patterns/`. The request goes
 * through `useSendFeedback`, never `fetch`. The body remounts on every open
 * (`useDialogResetKey`), so there is no draft to clear.
 */
import * as React from "react";

import { Input } from "@/components/ui/input";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { Textarea } from "@/components/ui/textarea";
import { FormDialog } from "@/components/patterns/FormDialog";
import { useDialogResetKey } from "@/hooks/use-dialog-reset-key";
import { useSendFeedback } from "@/hooks/use-feedback";
import { FEEDBACK_LIMITS, type FeedbackType } from "@/lib/feedback-contract";
import { VERBS } from "@/lib/notifications";
import { maxLengthError, requiredError } from "@/lib/validation/field-rules";

interface FeedbackDialogProps {
  open: boolean;
  onClose: () => void;
}

export function FeedbackDialog(props: FeedbackDialogProps) {
  const resetKey = useDialogResetKey(props.open);
  return <FeedbackDialogBody key={resetKey} {...props} />;
}

const TYPE_OPTIONS: Array<{ value: FeedbackType; label: string }> = [
  { value: "bug", label: "Bug report" },
  { value: "feature", label: "Feature request" },
];

function FeedbackDialogBody({ open, onClose }: FeedbackDialogProps) {
  const [type, setType] = React.useState<FeedbackType>("bug");
  const [title, setTitle] = React.useState("");
  const [description, setDescription] = React.useState("");
  const { send, isPending, error, clearError } = useSendFeedback();

  const titleError = maxLengthError(title, FEEDBACK_LIMITS.title, "Title");
  const descriptionError = maxLengthError(description, FEEDBACK_LIMITS.description, "Description");
  const incomplete = !!requiredError(title, "Title") || !!requiredError(description, "Description");
  const canSubmit = !incomplete && !titleError && !descriptionError && !isPending;

  const submit = () => {
    if (!canSubmit) return;
    void send({
      type,
      title: title.trim(),
      description: description.trim(),
      cluster: window.location.host,
      user_agent: navigator.userAgent.slice(0, FEEDBACK_LIMITS.user_agent),
    })
      .then(() => onClose())
      .catch(() => undefined); // the fault is already on `error` and the toast
  };

  return (
    <FormDialog
      open={open}
      onOpenChange={(o) => {
        if (!o) {
          clearError();
          onClose();
        }
      }}
      verb={VERBS.send}
      resourceType="feedback"
      size="standard"
      keepOpenOnSubmit
      pending={isPending}
      error={error}
      submit={{ disabled: !canSubmit }}
      onSubmit={submit}
      groups={[
        {
          fields: [
            {
              id: "cf-feedback-type",
              label: "Type",
              required: true,
              control: (
                <SegmentedControl
                  id="cf-feedback-type"
                  aria-label="Type"
                  value={type}
                  onChange={(v) => setType(v as FeedbackType)}
                  options={TYPE_OPTIONS}
                  disabled={isPending}
                  fullWidth
                />
              ),
            },
            {
              id: "cf-feedback-title",
              label: "Title",
              required: true,
              error: titleError,
              control: (
                <Input
                  id="cf-feedback-title"
                  value={title}
                  aria-required
                  aria-invalid={titleError ? true : undefined}
                  aria-describedby={titleError ? "cf-feedback-title-error" : undefined}
                  autoFocus
                  disabled={isPending}
                  onChange={(e) => setTitle(e.target.value)}
                />
              ),
            },
            {
              id: "cf-feedback-description",
              label: "Description",
              required: true,
              error: descriptionError,
              hint: type === "bug" ? "What you did, what you expected, what happened instead" : undefined,
              control: (
                <Textarea
                  id="cf-feedback-description"
                  rows={6}
                  value={description}
                  aria-required
                  aria-invalid={descriptionError ? true : undefined}
                  aria-describedby={descriptionError ? "cf-feedback-description-error" : undefined}
                  disabled={isPending}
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
