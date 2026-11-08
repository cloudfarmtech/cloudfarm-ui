import { render, screen } from "@testing-library/react";
import { describe, it, expect } from "vitest";

import { FormField } from "./FormField";

describe("FormField", () => {
  it("renders label + control, links htmlFor", () => {
    render(<FormField label="Name" htmlFor="n"><input id="n" /></FormField>);
    expect(screen.getByText("Name")).toBeInTheDocument();
    expect(screen.getByLabelText("Name")).toBeInTheDocument();
  });
  it("shows the required mark", () => {
    render(<FormField label="Name" htmlFor="n" required><input id="n" /></FormField>);
    expect(screen.getByText("*")).toBeInTheDocument();
  });
  it("renders the error with the derived id", () => {
    render(<FormField label="Name" htmlFor="n" error="Required."><input id="n" /></FormField>);
    const err = screen.getByText("Required.");
    expect(err).toHaveAttribute("id", "n-error");
  });
  it("no error node when error is undefined", () => {
    render(<FormField label="Name" htmlFor="n"><input id="n" /></FormField>);
    expect(screen.queryByText(/Required/)).not.toBeInTheDocument();
  });
  it("without htmlFor, renders a plain label with no for attribute", () => {
    render(
      <FormField label="Fixed IP" required>
        <div role="radiogroup" aria-label="Fixed IP" />
      </FormField>,
    );
    const label = screen.getByText("Fixed IP").closest("label");
    expect(label).not.toHaveAttribute("for");
  });
  it("without htmlFor, the error <p> has no id (not the literal 'undefined-error')", () => {
    render(
      <FormField label="Fixed IP" error="Required.">
        <div role="radiogroup" aria-label="Fixed IP" />
      </FormField>,
    );
    const err = screen.getByText("Required.");
    expect(err).not.toHaveAttribute("id");
  });

  it("no hint/note/icon nodes when the props are omitted", () => {
    const { container } = render(<FormField label="Name" htmlFor="n"><input id="n" /></FormField>);
    const label = screen.getByText("Name").closest("label");
    // The label owns only its own text — no note/icon spans rendered inside it.
    expect(label?.querySelectorAll("span").length).toBe(0);
    expect(label).toHaveTextContent("Name");
    // No hint <div> under the control (only the outer .field wrapper div exists).
    expect(container.querySelectorAll("div").length).toBe(1);
  });

  it("renders the hint under the control", () => {
    render(
      <FormField label="Name" htmlFor="n" hint="Must be unique.">
        <input id="n" />
      </FormField>,
    );
    expect(screen.getByText("Must be unique.")).toBeInTheDocument();
  });

  it("hint defaults to info tone (no warning/error class)", () => {
    render(
      <FormField label="Name" htmlFor="n" hint="Must be unique.">
        <input id="n" />
      </FormField>,
    );
    const hint = screen.getByText("Must be unique.");
    expect(hint.className).not.toMatch(/warning|error/i);
  });

  it("renders the hint in warning tone", () => {
    render(
      <FormField label="Source URL" htmlFor="u" hint="Internal host." tone="warning">
        <input id="u" />
      </FormField>,
    );
    const hint = screen.getByText("Internal host.");
    expect(hint.className).toMatch(/warning/i);
  });

  it("renders the hint in error tone", () => {
    render(
      <FormField label="Name" htmlFor="n" hint="Already taken as a draft." tone="error">
        <input id="n" />
      </FormField>,
    );
    const hint = screen.getByText("Already taken as a draft.");
    expect(hint.className).toMatch(/error/i);
  });

  it("tone has no effect when hint is absent", () => {
    const { container } = render(
      <FormField label="Name" htmlFor="n" tone="warning">
        <input id="n" />
      </FormField>,
    );
    // Same shape as the "props omitted" test: only the outer .field div —
    // and specifically, no warning-toned element leaked in despite `tone`.
    expect(container.querySelectorAll("div").length).toBe(1);
    expect(container.innerHTML).not.toMatch(/warning/i);
  });

  it("renders the note inline after the label text", () => {
    render(
      <FormField label="Name" htmlFor="n" note="(optional)">
        <input id="n" />
      </FormField>,
    );
    const note = screen.getByText("(optional)");
    expect(note.closest("label")).toHaveTextContent("Name(optional)");
  });

  it("renders the leading icon before the label text", () => {
    render(
      <FormField label="Name" htmlFor="n" icon={<svg data-testid="glyph" />}>
        <input id="n" />
      </FormField>,
    );
    expect(screen.getByTestId("glyph")).toBeInTheDocument();
  });

  it("links label to control via htmlFor through the composed Label", () => {
    render(<FormField label="Name" htmlFor="n"><input id="n" /></FormField>);
    expect(screen.getByLabelText("Name")).toBeInTheDocument();
  });

  // The control's aria-invalid must be LINKED to the message below it. These
  // assert FormField itself wires it, so every call site gets it for free
  // instead of having to hand-roll aria-describedby/aria-invalid per field.
  describe("a11y wiring (aria-describedby / aria-invalid)", () => {
    it("links the control to the error via aria-describedby and marks it aria-invalid", () => {
      render(<FormField label="Name" htmlFor="n" error="Required."><input id="n" /></FormField>);
      const input = screen.getByLabelText("Name");
      expect(input).toHaveAttribute("aria-describedby", "n-error");
      expect(input).toHaveAttribute("aria-invalid", "true");
    });

    it("links the control to the hint via aria-describedby", () => {
      render(
        <FormField label="Name" htmlFor="n" hint="Must be unique."><input id="n" /></FormField>,
      );
      const input = screen.getByLabelText("Name");
      expect(input).toHaveAttribute("aria-describedby", "n-hint");
      expect(input).not.toHaveAttribute("aria-invalid");
    });

    it("describes the control by BOTH hint and error when both are present", () => {
      render(
        <FormField label="Name" htmlFor="n" hint="Must be unique." error="Already taken.">
          <input id="n" />
        </FormField>,
      );
      const input = screen.getByLabelText("Name");
      expect(input.getAttribute("aria-describedby")?.split(" ")).toEqual(
        expect.arrayContaining(["n-hint", "n-error"]),
      );
    });

    it("merges with a caller-provided aria-describedby instead of clobbering it", () => {
      render(
        <FormField label="Name" htmlFor="n" error="Required.">
          <input id="n" aria-describedby="external-note" />
        </FormField>,
      );
      const input = screen.getByLabelText("Name");
      expect(input.getAttribute("aria-describedby")?.split(" ")).toEqual(
        expect.arrayContaining(["external-note", "n-error"]),
      );
    });

    it("never overrides a caller-provided aria-invalid", () => {
      render(
        <FormField label="Name" htmlFor="n" error="Required.">
          <input id="n" aria-invalid={false} />
        </FormField>,
      );
      expect(screen.getByLabelText("Name")).toHaveAttribute("aria-invalid", "false");
    });

    it("does not wire aria-describedby when there is no htmlFor (fieldset case)", () => {
      render(
        <FormField label="Fixed IP" error="Required.">
          <div role="radiogroup" aria-label="Fixed IP" />
        </FormField>,
      );
      expect(screen.getByRole("radiogroup")).not.toHaveAttribute("aria-describedby");
    });

    it("the error <p> keeps role=alert", () => {
      render(<FormField label="Name" htmlFor="n" error="Required."><input id="n" /></FormField>);
      expect(screen.getByRole("alert")).toHaveTextContent("Required.");
    });
  });
});
