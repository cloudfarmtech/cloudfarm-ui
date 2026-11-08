import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";

import { OverviewSection } from "./ServerDetailClient";
import type { OverviewData, ServerDetailView } from "./server-detail-view";

// next/navigation is pulled in transitively by the client module; stub it so the
// import graph resolves in jsdom (OverviewSection itself uses no router).
vi.mock("next/navigation", () => ({
  useParams: () => ({}),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}));

/* ======================================================================== *
 * An instance with no tags renders the same em-dash placeholder used for an
 * empty Floating IP, never a blank labeled "Tags" area.
 * ======================================================================== */

// Every other field is given a real value so the ONLY em-dash the section can
// emit is the one under Tags — making the assertion unambiguous.
function overview(tags: string[]): OverviewData {
  return {
    image: { name: "Ubuntu 24.04 LTS" },
    flavor: { name: "m1.large", specs: "4 vCPU · 8 GB · 80 GB" },
    availabilityZone: "fra1-a",
    fixedIps: [{ ip: "10.0.4.21" }],
    floatingIp: { ip: "203.0.113.21" },
    keyPair: { name: "deploy-key" },
    created: "2025-01-15T12:00:00Z",
    updated: "2025-01-20T12:00:00Z",
    tags,
    description: "Primary production web node.",
    metadata: [{ key: "env", value: "production" }],
  };
}

function viewWith(tags: string[]): ServerDetailView {
  return {
    id: "srv-1",
    name: "web-prod-01",
    status: "running",
    locked: false,
    fault: null,
    overview: overview(tags),
    security: [],
    networks: [],
    volumes: [],
    snapshots: [],
    actionLog: [],
  };
}

describe("OverviewSection — empty Tags placeholder", () => {
  it("renders an em-dash when the tag set is empty", () => {
    render(<OverviewSection view={viewWith([])} blocked={false} onEdit={() => {}} admin={false} />);
    expect(screen.getByText("—")).toBeInTheDocument();
  });

  it("renders the tag chips and no placeholder when tags are present", () => {
    render(
      <OverviewSection view={viewWith(["web", "prod"])} blocked={false} onEdit={() => {}} admin={false} />,
    );
    expect(screen.getByText("web")).toBeInTheDocument();
    expect(screen.getByText("prod")).toBeInTheDocument();
    expect(screen.queryByText("—")).not.toBeInTheDocument();
  });
});

/* ======================================================================== *
 * Created/Updated render through `ValueCell`'s `ValueDateTime` (raw ISO in, the
 * one canonical format out + a native `<time dateTime>` element), the same
 * member every other detail screen uses — not a preformatted string through the
 * plain-text `ValueText`, which never emits `<time>`.
 * ======================================================================== */
describe("OverviewSection — Created/Updated render through ValueDateTime", () => {
  it("emits a native <time dateTime> element for both fields, carrying the raw ISO value", () => {
    const { container } = render(
      <OverviewSection view={viewWith([])} blocked={false} onEdit={() => {}} admin={false} />,
    );
    const times = container.querySelectorAll("time");
    expect(times).toHaveLength(2);
    expect(Array.from(times).map((t) => t.getAttribute("dateTime"))).toEqual([
      "2025-01-15T12:00:00Z",
      "2025-01-20T12:00:00Z",
    ]);
    // The canonical `formatDateTime` rendering — day/month/year (time is
    // locale-rendered, so only the date portion is timezone-stable here).
    expect(times[0].textContent).toMatch(/15 Jan 2025/);
    expect(times[1].textContent).toMatch(/20 Jan 2025/);
  });
});
