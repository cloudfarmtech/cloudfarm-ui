import { render, cleanup } from "@testing-library/react";
import { describe, it, expect, afterEach } from "vitest";
import { Dialog, DialogContent, DIALOG_MAX_W } from "./dialog";

// Dialog portals its content onto document.body; cleanup() between tests
// unmounts the previous render so each query only ever sees one node.
afterEach(cleanup);

function renderContent(size?: "sm" | "md" | "lg") {
  return render(
    <Dialog open>
      <DialogContent size={size}>x</DialogContent>
    </Dialog>,
  );
}

describe("DialogContent size", () => {
  it("defaults to sm (27.5rem)", () => {
    renderContent();
    const el = document.querySelector('[data-slot="dialog-content"]')!;
    expect(el.className).toContain(DIALOG_MAX_W.sm);
  });

  it("applies the md width class", () => {
    renderContent("md");
    const el = document.querySelector('[data-slot="dialog-content"]')!;
    expect(el.className).toContain(DIALOG_MAX_W.md);
  });

  it("applies the lg width class", () => {
    renderContent("lg");
    const el = document.querySelector('[data-slot="dialog-content"]')!;
    expect(el.className).toContain(DIALOG_MAX_W.lg);
  });
});
