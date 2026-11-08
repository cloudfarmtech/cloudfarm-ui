/**
 * field-hover.render.test.tsx — the rule in `styles/field-hover.css` reaches a
 * field only if the field opts in, so this pins the opt-in.
 *
 * Separate from `field-hover.test.ts` (which pins the RULE) because these are
 * two different regressions: a rule that stops guarding a state, and a field
 * that quietly stops carrying the class — most likely by someone rewriting a
 * `className` string. Checked across every field at once for the same reason
 * `field-motion.test.ts` is: what must not drift is the AGREEMENT, and a
 * per-component test passes happily while one field in a dialog answers to the
 * pointer and its neighbour does not.
 *
 * The CertificatePicker's trigger is the one field checked elsewhere — in
 * `patterns/CertificatePicker.test.tsx`, because it needs that suite's
 * `useCertificates` mock to render a trigger at all.
 */
import * as React from "react";
import { describe, it, expect } from "vitest";
import { render } from "@testing-library/react";

import { Input } from "./input";
import { Textarea } from "./textarea";
import { Select } from "./select";
import { DatePicker } from "./date-picker";
import { Combobox } from "./combobox";
import { PasswordField } from "./password-field";

/** The bordered element in each field: the thing whose hairline lifts. */
const FIELDS = [
  { name: "Input", ui: <Input aria-label="f" />, role: "textbox" },
  { name: "Input (mono)", ui: <Input aria-label="f" mono />, role: "textbox" },
  { name: "Input (numeric)", ui: <Input aria-label="f" numeric />, role: "textbox" },
  { name: "Input (search)", ui: <Input aria-label="f" type="search" />, role: "searchbox" },
  { name: "Textarea", ui: <Textarea aria-label="f" />, role: "textbox" },
  {
    name: "Select",
    ui: (
      <Select aria-label="f">
        <option value="a">a</option>
      </Select>
    ),
    role: "combobox",
  },
  {
    name: "DatePicker trigger",
    ui: <DatePicker aria-label="f" value="" onChange={() => {}} />,
    role: "button",
  },
  { name: "Combobox", ui: <Combobox aria-label="f" options={[]} onChange={() => {}} />, role: "combobox" },
] as const;

describe("form field hover — every field opts in", () => {
  it.each(FIELDS)("$name carries cf-field", ({ ui, role }) => {
    const { getByRole } = render(ui);
    expect(getByRole(role).className).toContain("cf-field");
  });
});

/**
 * A composite field answers to the pointer AS ONE OBJECT. Its reveal/clear
 * controls are absolutely positioned SIBLINGS of the input, not descendants —
 * so the input's own `:hover` drops the moment the pointer crosses onto one,
 * and the border would flicker off halfway across the field's own box. The
 * shell is what carries the hover for the whole visual container, which is why
 * its presence is worth a test of its own.
 */
describe("composite fields — the shell carries the hover", () => {
  it("PasswordField wraps its input and reveal toggle in a shell", () => {
    const { getByLabelText, container } = render(
      <PasswordField aria-describedby={undefined} value="" onChange={() => {}} />,
    );
    const shell = container.querySelector(".cf-field-shell");
    expect(shell).not.toBeNull();
    // Both the field and the control that overlays it live inside it.
    expect(shell!.querySelector("input")).not.toBeNull();
    expect(shell!.contains(getByLabelText("Show password"))).toBe(true);
  });

  it("DatePicker wraps its trigger and clear button in a shell", () => {
    const { getByLabelText, container } = render(
      <DatePicker aria-label="f" value="2026-08-31T10:00" onChange={() => {}} clearable />,
    );
    const shell = container.querySelector(".cf-field-shell");
    expect(shell).not.toBeNull();
    expect(shell!.contains(getByLabelText("Clear"))).toBe(true);
  });

  it("Combobox wraps its input and clear button in a shell", () => {
    const { getByLabelText, container } = render(
      <Combobox
        aria-label="f"
        options={[{ value: "a", label: "a" }]}
        value="a"
        onChange={() => {}}
        clearable
      />,
    );
    const shell = container.querySelector(".cf-field-shell");
    expect(shell).not.toBeNull();
    expect(shell!.querySelector("input")).not.toBeNull();
    expect(shell!.contains(getByLabelText("Clear selection"))).toBe(true);
  });
});
