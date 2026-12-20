import { describe, expect, it } from "vitest";

import { TagField } from "@/components/ui/tag-field";

import * as FormDialogModule from "./FormDialog";
import { ChoiceList } from "./ChoiceList";
import { NumberStepper } from "./NumberStepper";
import { PickerState } from "./PickerState";
import { RepeatRows } from "./RepeatRows";
import type {
  ChoiceListOption,
  FormDialogField,
  FormDialogGroup,
  FormDialogProps,
} from "./FormDialog";

// Compile-time check: the types stay importable from the FormDialog path.
export type FormDialogTypeSurface = [
  ChoiceListOption,
  FormDialogField,
  FormDialogGroup,
  FormDialogProps,
];

describe("FormDialog public surface", () => {
  it("exports exactly the documented values", async () => {
    const exported = await import("./FormDialog");
    expect(Object.keys(exported).sort()).toEqual([
      "ChoiceList",
      "FormDialog",
      "NumberStepper",
      "PickerState",
      "RepeatRows",
      "TagField",
    ]);
  });

  it("re-exports each control from its own file", () => {
    expect(FormDialogModule.PickerState).toBe(PickerState);
    expect(FormDialogModule.RepeatRows).toBe(RepeatRows);
    expect(FormDialogModule.NumberStepper).toBe(NumberStepper);
    expect(FormDialogModule.ChoiceList).toBe(ChoiceList);
    expect(FormDialogModule.TagField).toBe(TagField);
  });
});
