import { act, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { DetailHeader } from "./DetailHeader";

describe("DetailHeader — structure + status", () => {
  it("renders icon + full title text + status inside header > headerMain > titleRow; title attr equals full name", () => {
    const { container } = render(
      <DetailHeader
        icon={<svg data-testid="res-icon" />}
        title="web-prod-01"
        statusKind="success"
        statusLabel="Active"
        id="a1b2c3d4"
        idNoun="instance"
      />,
    );
    const header = container.firstElementChild as HTMLElement;
    expect(header.className).toContain("header");
    const headerMain = header.querySelector('[class*="headerMain"]');
    expect(headerMain).not.toBeNull();
    const titleRow = headerMain?.querySelector('[class*="titleRow"]');
    expect(titleRow).not.toBeNull();
    expect(titleRow?.querySelector('[data-testid="res-icon"]')).not.toBeNull();

    const heading = screen.getByRole("heading", { level: 1 });
    expect(heading.getAttribute("title")).toBe("web-prod-01");
    expect(heading.textContent).toBe("web-prod-01");

    expect(screen.getByText("Active")).toBeTruthy();
  });

  it("omits the status indicator when statusKind/statusLabel are absent", () => {
    render(<DetailHeader icon={<svg />} title="t" id="x" idNoun="instance" />);
    expect(screen.queryByText("Active")).toBeNull();
  });

  it("statusSlot overrides statusKind/statusLabel/statusNote entirely — for a resource whose header carries more than one status axis (e.g. Load Balancers' operating+provisioning pair)", () => {
    render(
      <DetailHeader
        icon={<svg />}
        title="lb-prod-web"
        statusKind="success"
        statusLabel="Active"
        statusSlot={<span data-testid="dual-status">Online · Updating</span>}
        id="x"
        idNoun="load balancer"
      />,
    );
    // The slot renders instead of the default StatusIndicator built from
    // statusKind/statusLabel — a bare "Active" chip never appears.
    expect(screen.getByTestId("dual-status")).toBeTruthy();
    expect(screen.queryByText("Active", { exact: true })).toBeNull();
  });

  it("passes statusNote through to the warning status indicator (action-required = warning dot + note, not an alert pill)", () => {
    render(
      <DetailHeader
        icon={<svg />}
        title="t"
        statusKind="warning"
        statusLabel="Action required"
        statusNote="Quota exceeded"
        id="x"
        idNoun="instance"
      />,
    );
    expect(screen.getByText("Action required · Quota exceeded")).toBeTruthy();
  });
});

describe("DetailHeader — copy-name affordance", () => {
  it("copy-name button flips to Copied + copyButtonCopied class on click", async () => {
    const { default: userEvent } = await import("@testing-library/user-event");
    const user = userEvent.setup();
    render(<DetailHeader icon={<svg />} title="web-prod-01" id="x" idNoun="instance" />);
    const btn = screen.getByRole("button", { name: "Copy name" });
    expect(btn.className).not.toContain("copyButtonCopied");
    await user.click(btn);
    expect(screen.getByRole("button", { name: "Copied" })).toBeTruthy();
    expect(btn.className).toContain("copyButtonCopied");
  });
});

describe("DetailHeader — ID line + copy-id + badges", () => {
  it("renders ID label + id value on the idLine", () => {
    const { container } = render(<DetailHeader icon={<svg />} title="t" id="srv-42" idNoun="instance" />);
    const idLine = container.querySelector('[class*="idLine"]') as HTMLElement;
    expect(idLine).not.toBeNull();
    expect(idLine.querySelector('[class*="idLabel"]')?.textContent).toBe("ID");
    expect(idLine.textContent).toContain("srv-42");
  });

  it("copy-id button uses 'Copy {idNoun} ID' aria-label (multiword noun) and flips to Copied on click", async () => {
    const { default: userEvent } = await import("@testing-library/user-event");
    const user = userEvent.setup();
    render(<DetailHeader icon={<svg />} title="t" id="sg-1" idNoun="security group" />);
    const btn = screen.getByRole("button", { name: "Copy security group ID" });
    await user.click(btn);
    expect(screen.getByRole("button", { name: "Copied" })).toBeTruthy();
  });

  it("renders badges after the ID inside idLine when provided", () => {
    const { container } = render(
      <DetailHeader
        icon={<svg />}
        title="t"
        id="net-1"
        idNoun="network"
        badges={<span data-testid="badge">Shared</span>}
      />,
    );
    const idLine = container.querySelector('[class*="idLine"]') as HTMLElement;
    expect(idLine.querySelector('[data-testid="badge"]')).not.toBeNull();
  });

  it("does not render a badges wrapper when badges are absent", () => {
    const { container } = render(<DetailHeader icon={<svg />} title="t" id="net-1" idNoun="network" />);
    const idLine = container.querySelector('[class*="idLine"]') as HTMLElement;
    expect(idLine.querySelector('[class*="badges"]')).toBeNull();
  });
});

describe("DetailHeader — actions slot", () => {
  it("renders actions as a header sibling, not inside headerMain", () => {
    const { container } = render(
      <DetailHeader
        icon={<svg />}
        title="t"
        id="x"
        idNoun="instance"
        actions={<div data-testid="actions-slot">actions</div>}
      />,
    );
    const header = container.firstElementChild as HTMLElement;
    const headerMain = header.querySelector('[class*="headerMain"]') as HTMLElement;
    expect(headerMain.querySelector('[data-testid="actions-slot"]')).toBeNull();
    expect(header.querySelector('[data-testid="actions-slot"]')).not.toBeNull();
  });
});

describe("DetailHeader — short title", () => {
  it("renders a title <= 7 chars whole, without error (head empty, tail = full)", () => {
    render(<DetailHeader icon={<svg />} title="short" id="x" idNoun="instance" />);
    const heading = screen.getByRole("heading", { level: 1 });
    expect(heading.textContent).toBe("short");
    expect(heading.getAttribute("title")).toBe("short");
  });
});

describe("DetailHeader — clip tracking survives the tooltip toggle", () => {
  // A recording ResizeObserver, and layout that reads like a browser's: a
  // detached element measures 0 × 0, a connected one is clipped while `clipped`.
  let clipped = true;
  const live = new Set<{ target: Element | null; cb: () => void }>();
  class RecordingResizeObserver {
    entry: { target: Element | null; cb: () => void };
    constructor(cb: () => void) {
      this.entry = { target: null, cb };
    }
    observe(el: Element) {
      this.entry.target = el;
      live.add(this.entry);
    }
    unobserve() {}
    disconnect() {
      live.delete(this.entry);
    }
  }
  const widths = (el: Element) => (el.isConnected ? (clipped ? [400, 200] : [200, 200]) : [0, 0]);

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    live.clear();
    clipped = true;
  });

  function setup() {
    vi.stubGlobal("ResizeObserver", RecordingResizeObserver);
    vi.spyOn(HTMLElement.prototype, "scrollWidth", "get").mockImplementation(function (this: HTMLElement) {
      return widths(this)[0];
    });
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(function (this: HTMLElement) {
      return widths(this)[1];
    });
    render(<DetailHeader icon={<svg />} title="a-very-long-instance-name-01" id="i-1" idNoun="instance" />);
  }
  const notify = () => act(() => [...live].forEach((e) => e.cb()));

  it("observes the title span that is in the document, not one the toggle unmounted", () => {
    setup();
    expect(live.size).toBeGreaterThan(0);
    expect([...live].every((e) => e.target?.isConnected)).toBe(true);
  });

  it("stays focusable while the title stays clipped, and stops once it fits", () => {
    setup();
    const h1 = () => screen.getByRole("heading", { level: 1 });
    expect(h1()).toHaveAttribute("tabindex", "0");

    notify();
    expect(h1()).toHaveAttribute("tabindex", "0");

    clipped = false;
    notify();
    expect(h1()).not.toHaveAttribute("tabindex");
  });

  it("reveals the full name on focus only while the title is clipped", async () => {
    setup();
    act(() => screen.getByRole("heading", { level: 1 }).focus());
    expect(await screen.findByRole("tooltip")).toHaveTextContent("a-very-long-instance-name-01");

    act(() => screen.getByRole("heading", { level: 1 }).blur());
    clipped = false;
    notify();
    act(() => screen.getByRole("heading", { level: 1 }).focus());
    expect(screen.queryByRole("tooltip")).toBeNull();
  });
});
