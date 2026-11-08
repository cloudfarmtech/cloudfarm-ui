import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { FieldError } from "./field-error";

/**
 * Contract tests for the shared FieldError: the message renders verbatim in a
 * `role="alert"` row with the alert glyph first, and the `id` is optional.
 */
describe("FieldError", () => {
  it("renders the message text verbatim", () => {
    render(<FieldError message="MTU must be between 68 and 9000." />);
    expect(screen.getByText("MTU must be between 68 and 9000.")).toBeInTheDocument();
  });

  it("always sets role=\"alert\"", () => {
    render(<FieldError message="Name is required." />);
    expect(screen.getByRole("alert")).toBeInTheDocument();
  });

  it("id is optional and passed through when given", () => {
    const { container } = render(<FieldError id="fid-name-err" message="Name is required." />);
    const root = container.firstElementChild as HTMLElement;
    expect(root.id).toBe("fid-name-err");
  });

  it("id is omitted (no id attribute) when not given", () => {
    const { container } = render(<FieldError message="Enter a valid CIDR." />);
    const root = container.firstElementChild as HTMLElement;
    expect(root.hasAttribute("id")).toBe(false);
  });

  it("root div carries the fieldError class, icon span carries fieldErrorIcon", () => {
    const { container } = render(<FieldError message="x" />);
    const root = container.firstElementChild as HTMLElement;
    expect(root.tagName).toBe("DIV");
    expect(root.className).toContain("fieldError");
    const icon = root.firstElementChild as HTMLElement;
    expect(icon.tagName).toBe("SPAN");
    expect(icon.className).toContain("fieldErrorIcon");
  });

  it("renders the alert glyph icon before the message text", () => {
    const { container } = render(<FieldError message="Required." />);
    const root = container.firstElementChild as HTMLElement;
    expect(root.querySelector("svg")).not.toBeNull();
    expect(root.textContent).toBe("Required.");
  });
});
