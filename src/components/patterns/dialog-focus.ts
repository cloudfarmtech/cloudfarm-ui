/**
 * dialog-focus.ts — moving focus INSIDE a dialog on the dialog's own initiative.
 *
 * A `Combobox` opens its option panel on focus, which is right when the
 * operator tabs or clicks into it and wrong when the dialog itself put focus
 * there: the panel paints over the rest of the dialog before anything has been
 * asked of it. The marker below distinguishes the two —
 * `Combobox`'s `onFocus` reads it off the focus event and skips opening for
 * exactly that one dispatch (`components/ui/combobox.tsx`).
 *
 * Two call sites move focus this way: `DialogShell`'s opening auto-focus, and
 * `ParamDialog`'s error-focus effect, which sends focus to the field a rejected
 * submit belongs to. Both are the dialog acting, not the operator.
 */

/** The `data-*` attribute, in `dataset` (camelCase) form. */
export const DIALOG_AUTOFOCUS_MARKER = "cfDialogAutofocus";

/**
 * Focus `el` as the DIALOG rather than as the operator: a `Combobox` landed on
 * this way keeps its panel closed. The marker exists only for the duration of
 * the (synchronous) focus dispatch.
 */
export function focusAsDialog(el: HTMLElement | null | undefined): void {
  if (!el) return;
  el.dataset[DIALOG_AUTOFOCUS_MARKER] = "";
  el.focus();
  delete el.dataset[DIALOG_AUTOFOCUS_MARKER];
}
