import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import {
  MidClip,
  MissDash,
  ValueAZ,
  ValueAddress,
  ValueBoolean,
  ValueCell,
  ValueCount,
  ValueDateTime,
  ValueLink,
  ValueMono,
  ValueProject,
  ValueSize,
  ValueTags,
  ValueText,
} from "./ValueCell";

// The point of this family is that ONE data type has ONE rendering. These tests
// assert the rules, not the markup: an absent value is always the same dash, a
// size is always binary-labelled, a boolean speaks one of exactly two
// vocabularies, and no type opts out.

describe("MissDash — the ONE empty-value primitive", () => {
  it.each([
    ["text", <ValueText key="t" value={null} />],
    ["count", <ValueCount key="c" value={null} />],
    ["mono", <ValueMono key="m" value="" />],
    ["address", <ValueAddress key="a" value={null} />],
    ["size", <ValueSize key="s" value={null} />],
    ["datetime", <ValueDateTime key="d" value={null} />],
    ["boolean", <ValueBoolean key="b" value={null} />],
    ["az", <ValueAZ key="z" zones={[]} />],
    ["project", <ValueProject key="p" name={null} id={null} />],
    ["link", <ValueLink key="l" href="/x" value={null} />],
    ["tags", <ValueTags key="g" tags={[]} />],
  ])("%s renders the muted dash, never a blank cell", (_name, node) => {
    render(node);
    expect(screen.getByTitle("No value")).toHaveTextContent("—");
  });

  it("is the same element wherever it comes from", () => {
    const { container } = render(<MissDash />);
    expect(container.firstChild).toHaveAttribute("title", "No value");
  });

  // The sub-table context (a SubResourceTable cell) renders the same primitive
  // at its own body-cell size (13), not the Overview value size (14);
  // role/title stay identical.
  it("`dense` keeps the same role/title contract, sized for a sub-table cell", () => {
    const { container } = render(<MissDash dense />);
    const el = container.firstChild as HTMLElement;
    expect(el).toHaveAttribute("role", "presentation");
    expect(el).toHaveAttribute("title", "No value");
    expect(el.textContent).toBe("—");
  });
});

describe("ValueSize — binary math AND binary labels", () => {
  it.each([
    [2254857830, "B", "2.1 GiB"],
    [100, "GiB", "100 GiB"],
    [8192, "MiB", "8 GiB"],
    [512, "MiB", "512 MiB"],
    [0, "GiB", "0 GiB"],
  ] as const)("formats %s %s as %s", (value, from, expected) => {
    render(<ValueSize value={value} from={from} />);
    expect(screen.getByText(expected)).toBeInTheDocument();
  });

  it("never emits an SI label", () => {
    const { container } = render(<ValueSize value={2254857830} />);
    expect(container.textContent).not.toMatch(/\bGB\b|\bMB\b|\bTB\b|\bkB\b/);
  });
});

describe("ValueBoolean — plain text, never a state dot", () => {
  it("renders every boolean as plain text, never a state dot", () => {
    const { container } = render(<ValueBoolean value={true} />);
    expect(screen.getByText("Enabled")).toBeInTheDocument();
    expect(container.querySelector('[class*="dot"]')).toBeNull();
  });

  it("keeps the caller's label pair", () => {
    render(<ValueBoolean value={false} labels={{ on: "Shared", off: "Project" }} />);
    expect(screen.getByText("Project")).toBeInTheDocument();
  });

  it("a static attribute is plain Enabled/Disabled with no dot", () => {
    const { container } = render(<ValueBoolean value={false} />);
    expect(screen.getByText("Disabled")).toBeInTheDocument();
    expect(container.querySelector("[aria-hidden='true']")).toBeNull();
  });

  it("accepts the API's own truthy spellings", () => {
    render(<ValueBoolean value="UP" />);
    expect(screen.getByText("Enabled")).toBeInTheDocument();
  });
});

describe("ValueDateTime", () => {
  // The clock is the runner's local zone, so only the DAY is asserted literally
  // — zero-padding keeps a list ("05 Jun 2026") and a detail page identical.
  it("zero-pads the day and always carries the time", () => {
    render(<ValueDateTime value="2026-06-05T12:34:00Z" />);
    expect(screen.getByText(/^05 Jun 2026, \d{2}:\d{2}$/)).toBeInTheDocument();
  });

  // There is no date-only form: a timestamp shown without its time of day
  // cannot be told from one recorded nearly a day later, which is what a list
  // of same-day snapshots would look like.
  it("renders the time through the `datetime` ValueCell type too", () => {
    render(<ValueCell type="datetime" value="2026-06-05T12:34:00Z" />);
    expect(screen.getByText(/^05 Jun 2026, \d{2}:\d{2}$/)).toBeInTheDocument();
  });
});

describe("ValueLink", () => {
  it("renders a link when there is a route", () => {
    render(<ValueLink href="/networks/1" value="private-net" title="Open network private-net" />);
    expect(screen.getByRole("link", { name: "private-net" })).toHaveAttribute(
      "href",
      "/networks/1",
    );
  });

  it("renders plain text when there is no route — never a fake href", () => {
    render(<ValueLink value="private-net" />);
    expect(screen.queryByRole("link")).toBeNull();
    expect(screen.getByText("private-net")).toBeInTheDocument();
  });

  it("degrades a present-but-unroutable value to STRONG heading text, not body-weight prose", () => {
    render(<ValueLink value="private-net" />);
    const el = screen.getByText("private-net");
    // Never the plain-prose `.text` class (400 weight) — a present resource
    // identity with no route still reads as an identity, matching the
    // sub-table tier's `.unlinkedStrong`.
    expect(el.className).not.toMatch(/\btext\b/);
    expect(el.className).toMatch(/linkUnrouted/);
  });
});

