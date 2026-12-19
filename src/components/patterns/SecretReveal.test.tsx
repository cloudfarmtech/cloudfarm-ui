import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { SecretReveal } from "./SecretReveal";

const base = {
  open: true,
  title: "Key pair created",
  secret: "-----BEGIN PRIVATE KEY-----\nabc123\n-----END PRIVATE KEY-----",
};

describe("SecretReveal — interlock: close X", () => {
  it("renders no close X before acknowledgement", () => {
    render(<SecretReveal {...base} onClose={() => {}} />);
    expect(screen.queryByRole("button", { name: "Close" })).not.toBeInTheDocument();
  });

  it("renders the close X after acknowledgement, and it closes", () => {
    const onClose = vi.fn();
    render(<SecretReveal {...base} onClose={onClose} />);
    fireEvent.click(screen.getByRole("checkbox"));
    const close = screen.getByRole("button", { name: "Close" });
    expect(close).toBeInTheDocument();
    fireEvent.click(close);
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe("SecretReveal — interlock: Escape", () => {
  it("does nothing on Escape before acknowledgement", () => {
    const onClose = vi.fn();
    render(<SecretReveal {...base} onClose={onClose} />);
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    expect(onClose).not.toHaveBeenCalled();
  });

  it("closes on Escape after acknowledgement", () => {
    const onClose = vi.fn();
    render(<SecretReveal {...base} onClose={onClose} />);
    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe("SecretReveal — interlock: backdrop", () => {
  it("does nothing on backdrop click before acknowledgement (default cursor)", () => {
    const onClose = vi.fn();
    const { container } = render(<SecretReveal {...base} onClose={onClose} />);
    const backdrop = container.querySelector(".backdrop, [class*='backdrop']") as HTMLElement;
    expect(backdrop).toBeTruthy();
    expect(backdrop.className).not.toMatch(/backdropOpen/);
    fireEvent.click(backdrop);
    expect(onClose).not.toHaveBeenCalled();
  });

  it("closes on backdrop click after acknowledgement (pointer cursor)", () => {
    const onClose = vi.fn();
    const { container } = render(<SecretReveal {...base} onClose={onClose} />);
    fireEvent.click(screen.getByRole("checkbox"));
    const backdrop = container.querySelector("[class*='backdrop']") as HTMLElement;
    expect(backdrop.className).toMatch(/backdropOpen/);
    fireEvent.click(backdrop);
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe("SecretReveal — interlock: Done button", () => {
  it("is disabled before acknowledgement, with an explanatory title", () => {
    render(<SecretReveal {...base} onClose={() => {}} />);
    const done = screen.getByRole("button", { name: "Done" });
    expect(done).toBeDisabled();
    expect(done).toHaveAttribute("title", "Save the secret, then check the box to continue");
  });

  it("enables after acknowledgement and fires onDone when provided", () => {
    const onClose = vi.fn();
    const onDone = vi.fn();
    render(<SecretReveal {...base} onClose={onClose} onDone={onDone} />);
    fireEvent.click(screen.getByRole("checkbox"));
    const done = screen.getByRole("button", { name: "Done" });
    expect(done).toBeEnabled();
    expect(done).not.toHaveAttribute("title");
    fireEvent.click(done);
    expect(onDone).toHaveBeenCalledTimes(1);
    expect(onClose).not.toHaveBeenCalled();
  });

  it("falls back to onClose when onDone is not passed", () => {
    const onClose = vi.fn();
    render(<SecretReveal {...base} onClose={onClose} />);
    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe("SecretReveal — copy/download stay live regardless of ack state", () => {
  it("download is clickable before acknowledgement", () => {
    const onDownload = vi.fn();
    render(<SecretReveal {...base} onClose={() => {}} onDownload={onDownload} />);
    fireEvent.click(screen.getByRole("button", { name: /download/i }));
    expect(onDownload).toHaveBeenCalledTimes(1);
  });

  it("download is clickable after acknowledgement too", () => {
    const onDownload = vi.fn();
    render(<SecretReveal {...base} onClose={() => {}} onDownload={onDownload} />);
    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.click(screen.getByRole("button", { name: /download/i }));
    expect(onDownload).toHaveBeenCalledTimes(1);
  });

  it("copy is clickable before acknowledgement", () => {
    render(<SecretReveal {...base} onClose={() => {}} />);
    const copyBtn = screen.getByRole("button", { name: /copy secret/i });
    expect(() => fireEvent.click(copyBtn)).not.toThrow();
  });

  it("the scrollable secret block is keyboard-focusable when it overflows secretMaxHeight", () => {
    // A keyboard-only user must be able to reach and scroll the secret block
    // when the PEM content exceeds the visible height — a plain <pre> with
    // overflow:auto is otherwise unreachable by keyboard (axe
    // scrollable-region-focusable).
    render(<SecretReveal {...base} onClose={() => {}} />);
    const region = screen.getByRole("region", { name: /secret \(scrollable\)/i });
    expect(region.tagName).toBe("PRE");
    expect(region).toHaveAttribute("tabindex", "0");
  });
});

describe("SecretReveal — focus management", () => {
  it("moves focus into the dialog on open", () => {
    render(<SecretReveal {...base} onClose={() => {}} />);
    const dialog = screen.getByRole("dialog");
    expect(dialog.contains(document.activeElement)).toBe(true);
  });

  it("returns focus to the opener on close", () => {
    const opener = document.createElement("button");
    opener.textContent = "opener";
    document.body.appendChild(opener);
    opener.focus();
    expect(document.activeElement).toBe(opener);

    const { rerender } = render(<SecretReveal {...base} open={false} onClose={() => {}} />);
    rerender(<SecretReveal {...base} open onClose={() => {}} />);
    expect(document.activeElement).not.toBe(opener);

    rerender(<SecretReveal {...base} open={false} onClose={() => {}} />);
    expect(document.activeElement).toBe(opener);
    document.body.removeChild(opener);
  });

  it("traps Tab within the dialog (wraps from last to first)", () => {
    render(<SecretReveal {...base} onClose={() => {}} onDownload={() => {}} />);
    fireEvent.click(screen.getByRole("checkbox")); // enables Done + Close, giving multiple focusables
    const done = screen.getByRole("button", { name: "Done" });
    done.focus();
    expect(document.activeElement).toBe(done);
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Tab" });
    // focus should wrap back to the first focusable element in the card
    expect(document.activeElement).not.toBe(done);
  });

  it("traps Shift+Tab within the dialog (wraps from first to last)", () => {
    render(<SecretReveal {...base} onClose={() => {}} onDownload={() => {}} />);
    fireEvent.click(screen.getByRole("checkbox"));
    const close = screen.getByRole("button", { name: "Close" });
    close.focus();
    expect(document.activeElement).toBe(close);
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Tab", shiftKey: true });
    expect(document.activeElement).not.toBe(close);
  });
});

describe("SecretReveal — meta rows", () => {
  it("renders label/value pairs", () => {
    render(
      <SecretReveal
        {...base}
        onClose={() => {}}
        meta={[
          { label: "Name", value: "prod-deploy" },
          { label: "Type", value: "SSH" },
        ]}
      />,
    );
    expect(screen.getByText("Name")).toBeInTheDocument();
    expect(screen.getByText("prod-deploy")).toBeInTheDocument();
    expect(screen.getByText("Type")).toBeInTheDocument();
    expect(screen.getByText("SSH")).toBeInTheDocument();
  });
});

// A one-time reveal often carries a second, re-fetchable value the operator
// also has to hand off (a volume-transfer ID beside its one-time auth key).
// That value must never wear the secret block's one-time framing — it stays a meta row
// with its own copy affordance, mono for identifiers.
describe("SecretReveal — copyable/mono meta rows", () => {
  it("renders a copyable mono meta row with its own 22px copy control, independent of the secret block", () => {
    render(
      <SecretReveal
        {...base}
        onClose={() => {}}
        meta={[{ label: "ID", value: "00000000-1111-4222-8333-444444444444", mono: true, copyable: true }]}
      />,
    );
    expect(screen.getByText("00000000-1111-4222-8333-444444444444")).toBeInTheDocument();
    const copyId = screen.getByRole("button", { name: "Copy ID" });
    expect(copyId).toBeInTheDocument();
    expect(() => fireEvent.click(copyId)).not.toThrow();
  });

  it("renders no copy control when a meta row omits `copyable`", () => {
    render(<SecretReveal {...base} onClose={() => {}} meta={[{ label: "Volume", value: "db-data-eu-01" }]} />);
    expect(screen.queryByRole("button", { name: /copy volume/i })).not.toBeInTheDocument();
  });

  it("copy accessible names lowercase a word label but preserve an acronym label, matching DetailHeader's lexicon", () => {
    render(
      <SecretReveal
        {...base}
        onClose={() => {}}
        meta={[
          { label: "Name", value: "prod-deploy", copyable: true },
          { label: "ID", value: "abc-123", copyable: true },
          { label: "API token", value: "tok-xyz", copyable: true },
        ]}
      />,
    );
    expect(screen.getByRole("button", { name: "Copy name" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Copy ID" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Copy API token" })).toBeInTheDocument();
  });
});

describe("SecretReveal — defaults", () => {
  it("applies default secretLabel, downloadLabel, doneLabel, size, secretMaxHeight when omitted", () => {
    const { container } = render(
      <SecretReveal {...base} onClose={() => {}} onDownload={() => {}} />,
    );
    expect(screen.getByText("Secret")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Download" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Done" })).toBeInTheDocument();

    const dialog = screen.getByRole("dialog") as HTMLElement;
    expect(dialog.style.maxWidth).toBe("520px");

    const pre = container.querySelector("pre") as HTMLElement;
    expect(pre.style.maxHeight).toBe("168px");
  });

  it("honors overridden secretLabel, downloadLabel, doneLabel, width, secretMaxHeight", () => {
    const { container } = render(
      <SecretReveal
        {...base}
        onClose={() => {}}
        onDownload={() => {}}
        secretLabel="Token"
        downloadLabel="Save file"
        doneLabel="Got it"
        width={480}
        secretMaxHeight={240}
      />,
    );
    expect(screen.getByText("Token")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Save file" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Got it" })).toBeInTheDocument();

    const dialog = screen.getByRole("dialog") as HTMLElement;
    expect(dialog.style.maxWidth).toBe("480px");

    const pre = container.querySelector("pre") as HTMLElement;
    expect(pre.style.maxHeight).toBe("240px");
  });
});

// The Done button carries the native `disabled` until the box is checked, so
// tabbing never reaches it and its `title` alone would be mouse-only — on the
// one dialog in the product that must not be dismissed by accident. The reason
// is already on screen (the acknowledgement sentence beside the checkbox IS what
// Done is waiting for), so what the pattern needs is the link between the two.
describe("SecretReveal — the held Done says why", () => {
  const doneButton = () => screen.getByRole("button", { name: "Done" });

  it("links the reason to the held Done with aria-describedby, not with `title` alone", () => {
    const { baseElement } = render(<SecretReveal {...base} onClose={() => {}} />);
    expect(doneButton()).toBeDisabled();
    const id = doneButton().getAttribute("aria-describedby");
    expect(id).toBeTruthy();
    const described = baseElement.querySelector(`#${CSS.escape(id as string)}`);
    expect(described).toHaveTextContent(/^Save the secret, then check the box to continue$/);
    // Not asserted with `toBeVisible()`: the card animates in, so its opening
    // frame is `opacity: 0` and jsdom never advances to the settled one (the
    // same limitation ConfirmDialog's snapshots record).
    expect(described).not.toHaveAttribute("hidden");
    expect(getComputedStyle(described as Element).display).not.toBe("none");
  });

  it("says it in a polite live region", () => {
    const { baseElement } = render(<SecretReveal {...base} onClose={() => {}} />);
    const id = doneButton().getAttribute("aria-describedby");
    const region = baseElement.querySelector(`#${CSS.escape(id as string)}`)?.closest("[aria-live]");
    expect(region).toHaveAttribute("aria-live", "polite");
    expect(region).toHaveAttribute("aria-atomic", "true");
  });

  // ONE string feeds the region and `title` alike, so the interlock can never
  // be stated two ways. The acknowledgement sentence is not the description: it
  // says what is being AGREED to, never what to do about it.
  it("states the interlock once — `title` and the description are the same string", () => {
    const { baseElement } = render(<SecretReveal {...base} onClose={() => {}} />);
    const id = doneButton().getAttribute("aria-describedby");
    const described = baseElement.querySelector(`#${CSS.escape(id as string)}`);
    expect(doneButton().getAttribute("title")).toBe(described?.textContent);
  });

  it("drops the description once acknowledged — Done is no longer held", () => {
    render(<SecretReveal {...base} onClose={() => {}} />);
    fireEvent.click(screen.getByRole("checkbox"));
    expect(doneButton()).toBeEnabled();
    expect(doneButton()).not.toHaveAttribute("aria-describedby");
    expect(doneButton()).not.toHaveAttribute("title");
  });

  it("keeps `title` as the mouse-hover affordance while held", () => {
    render(<SecretReveal {...base} onClose={() => {}} />);
    expect(doneButton()).toHaveAttribute(
      "title",
      "Save the secret, then check the box to continue",
    );
  });
});

describe("SecretReveal — focus while open and after close", () => {
  it("pulls focus that lands outside back in, and returns there on close", () => {
    const outside = document.createElement("button");
    outside.textContent = "Create key pair";
    document.body.appendChild(outside);
    const { rerender } = render(<SecretReveal {...base} open onClose={() => {}} />);
    const card = screen.getByRole("dialog");
    expect(card).toContainElement(document.activeElement as HTMLElement);

    // A dialog that closed in the same commit hands focus back to its opener.
    outside.focus();
    expect(card).toContainElement(document.activeElement as HTMLElement);

    rerender(<SecretReveal {...base} open={false} onClose={() => {}} />);
    expect(outside).toHaveFocus();
    outside.remove();
  });
});
