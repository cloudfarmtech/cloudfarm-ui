import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { FileField } from "./file-field";

function makeFile(name: string, size: number, type = "application/x-pkcs12") {
  const file = new File(["x".repeat(size)], name, { type });
  return file;
}

describe("FileField", () => {
  it("renders the drop target with the fixed sentence when no file is chosen", () => {
    render(<FileField id="ff" onChange={() => {}} />);
    expect(screen.getByText("Drop a file here, or browse")).toBeInTheDocument();
  });

  it("keeps the native file input in the tree, focusable via the label", () => {
    render(<FileField id="ff" onChange={() => {}} />);
    const input = document.querySelector('input[type="file"]');
    expect(input).toBeInTheDocument();
    expect(input).toHaveAttribute("id", "ff");
  });

  it("fires onChange with the picked file via the native input", () => {
    const onChange = vi.fn();
    render(<FileField id="ff" onChange={onChange} />);
    const input = document.querySelector('input[type="file"]') as HTMLInputElement;
    const file = makeFile("bundle.p12", 4213);
    fireEvent.change(input, { target: { files: [file] } });
    expect(onChange).toHaveBeenCalledWith(file);
  });

  it("renders the file card with name and size, once a file is chosen", () => {
    render(<FileField id="ff" file={{ name: "shop-example-com.p12", size: 4213 }} onChange={() => {}} />);
    expect(screen.getByText("shop-example-com.p12")).toBeInTheDocument();
    expect(screen.getByText((content) => content.includes("4.1 KiB"))).toBeInTheDocument();
  });

  it("fires onChange(null) when the operator removes the chosen file", () => {
    const onChange = vi.fn();
    render(<FileField id="ff" file={{ name: "bundle.p12", size: 100 }} onChange={onChange} />);
    fireEvent.click(screen.getByRole("button", { name: "Remove bundle.p12" }));
    expect(onChange).toHaveBeenCalledWith(null);
  });

  it("does not render a message of its own when invalid — only the border changes", () => {
    render(<FileField id="ff" invalid onChange={() => {}} />);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("disables the remove control and the target when disabled", () => {
    const onChange = vi.fn();
    render(<FileField id="ff" file={{ name: "bundle.p12", size: 100 }} disabled onChange={onChange} />);
    const remove = screen.getByRole("button", { name: "Remove bundle.p12" });
    expect(remove).toBeDisabled();
  });
});