describe("ValueAZ", () => {
  it("joins several zones with commas, and shows no badge", () => {
    const { container } = render(<ValueAZ zones={["fra1-a", "fra1-b"]} />);
    expect(screen.getByText("fra1-a, fra1-b")).toBeInTheDocument();
    expect(container.querySelectorAll("span")).toHaveLength(1);
  });
});

describe("ValueText — end-clip and copy", () => {
  it("wraps by default: no clip class, no title, no copy button", () => {
    const { container } = render(<ValueText value="web-vip-subnet" />);
    const span = container.querySelector("span")!;
    expect(span.className).not.toMatch(/textClip/);
    expect(span.getAttribute("title")).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it('clip="end" keeps the value on one line and puts the FULL string in the tooltip', () => {
    const long = "checkout-gateway-eu-west-1-vip-subnet-internal-example-com";
    const { container } = render(<ValueText value={long} clip="end" />);
    const span = container.querySelector("span")!;
    expect(span.className).toMatch(/textClip/);
    // Truncation is CSS, so the text itself is never cut — that is the point:
    // the accessible name and the copy payload stay whole.
    expect(span.textContent).toBe(long);
    expect(span.getAttribute("title")).toBe(long);
  });

  it("copyable appends the affordance with the caller's label", () => {
    render(<ValueText value="web-vip-subnet" copyable copyLabel="Copy VIP subnet" />);
    expect(screen.getByRole("button", { name: "Copy VIP subnet" })).toBeInTheDocument();
  });

  it("an empty value is still MissDash — clip and copyable never manufacture a value", () => {
    const { container } = render(<ValueText value="" clip="end" copyable />);
    expect(container.textContent).toBe("\u2014");
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("dispatches through ValueCell's default (text) branch, mono untouched", () => {
    const { container } = render(
      <ValueCell value="web-vip-subnet" clip="end" copyable copyLabel="Copy VIP subnet" />,
    );
    expect(container.querySelector("span")!.className).not.toMatch(/mono/);
    expect(screen.getByRole("button", { name: "Copy VIP subnet" })).toBeInTheDocument();
  });

  it('mono keeps MIDDLE clipping — an identifier is distinguished by its tail', () => {
    const { container } = render(
      <ValueCell type="mono" value="b1d9c47e-3a02-4f51-9c2a-7e1f0a4b6d33" clip="middle" />,
    );
    expect(container.innerHTML).toMatch(/midClip/);
  });
});

describe("ValueCell — the type dispatcher", () => {
  it("gives an id the copy affordance by default", () => {
    render(<ValueCell type="id" value="a3f9c21e" />);
    expect(screen.getByRole("button", { name: "Copy a3f9c21e" })).toBeInTheDocument();
  });

  it("gives an address the copy affordance by default", () => {
    render(<ValueCell type="ip" value="10.20.0.14" />);
    expect(screen.getByRole("button", { name: "Copy 10.20.0.14" })).toBeInTheDocument();
  });

  it("leaves a plain mono value without one unless asked", () => {
    render(<ValueCell type="mono" value="qcow2" />);
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("routes a numeric service parameter to the mono rendering, not the count one", () => {
    // MTU is Mono 13; a count of interfaces is proportional Sans 14. Both are
    // "a small integer", so the split must come from the type, not the page.
    const { container: mtu } = render(<ValueCell type="numeric" value={1500} />);
    const { container: count } = render(<ValueCell type="count" value={1500} />);
    expect(mtu.firstChild).not.toEqual(count.firstChild);
    expect(count.textContent).toBe("1,500");
  });

  it("falls back to text for an unknown type rather than rendering nothing", () => {
    render(<ValueCell value="plain" />);
    expect(screen.getByText("plain")).toBeInTheDocument();
  });
});

/* ========================================================================= *
 * MidClip's boundary space must survive both the DOM (textContent, and
 * therefore the accessible name DetailHeader's sibling comment warns is
 * computed from these children) and CSS (the painted text): a trailing space
 * at the end of the `midClipHead` inline box collapses, which is invisible
 * whenever the split lands mid-word (`Attach volume`) but turns `Rebuild ` +
 * `instance` into `Rebuildinstance` whenever it lands exactly on the
 * separating space.
 * ========================================================================= */

describe("MidClip boundary space", () => {
  it("keeps the space when the clip boundary lands on one", () => {
    const view = render(<MidClip text="Rebuild instance" tail={8} />);
    expect(view.container.textContent).toBe("Rebuild instance");
    // The head must not end in a bare space that CSS will collapse.
    const head = view.container.querySelector('[class*="midClipHead"]');
    expect(head?.textContent).not.toMatch(/ $/);
  });

  it("leaves a mid-word split alone", () => {
    const view = render(<MidClip text="Attach volume" tail={8} />);
    expect(view.container.textContent).toBe("Attach volume");
  });
});

describe("copy affordance — only for a value that has text to copy", () => {
  it("copies a string or number value", () => {
    render(<ValueMono value="abc-123" copyable copyLabel="Copy id" />);
    expect(screen.getByRole("button", { name: "Copy id" })).toBeInTheDocument();
    render(<ValueText value={42} copyable copyLabel="Copy count" />);
    expect(screen.getByRole("button", { name: "Copy count" })).toBeInTheDocument();
  });

  it("renders an element value without a copy button, never copying '[object Object]'", () => {
    render(<ValueMono value={<b>abc</b>} copyable copyLabel="Copy mono" />);
    render(<ValueText value={<i>name</i>} copyable copyLabel="Copy text" />);
    expect(screen.getByText("abc")).toBeInTheDocument();
    expect(screen.getByText("name")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Copy (mono|text)/ })).toBeNull();
  });
});
