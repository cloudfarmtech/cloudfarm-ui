/**
 * Every clip-prone cell carries a native title equal to its full value; each
 * stacked subnet name in the interface table is titled + clipped.
 */
import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";

import { NetworksSection } from "./server-detail-sections";
import type { ServerDetailView } from "./server-detail-view";

function viewWithNics(): ServerDetailView {
  return {
    id: "srv-1",
    name: "web-prod-01",
    status: "running",
    locked: false,
    fault: null,
    overview: {
      image: { name: "Ubuntu 24.04 LTS" },
      flavor: { name: "m1.large", specs: "4 vCPU · 8 GB · 80 GB" },
      availabilityZone: "fra1-a",
      fixedIps: [{ ip: "10.0.4.21" }],
      floatingIp: null,
      keyPair: null,
      created: "2025-01-15T09:30:00Z",
      updated: "2025-01-16T10:00:00Z",
      tags: [],
      description: "",
      metadata: [],
    },
    security: [],
    networks: [
      {
        port: "web-prod-01-eth0",
        fixed: [{ ip: "10.0.4.21", subnet: "a-very-long-private-subnet-name", cidr: "10.0.4.0/24" }],
        floatingIp: "—",
        network: "private-net",
        mac: "fa:16:3e:00:00:01",
      },
    ],
    volumes: [],
    snapshots: [],
    actionLog: [],
  };
}

describe("NetworksSection — stacked Subnet auto-title", () => {
  it("titles each stacked subnet name with its full value", () => {
    render(
      <NetworksSection
        view={viewWithNics()}
        onConfirm={() => {}}
        onDialog={() => {}}
        actionsMode="live"
      />,
    );
    const subnet = screen.getByText("a-very-long-private-subnet-name");
    expect(subnet).toHaveAttribute("title", "a-very-long-private-subnet-name");
  });
});
