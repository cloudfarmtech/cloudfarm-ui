import { fireEvent, render, screen, within } from "@testing-library/react";
import axe from "axe-core";
import * as React from "react";
import { describe, expect, it, vi } from "vitest";
import { Combobox, type ComboboxOptionGroup } from "./combobox";

const OPTIONS = [
  { value: "innodb_buffer_pool_size", label: "innodb_buffer_pool_size" },
  { value: "max_connections", label: "max_connections" },
  { value: "wait_timeout", label: "wait_timeout" },
];

/** Controlled host, so the test sees what a real consuming form sees. */
function Host({ onChange }: { onChange: (v: string) => void }) {
  const [value, setValue] = React.useState("");
  return (
    <Combobox
      label="Parameter"
      value={value}
      options={OPTIONS}
      onChange={(v) => {
        setValue(v);
        onChange(v);
      }}
    />
  );
}

describe("Combobox option click", () => {
  it("commits the value and closes the panel", () => {
    const onChange = vi.fn();
    render(<Host onChange={onChange} />);

    const input = screen.getByLabelText("Parameter");
    fireEvent.click(input);
    fireEvent.change(input, { target: { value: "max_conn" } });

    fireEvent.click(screen.getByRole("option", { name: "max_connections" }));

    expect(onChange).toHaveBeenCalledWith("max_connections");
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
    expect(input).toHaveValue("max_connections");
  });

  it("does not re-open when focus returns to the input after a commit", () => {
    const onChange = vi.fn();
    render(<Host onChange={onChange} />);

    const input = screen.getByLabelText("Parameter");
    fireEvent.click(input);
    fireEvent.click(screen.getByRole("option", { name: "wait_timeout" }));
    // A focus-managing ancestor (Radix Dialog's focus scope) restores focus to
    // the field after the portaled listbox unmounts. That must not re-open it.
    fireEvent.focus(input);

    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
    expect(input).toHaveValue("wait_timeout");
  });
});

/* ---------------------------------------------------------------------------
 * The ARIA contract. This is a SHARED pattern, so it is proved once here rather
 * than at each call site.
 * ------------------------------------------------------------------------ */

const GROUPED: ComboboxOptionGroup[] = [
  {
    label: "General purpose",
    options: [
      { value: "m1.small", label: "m1.small", description: "1 vCPU · 2 GB" },
      { value: "m1.large", label: "m1.large", description: "4 vCPU · 8 GB" },
    ],
  },
  {
    label: "Memory optimised",
    options: [{ value: "r1.big", label: "r1.big", description: "8 vCPU · 64 GB", disabled: true }],
  },
];

/** Only the structural ARIA rules — jsdom computes no layout, so contrast and
 *  anything geometric would be noise, and colour-contrast is the one rule this
 *  product exempts anyway (CONTRIBUTING.md, "Accessibility baseline"). */
async function structuralViolations() {
  const results = await axe.run(document.body, {
    runOnly: {
      type: "rule",
      values: [
        "aria-required-children",
        "aria-required-parent",
        "aria-required-attr",
        "aria-allowed-attr",
        "aria-allowed-role",
        "aria-valid-attr-value",
        "aria-valid-attr",
        "aria-input-field-name",
        "duplicate-id-aria",
      ],
    },
  });
  return results.violations.map((v) => v.id + ": " + v.nodes.map((n) => n.html).join(" | "));
}

