import { render, screen } from "@testing-library/react";
import { describe, it, expect } from "vitest";

import { FieldRow } from "./FieldRow";

describe("FieldRow", () => {
  it("renders the label and value", () => {
    render(<FieldRow label="Status"><span>Available</span></FieldRow>);
    expect(screen.getByText("Status")).toBeInTheDocument();
    expect(screen.getByText("Available")).toBeInTheDocument();
  });
  it("renders with no children (empty value slot)", () => {
    render(<FieldRow label="Empty" />);
    expect(screen.getByText("Empty")).toBeInTheDocument();
  });
});
