// HintTone — the one severity vocabulary for every hint/note/notice slot in
// the pattern layer: "info" | "warning" | "error". A component never declares
// its own union. `hintToneIcon` is the one place a tone maps to a glyph; a
// component never hand-picks an icon for a tone.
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
//                      error: ViewDialog.note, FormDialog.note. ViewDialog.note
//                      also accepts "unavailable" (not a severity: the action
//                      is not offered at all), layered on top as
//                      `HintTone | "unavailable"` and not part of this type.
//
// FormField.error and FormDialog.field.error are not HintTone consumers: they
// are always error severity, not a tone the caller chooses.
import type { GlyphName } from "@/components/icons";

export type HintTone = "info" | "warning" | "error";

/**
 * Icon for a block-level notice (ViewDialog.notice, GenerateDialog.notice) or
 * a footer note (ViewDialog.note, FormDialog.note). Never call this for an
 * inline annotation (FormField.hint, FormDialog.field.hint/group.hint,
 * ConfirmDialog.consequence/teardownHint, DialogSection.item.note, or
 * ViewDialog's per-row hint) — those render text-only, at any tone.
 *
 * `warning` and `error` share the same triangle glyph (`alert`; circle-alert
 * marks state, triangle-alert marks risk or warning) and differ only in ink,
 * applied by the caller's own CSS Module class. This function returns a glyph
 * name, never a colour.
 */
export function hintToneIcon(tone: HintTone): GlyphName {
  return tone === "info" ? "info" : "alert";
}