describe("Combobox ARIA structure", () => {
  it("is a role=combobox input pointing at a role=listbox of role=option rows", () => {
    render(<Host onChange={() => {}} />);
    const input = screen.getByRole("combobox", { name: "Parameter" });

    // Closed: collapsed, and controlling nothing that exists.
    expect(input).toHaveAttribute("aria-expanded", "false");
    expect(input).not.toHaveAttribute("aria-controls");
    expect(input).not.toHaveAttribute("aria-activedescendant");
    expect(input).toHaveAttribute("aria-autocomplete", "list");

    fireEvent.click(input);
    const listbox = screen.getByRole("listbox");
    expect(input).toHaveAttribute("aria-expanded", "true");
    expect(input.getAttribute("aria-controls")).toBe(listbox.id);

    const opts = within(listbox).getAllByRole("option");
    expect(opts).toHaveLength(3);
    for (const o of opts) {
      expect(o.id).toBeTruthy();
      expect(o).toHaveAttribute("aria-selected");
      expect(o.tagName).not.toBe("BUTTON");
    }
    // Every option id is unique.
    expect(new Set(opts.map((o) => o.id)).size).toBe(opts.length);
  });

  it("marks only the chosen row aria-selected, and a closed row aria-disabled", () => {
    render(
      <Combobox label="Flavor" value="m1.large" options={GROUPED} onChange={() => {}} />,
    );
    fireEvent.click(screen.getByRole("combobox", { name: "Flavor" }));

    expect(screen.getByRole("option", { name: /m1\.large/ })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(screen.getByRole("option", { name: /m1\.small/ })).toHaveAttribute(
      "aria-selected",
      "false",
    );
    expect(screen.getByRole("option", { name: /r1\.big/ })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
  });

  it("carries an option group as a role=group, never a bare heading among the rows", () => {
    render(<Combobox label="Flavor" options={GROUPED} onChange={() => {}} />);
    fireEvent.click(screen.getByRole("combobox", { name: "Flavor" }));

    const groups = screen.getAllByRole("group");
    expect(groups.map((g) => g.getAttribute("aria-label"))).toEqual([
      "General purpose",
      "Memory optimised",
    ]);
    expect(within(groups[0]).getAllByRole("option")).toHaveLength(2);
  });

  it("keeps the no-matches line out of the listbox — it is not a choosable row", () => {
    render(<Host onChange={() => {}} />);
    const input = screen.getByRole("combobox", { name: "Parameter" });
    fireEvent.click(input);
    fireEvent.change(input, { target: { value: "zzz-nothing" } });

    expect(screen.getByText(/No matches/)).toBeInTheDocument();
    expect(within(screen.getByRole("listbox")).queryAllByRole("option")).toHaveLength(0);
  });

  it("generates a unique id per instance, so two unlabelled pickers never collide", () => {
    const { container } = render(
      <>
        <Combobox placeholder="First" options={OPTIONS} onChange={() => {}} />
        <Combobox placeholder="Second" options={OPTIONS} onChange={() => {}} />
      </>,
    );
    const ids = Array.from(container.querySelectorAll("input")).map((i) => i.id);
    expect(ids).toHaveLength(2);
    expect(ids[0]).toBeTruthy();
    expect(ids[0]).not.toBe(ids[1]);
  });

  it("takes an accessible name from aria-label when the caller draws its own label", () => {
    render(<Combobox aria-label="Network" options={OPTIONS} onChange={() => {}} />);
    const input = screen.getByRole("combobox", { name: "Network" });
    fireEvent.click(input);
    expect(screen.getByRole("listbox", { name: "Network" })).toBeInTheDocument();
  });
});

describe("Combobox searchText filter", () => {
  // A `description` React element stringifies to the constant "[object
  // Object]" (Object.prototype.toString — it never renders the element or
  // reads its children), so an option that needs richer markup than plain
  // text must carry its own `searchText` for the filter to see.
  const OPTS = [
    {
      value: "a",
      label: "shop.example.com",
      description: <span>web-bundle · <b>Expired</b></span>,
      searchText: "web-bundle shop.example.com",
    },
    { value: "b", label: "other.example.com", description: "no-badge-bundle" },
  ];

  it("matches an option on its searchText even though description is not a string", () => {
    render(<Combobox aria-label="Certificate" options={OPTS} onChange={() => {}} />);
    const input = screen.getByRole("combobox", { name: "Certificate" });
    fireEvent.click(input);
    fireEvent.change(input, { target: { value: "web-bundle" } });

    expect(screen.getByRole("option", { name: /shop\.example\.com/ })).toBeInTheDocument();
    expect(screen.queryByRole("option", { name: /other\.example\.com/ })).not.toBeInTheDocument();
  });

  it("still filters on a plain string description when searchText is omitted", () => {
    render(<Combobox aria-label="Certificate" options={OPTS} onChange={() => {}} />);
    const input = screen.getByRole("combobox", { name: "Certificate" });
    fireEvent.click(input);
    fireEvent.change(input, { target: { value: "no-badge-bundle" } });

    expect(screen.getByRole("option", { name: /other\.example\.com/ })).toBeInTheDocument();
    expect(screen.queryByRole("option", { name: /shop\.example\.com/ })).not.toBeInTheDocument();
  });
});

describe("Combobox keyboard", () => {
  it("arrows the active option without moving DOM focus off the input", () => {
    render(<Host onChange={() => {}} />);
    const input = screen.getByRole("combobox", { name: "Parameter" });
    input.focus();
    fireEvent.click(input);

    fireEvent.keyDown(input, { key: "ArrowDown" });
    const opts = screen.getAllByRole("option");
    expect(input).toHaveAttribute("aria-activedescendant", opts[0].id);
    expect(document.activeElement).toBe(input);

    fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(input).toHaveAttribute("aria-activedescendant", opts[1].id);

    fireEvent.keyDown(input, { key: "ArrowUp" });
    expect(input).toHaveAttribute("aria-activedescendant", opts[0].id);

    fireEvent.keyDown(input, { key: "End" });
    expect(input).toHaveAttribute("aria-activedescendant", opts[2].id);

    fireEvent.keyDown(input, { key: "Home" });
    expect(input).toHaveAttribute("aria-activedescendant", opts[0].id);
    expect(document.activeElement).toBe(input);
  });

  it("commits the active option on Enter", () => {
    const onChange = vi.fn();
    render(<Host onChange={onChange} />);
    const input = screen.getByRole("combobox", { name: "Parameter" });
    fireEvent.click(input);

    fireEvent.keyDown(input, { key: "ArrowDown" });
    fireEvent.keyDown(input, { key: "ArrowDown" });
    fireEvent.keyDown(input, { key: "Enter" });

    expect(onChange).toHaveBeenCalledWith("max_connections");
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
  });

  it("leaves Enter to the enclosing form until the operator acts in the picker", () => {
    // Every dialog focuses its first control, which opens this panel unasked. If
    // that alone armed a row, the operator's first Enter would be eaten by the
    // picker instead of submitting the form.
    const onChange = vi.fn();
    render(
      <Combobox label="Parameter" value="wait_timeout" options={OPTIONS} onChange={onChange} />,
    );
    const input = screen.getByRole("combobox", { name: "Parameter" });
    fireEvent.click(input);
    expect(screen.getByRole("listbox")).toBeInTheDocument();
    expect(input).not.toHaveAttribute("aria-activedescendant");

    // fireEvent returns false when the handler called preventDefault.
    expect(fireEvent.keyDown(input, { key: "Enter" })).toBe(true);
    expect(onChange).not.toHaveBeenCalled();

    // Once a row IS armed, Enter belongs to the picker.
    fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(fireEvent.keyDown(input, { key: "Enter" })).toBe(false);
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it("skips a closed option while arrowing and refuses to commit it", () => {
    const onChange = vi.fn();
    render(<Combobox label="Flavor" options={GROUPED} onChange={onChange} />);
    const input = screen.getByRole("combobox", { name: "Flavor" });
    fireEvent.click(input);

    fireEvent.keyDown(input, { key: "End" });
    // r1.big is the last row but it is closed — End lands on the last OPEN row.
    expect(input).toHaveAttribute(
      "aria-activedescendant",
      screen.getByRole("option", { name: /m1\.large/ }).id,
    );
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onChange).toHaveBeenCalledWith("m1.large");
  });

  it("closes on Escape, leaves focus on the input, and drops aria-activedescendant", () => {
    render(<Host onChange={() => {}} />);
    const input = screen.getByRole("combobox", { name: "Parameter" });
    input.focus();
    fireEvent.click(input);
    fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(input).toHaveAttribute("aria-activedescendant");

    fireEvent.keyDown(input, { key: "Escape" });

    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
    expect(input).toHaveAttribute("aria-expanded", "false");
    expect(input).not.toHaveAttribute("aria-activedescendant");
    expect(document.activeElement).toBe(input);
  });

  it("re-opens on ArrowDown straight after a commit — the re-open cooldown is the pointer path's", () => {
    render(<Host onChange={() => {}} />);
    const input = screen.getByRole("combobox", { name: "Parameter" });
    fireEvent.click(input);
    fireEvent.click(screen.getByRole("option", { name: "wait_timeout" }));
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();

    fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(screen.getByRole("listbox")).toBeInTheDocument();
  });

  it("never names an option the filter has just removed", () => {
    render(<Host onChange={() => {}} />);
    const input = screen.getByRole("combobox", { name: "Parameter" });
    fireEvent.click(input);
    fireEvent.keyDown(input, { key: "End" });
    const before = input.getAttribute("aria-activedescendant");
    expect(before).toBeTruthy();

    fireEvent.change(input, { target: { value: "max_conn" } });
    const now = input.getAttribute("aria-activedescendant");
    expect(document.getElementById(now as string)).toBeInTheDocument();
    expect(screen.getAllByRole("option")).toHaveLength(1);
  });
});

/* axe itself, on the real DOM — the popup is portaled to <body>, so the sweep
 * must run against the document, not the RTL container, or it would sweep an
 * empty subtree and hand back a false pass. */
describe("Combobox axe sweep", () => {
  // Negative control: the checks below only mean something if the sweep can
  // still SEE the defect they guard against: buttons directly under a listbox.
  it("reports a listbox whose rows are buttons", async () => {
    render(
      <div role="listbox">
        <button type="button">data-vol — 1 GiB · Available</button>
        <button type="button">scratch — 10 GiB · In-use</button>
      </div>,
    );
    const found = await structuralViolations();
    expect(found.join("\n")).toContain("aria-required-children");
  });

  it("has no structural ARIA violation with the flat list open", async () => {
    render(<Host onChange={() => {}} />);
    fireEvent.click(screen.getByRole("combobox", { name: "Parameter" }));
    expect(screen.getByRole("listbox")).toBeInTheDocument();
    expect(await structuralViolations()).toEqual([]);
  });

  it("has no structural ARIA violation with grouped options, a selection and an active row", async () => {
    render(
      <Combobox label="Flavor" required value="m1.large" options={GROUPED} onChange={() => {}} />,
    );
    const input = screen.getByRole("combobox", { name: "Flavor" });
    fireEvent.click(input);
    fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(input).toHaveAttribute("aria-activedescendant");
    expect(await structuralViolations()).toEqual([]);
  });

  it("has no structural ARIA violation when nothing matches", async () => {
    render(<Combobox aria-label="Network" options={OPTIONS} onChange={() => {}} />);
    const input = screen.getByRole("combobox", { name: "Network" });
    fireEvent.click(input);
    fireEvent.change(input, { target: { value: "zzz-nothing" } });
    expect(await structuralViolations()).toEqual([]);
  });

  it("has no structural ARIA violation with two unlabelled instances on one page", async () => {
    render(
      <>
        <Combobox aria-label="First" options={OPTIONS} onChange={() => {}} />
        <Combobox aria-label="Second" options={OPTIONS} onChange={() => {}} />
      </>,
    );
    fireEvent.click(screen.getByRole("combobox", { name: "Second" }));
    expect(await structuralViolations()).toEqual([]);
  });
});

/*
 * The panel scrolls itself, because a modal dialog will not let the browser
 * do it: Radix's Dialog locks page scroll with `react-remove-scroll`, whose
 * only exemption is the dialog content node, and this panel is portaled to
 * <body>, outside it — so without the handler every wheel event over the list
 * is `preventDefault()`ed and a long catalogue cannot be reached with a mouse
 * at all. jsdom has no layout, so the overflow is stubbed; the real lock is
 * exercised in e2e/database-configurations-detail.spec.ts.
 */
describe("Combobox panel wheel scrolling", () => {
  /** Give the portaled panel a scrollable geometry jsdom won't compute. */
  function stubOverflow(panel: HTMLElement, { scrollHeight = 600, clientHeight = 320 } = {}) {
    Object.defineProperty(panel, "scrollHeight", { value: scrollHeight, configurable: true });
    Object.defineProperty(panel, "clientHeight", { value: clientHeight, configurable: true });
  }

  /** The scroll container is the panel the listbox sits in. */
  function openPanel() {
    render(<Host onChange={vi.fn()} />);
    fireEvent.click(screen.getByLabelText("Parameter"));
    const panel = screen.getByRole("listbox").parentElement as HTMLElement;
    expect(panel).not.toBeNull();
    return panel;
  }

  it("scrolls the list by the wheel delta and consumes the event", () => {
    const panel = openPanel();
    stubOverflow(panel);

    const wheel = new WheelEvent("wheel", { deltaY: 120, bubbles: true, cancelable: true });
    panel.dispatchEvent(wheel);

    expect(panel.scrollTop).toBe(120);
    // Consumed, so the scroll lock's own preventDefault has nothing left to
    // stop — the list has already moved.
    expect(wheel.defaultPrevented).toBe(true);
  });

  it("clamps at the end of the list and lets that wheel through", () => {
    const panel = openPanel();
    stubOverflow(panel);
    panel.scrollTop = 280;

    const wheel = new WheelEvent("wheel", { deltaY: 120, bubbles: true, cancelable: true });
    panel.dispatchEvent(wheel);

    expect(panel.scrollTop).toBe(280);
    // Nothing was consumed, so a page scroll still closes the panel.
    expect(wheel.defaultPrevented).toBe(false);
  });

  it("leaves a panel with nothing to scroll alone", () => {
    const panel = openPanel();
    stubOverflow(panel, { scrollHeight: 120, clientHeight: 320 });

    const wheel = new WheelEvent("wheel", { deltaY: 120, bubbles: true, cancelable: true });
    panel.dispatchEvent(wheel);

    expect(panel.scrollTop).toBe(0);
    expect(wheel.defaultPrevented).toBe(false);
  });
});

describe("Combobox opening — WAI-ARIA combobox pattern", () => {
  it("stays closed when focus alone lands on it (Tab, a dialog's auto-focus)", () => {
    render(<Combobox label="Parameter" options={OPTIONS} onChange={() => {}} />);
    const input = screen.getByRole("combobox", { name: "Parameter" });
    input.focus();
    fireEvent.focus(input);
    expect(input).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
  });

  it.each([
    ["a click", (el: HTMLElement) => fireEvent.click(el)],
    ["typing", (el: HTMLElement) => fireEvent.change(el, { target: { value: "w" } })],
    ["ArrowDown", (el: HTMLElement) => fireEvent.keyDown(el, { key: "ArrowDown" })],
  ])("opens on %s", (_how, act) => {
    render(<Combobox label="Parameter" options={OPTIONS} onChange={() => {}} />);
    const input = screen.getByRole("combobox", { name: "Parameter" });
    act(input);
    expect(screen.getByRole("listbox")).toBeInTheDocument();
  });
});
