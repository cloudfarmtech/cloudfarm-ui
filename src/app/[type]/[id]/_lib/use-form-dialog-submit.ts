"use client";

/**
 * use-form-dialog-submit.ts — keep a form dialog open when the backend rejects
 * the submit, with the operator's input intact.
 *
 * The default FormDialog behaviour is the optimistic close: it shuts the moment
 * submit fires and the toast owns the result. That is right for a mutation that
 * is going to succeed, and wrong for one the operator has to correct — a
 * rejected Add member that closed the dialog would throw away every field, so
 * fixing a single digit would mean retyping the whole form. The toast's `Retry`
 * does not help there either: it re-sends the same rejected payload.
 *
 * `keepOpenOnSubmit` plus this hook is the pattern already used by the create
 * dialogs on the list screens (CreateNetworkDialog, ServerGroupListView and
 * friends): stay open, close on success, surface the verbatim backend fault
 * inline on failure.
 *
 * `AddRuleDialog` solves the same problem inline rather than through this
 * hook, because its submit fans one form out into N rule POSTs and so has a
 * third outcome — partial — that closes the dialog rather than reopening it
 * onto rules that already landed. Nothing here models that; a second caller
 * with the same need is the point to converge the two.
 */

import * as React from "react";

import { formatFault, parseOpenStackError } from "@/lib/openstack/errors";

export interface FormDialogSubmitState {
  /** Wrap the dialog's own submit handler with this. */
  submit: (run: () => unknown) => void;
  /** Verbatim backend fault, for FormDialog's `error` slot. */
  error: string | null;
  /** True while the request is in flight. */
  pending: boolean;
  /** Clear the error — call when the dialog reopens or a field changes. */
  reset: () => void;
}

export function useFormDialogSubmit(onClose: () => void, open: boolean): FormDialogSubmitState {
  const [error, setError] = React.useState<string | null>(null);
  const [pending, setPending] = React.useState(false);
  const [wasOpen, setWasOpen] = React.useState(open);

  // Reopening is a fresh attempt: never greet the operator with the previous
  // failure.
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open && (error || pending)) {
      setError(null);
      setPending(false);
    }
  }

  const submit = React.useCallback(
    (run: () => unknown) => {
      setError(null);
      setPending(true);
      void Promise.resolve()
        .then(run)
        .then(() => {
          setPending(false);
          onClose();
        })
        .catch((err: unknown) => {
          setPending(false);
          setError(formatFault(parseOpenStackError(err)));
        });
    },
    [onClose],
  );

  const reset = React.useCallback(() => setError(null), []);

  return { submit, error, pending, reset };
}
