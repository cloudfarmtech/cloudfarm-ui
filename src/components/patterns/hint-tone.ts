// HintTone — the one severity vocabulary for every hint/note/notice slot:
// "info" | "warning" | "error". A component never declares its own union.
// `hintToneIcon` is the one place a tone maps to a glyph; a component never
// hand-picks an icon for a tone.
//
// Whether a slot shows an icon depends on WHERE it sits, not on its tone alone:
//
//   Inline annotation  Sits directly under or inside one field, row or group
//                      and describes that one thing. Text-only at every tone,
//                      never an icon: FormField.hint, FormDialog.field.hint and
//                      group.hint, ConfirmDialog.consequence and teardownHint,
//                      DialogSection.item.note, ViewDialog's per-row hint.
//   Block notice       A standalone paragraph, first in the dialog body, about
//                      the whole dialog or action. Icon (hintToneIcon) + text,
//                      always: ViewDialog.notice, GenerateDialog.notice.
//   Footer note        A small aside at the bottom of a dialog, about the whole
//                      dialog. Icon (hintToneIcon) + text for warning and
//                      error: ViewDialog.note, FormDialog.note, the
//                      useBlockedReason footer reason (always warning).
//
// FormField.error and FormDialog.field.error are not HintTone consumers: they
// are always error severity, not a tone the caller chooses.
import type { GlyphName } from "@/components/icons";

export type HintTone = "info" | "warning" | "error";

/**
 * Glyph for a block notice or footer note; inline annotations render no icon.
 * `warning` and `error` share the triangle glyph (`alert`) and differ only in
 * ink, applied by the caller's own CSS Module class.
 */
export function hintToneIcon(tone: HintTone): GlyphName {
  return tone === "info" ? "info" : "alert";
}

/**
 * ARIA role for a block-level notice (ViewDialog.notice, GenerateDialog.notice):
 * `warning` and `error` announce as `alert`, `info` carries no role.
 */
export function hintToneRole(tone: HintTone): "alert" | undefined {
  return tone === "info" ? undefined : "alert";
}
