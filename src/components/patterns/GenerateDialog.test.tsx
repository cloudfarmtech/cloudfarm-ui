import { describe, it, expect, vi } from "vitest";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { GenerateDialog } from "./GenerateDialog";
import { Glyph } from "@/components/icons";

const LINK = "https://gw.example.net:8080/files/q3.pdf?X-Amz-Signature=abc";

function open(props: Partial<React.ComponentProps<typeof GenerateDialog>> = {}) {
  return render(
    <GenerateDialog
      open
      onClose={vi.fn()}
      verb="Share"
      resourceType="share link"
      subject="q3.pdf"
      {...props}
    />,
  );
}

describe("GenerateDialog", () => {
  it("titles itself with the SUBJECT, the type beside it", () => {
    // The operator identifies the dialog by what it is generating FOR.
    open();

    expect(screen.getByRole("heading", { name: /q3\.pdf/ })).toBeInTheDocument();
  });

  it("falls back to verb + type when there is no subject", () => {
    open({ subject: undefined });

    expect(screen.getByRole("heading", { name: /Share share link/i })).toBeInTheDocument();
  });

  describe("the choose stage", () => {
    it("offers the one decision and the generate action", async () => {
      const onGenerate = vi.fn();
      open({
        choice: { label: "Link expires in", id: "exp", control: <select id="exp" /> },
        generateLabel: "Create link",
        onGenerate,
      });

      expect(screen.getByLabelText("Link expires in")).toBeInTheDocument();
      await userEvent.click(screen.getByRole("button", { name: "Create link" }));
      expect(onGenerate).toHaveBeenCalledOnce();
    });

    it("shows no value, because none exists yet", () => {
      open({ choice: { label: "Expires in" }, value: LINK });

      expect(screen.queryByDisplayValue(LINK)).not.toBeInTheDocument();
    });

    it("states what the value will permit BEFORE it is minted", () => {
      open({
        notice: "Anyone with the link can download this object until it expires.",
        noticeTone: "warning",
      });

      expect(screen.getByText(/Anyone with the link/)).toBeInTheDocument();
    });

    it("locks every control while the request is away", () => {
      open({ pending: true, choice: { label: "Expires in" } });

      for (const button of screen.getAllByRole("button")) {
        expect(button).toBeDisabled();
      }
    });
  });

  describe("the result stage", () => {
    it("shows the value as a read-only FIELD in the same stack", () => {
      // Not a muted panel: the result stage is the choose stage with one more
      // field under it, so nothing moves when the value arrives — and a field
      // stays selectable, which a panel is not.
      open({ stage: "result", value: LINK, valueLabel: "Share link" });

      const field = screen.getByDisplayValue(LINK);
      expect(field).toHaveAttribute("readonly");
    });

    it("WITHDRAWS the generate action, so a second press cannot mint a second value", () => {
      // Minting again would quietly invalidate the link already copied.
      open({ stage: "result", value: LINK, generateLabel: "Create link" });

      expect(screen.queryByRole("button", { name: "Create link" })).not.toBeInTheDocument();
    });

    it("offers no second dismiss beside the copy action", () => {
      // A "Done" button next to "Copy" invites leaving without the value.
      open({ stage: "result", value: LINK });

      expect(screen.queryByRole("button", { name: "Cancel" })).not.toBeInTheDocument();
    });

    it("says Copied once the value has been taken", async () => {
      Object.assign(navigator, { clipboard: { writeText: vi.fn().mockResolvedValue(undefined) } });
      open({ stage: "result", value: LINK, copyLabel: "Copy link" });

      await userEvent.click(screen.getByRole("button", { name: /Copy link/ }));
      expect(await screen.findByRole("button", { name: /Copied/ })).toBeInTheDocument();
    });

    it("never says Copied when the clipboard refuses the one-time value", async () => {
      const writeText = vi.fn().mockRejectedValue(new Error("denied"));
      Object.assign(navigator, { clipboard: { writeText } });
      open({ stage: "result", value: LINK, copyLabel: "Copy link" });

      await userEvent.click(screen.getByRole("button", { name: /Copy link/ }));
      await waitFor(() => expect(writeText).toHaveBeenCalled());
      await act(async () => {});
      expect(screen.queryByRole("button", { name: /Copied/ })).not.toBeInTheDocument();
      expect(screen.getByRole("button", { name: /Copy link/ })).toBeInTheDocument();
    });

    it("repeats the honesty sentence under the value", () => {
      open({
        stage: "result",
        value: LINK,
        notice: "It can’t be revoked on its own once you have shared it.",
      });

      expect(screen.getByText(/can’t be revoked/)).toBeInTheDocument();
    });

    it("copies the value", async () => {
      const writeText = vi.fn().mockResolvedValue(undefined);
      Object.assign(navigator, { clipboard: { writeText } });

      open({ stage: "result", value: LINK, copyLabel: "Copy link" });
      await userEvent.click(screen.getByRole("button", { name: /Copy link/ }));

      expect(writeText).toHaveBeenCalledWith(LINK);
    });
  });

  it("keeps the choose stage intact when generation failed, so it can be retried", () => {
    open({
      error: "The link couldn’t be created.",
      choice: { label: "Expires in", id: "e", control: <select id="e" /> },
      generateLabel: "Create link",
    });

    expect(screen.getByRole("alert")).toHaveTextContent("The link couldn’t be created.");
    expect(screen.getByRole("button", { name: "Create link" })).toBeInTheDocument();
  });

  it("renders the subject it is generating for as a read-only field", () => {
    open({ context: [{ label: "Object", value: "reports/q3.pdf", mono: true }] });

    const field = screen.getByDisplayValue("reports/q3.pdf");
    expect(field).toHaveAttribute("readonly");
  });

  it("puts the honesty sentence ABOVE the fields, not under them", () => {
    // It states what the value will permit BEFORE the operator chooses, so it
    // has to be read on the way in rather than found underneath.
    open({
      notice: "Anyone with the link can download it.",
      context: [{ label: "Object", value: "files/q3.pdf" }],
    });

    const notice = screen.getByText("Anyone with the link can download it.");
    const field = screen.getByDisplayValue("files/q3.pdf");
    expect(notice.compareDocumentPosition(field) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("does not still say Copied on a later open — a fresh mount, not a stale label", async () => {
    // `copied` is reset by remounting the dialog body on every open, not by an
    // effect keyed on `open`; this pins that guarantee.
    Object.assign(navigator, { clipboard: { writeText: vi.fn().mockResolvedValue(undefined) } });
    const { rerender } = open({ stage: "result", value: LINK, copyLabel: "Copy link" });

    await userEvent.click(screen.getByRole("button", { name: /Copy link/ }));
    expect(screen.getByRole("button", { name: /Copied/ })).toBeInTheDocument();

    rerender(
      <GenerateDialog
        open={false}
        onClose={vi.fn()}
        verb="Share"
        resourceType="share link"
        subject="q3.pdf"
        stage="result"
        value={LINK}
        copyLabel="Copy link"
      />,
    );
    rerender(
      <GenerateDialog
        open
        onClose={vi.fn()}
        verb="Share"
        resourceType="share link"
        subject="q3.pdf"
        stage="result"
        value={LINK}
        copyLabel="Copy link"
      />,
    );

    expect(screen.getByRole("button", { name: "Copy link" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Copied/ })).not.toBeInTheDocument();
  });
});

describe("GenerateDialog — notice tone icon", () => {
  it("renders the same triangle glyph as ViewDialog's warning notice, not the circle", () => {
    render(
      <GenerateDialog
        open
        onClose={() => {}}
        resourceType="Application credential"
        notice="This secret is shown once."
        noticeTone="warning"
      />,
    );
    // hintToneIcon("warning") === "alert" (the triangle), not "alertState"
    // (the circle). Both set role=alert and render 2 SVGs, so a role/count
    // check alone would NOT catch a swap. We verify the actual path data
    // instead — against the "alert" glyph rendered directly, not a hardcoded
    // literal, so an icon-library change updates both sides together.
    expect(screen.getByRole("alert")).toHaveTextContent("This secret is shown once.");

    const { container: reference } = render(<Glyph name="alert" size={16} strokeWidth={1.8} />);
    const referencePath = reference.querySelector("svg path");
    expect(referencePath).toHaveAttribute("d");

    // Scoped to the notice icon specifically: assert triangle, not circle.
    const noticeIcon = document.querySelector('[class*="noticeIcon"]');
    const path = noticeIcon?.querySelector("svg path");
    // alert (triangle path) — not alertState (circle)
    expect(path).toHaveAttribute("d", referencePath?.getAttribute("d"));
  });

  it("notice defaults to info tone", () => {
    render(
      <GenerateDialog
        open
        onClose={() => {}}
        resourceType="Application credential"
        notice="Anyone with this link can use it."
      />,
    );
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("notice renders in error tone with role=alert", () => {
    render(
      <GenerateDialog
        open
        onClose={() => {}}
        resourceType="Application credential"
        notice="Generation is not currently possible."
        noticeTone="error"
      />,
    );
    expect(screen.getByRole("alert")).toHaveTextContent("Generation is not currently possible.");
  });
});
