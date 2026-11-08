/**
 * OverviewSection.order-and-treatment.test.tsx — the Instance-detail Overview
 * grid's field ORDER and per-value TREATMENT, plus the two values whose detail
 * surface is a dialog.
 *
 * Order and treatment are the two things a value grid gets wrong silently: a
 * field in the wrong slot still renders, and a value in the wrong type
 * treatment still reads. Both are pinned here.
 *
 * Neither resource has a detail ROUTE in this UI, but both DO have a detail
 * surface: the shared `ViewFlavorDialog` / `ViewKeyPairDialog` the Flavors and
 * Key Pairs lists open from their Name cells, filled from `GET /flavors/{id}`
 * and `GET /os-keypairs/{name}`. So the Overview value is that same identity
 * cell — a link-coloured button that opens the same dialog and never navigates
 * — not dead mono text.
 *
 * Both resources outlive nothing: a flavor or key pair can be deleted while the
 * instances built from it keep running. When the read can't resolve one, the
 * handler is absent and the value falls back to plain text rather than offering
 * an affordance that would open an empty dialog.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { OverviewSection } from "./server-detail-sections";
import type { OverviewData, ServerDetailView } from "./server-detail-view";

vi.mock("next/navigation", () => ({
  useParams: () => ({}),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}));

function overview(): OverviewData {
  return {
    image: { name: "Ubuntu 24.04 LTS", href: "/images/img-ubuntu-2404" },
    flavor: { name: "m1.large", specs: "4 vCPU · 8 GiB · 80 GiB", id: "flv-m1-large" },
    availabilityZone: "fra1-a",
    fixedIps: [{ ip: "10.0.4.21" }],
    floatingIp: null,
    keyPair: { name: "deploy@example.test" },
    created: "2025-01-15T12:00:00Z",
    updated: "2025-01-20T12:00:00Z",
    tags: [],
    description: "",
    metadata: [],
  };
}

const VIEW: ServerDetailView = {
  id: "srv-1",
  name: "web-prod-01",
  status: "running",
  locked: false,
  fault: null,
  overview: overview(),
  security: [],
  networks: [],
  volumes: [],
  snapshots: [],
  actionLog: [],
};

function base() {
  return { view: VIEW, blocked: false, onEdit: vi.fn(), admin: false };
}

describe("OverviewSection — Flavor opens the shared View dialog", () => {
  it("renders the flavor name as a View button once the flavor resolves", async () => {
    const onViewFlavor = vi.fn();
    const user = userEvent.setup();
    render(<OverviewSection {...base()} onViewFlavor={onViewFlavor} />);

    const btn = screen.getByRole("button", { name: "m1.large" });
    await user.click(btn);
    expect(onViewFlavor).toHaveBeenCalled();
  });

  it("keeps the specs tooltip on that button — hovering still answers what the flavor is", () => {
    render(<OverviewSection {...base()} onViewFlavor={vi.fn()} />);
    expect(screen.getByRole("button", { name: "m1.large" })).toHaveAttribute(
      "title",
      "View m1.large — 4 vCPU · 8 GiB · 80 GiB",
    );
  });

  // The VALUE tier's link treatment (Sans 14 / --fw-link / --text-link), not
  // the Flavors list's mono identity cell: a value slot on a detail page reads
  // at the value tier, and must be indistinguishable from Image beside it.
  // The typography itself lives in CSS `composes`, which the jsdom CSS-module
  // stub flattens away — so it is pinned at source.
  it("renders Flavor and Key Pair as buttons, Image as a link — all three the value-tier link", () => {
    render(<OverviewSection {...base()} onViewFlavor={vi.fn()} onViewKeyPair={vi.fn()} />);
    expect(screen.getByRole("button", { name: "m1.large" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "deploy@example.test" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Ubuntu 24.04 LTS" })).toBeInTheDocument();

    const css = readFileSync(
      resolve(__dirname, "../../../../components/patterns/ValueCell.module.css"),
      "utf8",
    );
    // One source of truth: the button treatment is the anchor treatment plus a
    // button reset. If someone re-declares the type properties here instead,
    // the two can drift and this fails.
    expect(css).toMatch(/\.linkButton\s*\{[^}]*composes:\s*link;/);
  });

  it("falls back to plain text when the flavor no longer resolves", () => {
    render(<OverviewSection {...base()} />);
    expect(screen.queryByRole("button", { name: "m1.large" })).toBeNull();
    expect(screen.getByTitle("4 vCPU · 8 GiB · 80 GiB")).toBeInTheDocument();
  });
});

// The 3-column grid's ORDER is what makes each row answer one question.
// Availability Zone belongs to the addressing row, not trailing Updated: it is a
// placement fact, not a timestamp.
describe("OverviewSection — field order", () => {
  const EXPECTED = [
    "Image",
    "Flavor",
    "Key Pair",
    "Fixed IPs",
    "Floating IP",
    "Availability Zone",
    "Created",
    "Updated",
    "Description",
    "Tags",
  ];

  function labels(): string[] {
    return screen
      .getAllByText(
        /^(Image|Flavor|Key Pair|Fixed IPs|Floating IP|Availability Zone|Created|Updated|Project|Description|Tags)$/,
      )
      .map((el) => el.textContent as string);
  }

  it("reads Image · Flavor · Key Pair / Fixed IPs · Floating IP · AZ / Created · Updated / Description · Tags", () => {
    render(<OverviewSection {...base()} />);
    expect(labels()).toEqual(EXPECTED);
  });

  it("closes the provenance row with the admin-only Project, after Updated", () => {
    render(<OverviewSection {...base()} admin />);
    expect(labels()).toEqual([
      ...EXPECTED.slice(0, 8),
      "Project",
      ...EXPECTED.slice(8),
    ]);
  });
});

// A floating IP in a value slot is an ADDRESS, not a cross-link — mono + copy,
// exactly like Fixed IPs. Image, which HAS a per-id route, stays a link. The two
// show the difference, so both are pinned together.
describe("OverviewSection — Floating IP is an address, Image is a link", () => {
  it("renders the floating IP as plain mono with copy, never an anchor", () => {
    render(<OverviewSection {...base()} view={{ ...VIEW, overview: { ...overview(), floatingIp: { ip: "203.0.113.21" } } }} />);
    expect(screen.getByText("203.0.113.21")).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /203\.0\.113\.21/ })).toBeNull();
    expect(screen.getByRole("button", { name: "Copy 203.0.113.21" })).toBeInTheDocument();
  });

  it("keeps Image a real link — it has a per-id route, the floating IP does not", () => {
    render(<OverviewSection {...base()} />);
    expect(screen.getByRole("link", { name: "Ubuntu 24.04 LTS" })).toHaveAttribute(
      "href",
      "/images/img-ubuntu-2404",
    );
  });
});

// Loading and settled-error are DISTINCT renders, not one value with a
// hover-only caveat. The "couldn't confirm" marker must not fire during ordinary
// loading (the networks read routinely settles after Overview first renders),
// and each loading/error test fails if the two states collapse into one.
describe("OverviewSection — Floating IP loading vs unreadable", () => {
  it('loading: shows a skeleton, never the "Unconfirmed" marker', () => {
    render(
      <OverviewSection
        {...base()}
        view={{
          ...VIEW,
          overview: { ...overview(), floatingIp: null, floatingIpReadState: "loading" },
        }}
      />,
    );
    expect(screen.getByTestId("floating-ip-loading")).toBeInTheDocument();
    expect(screen.queryByText("Unconfirmed")).toBeNull();
  });

  it("settled + errored: shows a PERSISTENTLY VISIBLE marker whose accessible name carries the reason — never a hover-only title", () => {
    render(
      <OverviewSection
        {...base()}
        view={{
          ...VIEW,
          overview: { ...overview(), floatingIp: null, floatingIpReadState: "error" },
        }}
      />,
    );
    // Visible without hovering — plain text content, not a tooltip reveal.
    expect(screen.getByText("Unconfirmed")).toBeInTheDocument();
    // The SAME string is also the accessible name (docs/UI-CONVENTIONS.md's
    // Tooltip rule: "never the sole carrier") — reachable by a screen reader
    // or keyboard user with no hover at all.
    // The label prefixes the reason, so the reason carries its own subject
    // rather than restating "Couldn't be confirmed" after "Unconfirmed".
    expect(screen.getByRole("note")).toHaveAccessibleName(
      "Unconfirmed — This instance’s floating IPs couldn’t be listed, so it may still have one.",
    );
    expect(screen.queryByTestId("floating-ip-loading")).toBeNull();
  });

  it('ready + null: the plain, honest dash — no "Unconfirmed" marker, no skeleton', () => {
    render(<OverviewSection {...base()} />); // base(): floatingIp null, floatingIpReadState unset ⇒ "ready"
    expect(screen.queryByText("Unconfirmed")).toBeNull();
    expect(screen.queryByTestId("floating-ip-loading")).toBeNull();
  });
});

describe("OverviewSection — Key Pair opens the shared View dialog", () => {
  it("renders the key-pair name as a View button once it resolves", async () => {
    const onViewKeyPair = vi.fn();
    const user = userEvent.setup();
    render(<OverviewSection {...base()} onViewKeyPair={onViewKeyPair} />);

    await user.click(screen.getByRole("button", { name: "deploy@example.test" }));
    expect(onViewKeyPair).toHaveBeenCalled();
  });

  it("falls back to plain text when the key pair was deleted after launch", () => {
    render(<OverviewSection {...base()} />);
    expect(screen.queryByRole("button", { name: "deploy@example.test" })).toBeNull();
    expect(screen.getByText("deploy@example.test")).toBeInTheDocument();
  });

  it("never offers the affordance for an instance launched without a key pair", () => {
    const view = { ...VIEW, overview: { ...overview(), keyPair: null } };
    render(<OverviewSection {...base()} view={view} onViewKeyPair={vi.fn()} />);
    expect(screen.queryByRole("button", { name: /deploy@example/ })).toBeNull();
  });
});
