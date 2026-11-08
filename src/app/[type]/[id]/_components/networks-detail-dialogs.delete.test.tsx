import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { DeleteConfirmDialog } from "./networks-detail-dialogs";
import { emptyView } from "./networks-detail-view";

/**
 * The delete-confirm cascade line is pluralization-aware:
 * "1 subnet" (singular) / "N subnets" (plural), never "1 subnets".
 */
function renderDelete(subnetsCount: number) {
  const view = { ...emptyView("net-1"), name: "demo-net", subnetsCount };
  return render(
    <DeleteConfirmDialog view={view} open onClose={() => {}} />,
  );
}

describe("DeleteConfirmDialog — subnet count pluralization", () => {
  it("renders singular '1 subnet' when there is one subnet", () => {
    renderDelete(1);
    expect(screen.getByText(/Cascades 1 subnet and the network’s own DHCP port/)).toBeInTheDocument();
    expect(screen.queryByText(/1 subnets/)).not.toBeInTheDocument();
  });

  it("renders plural 'N subnets' when there is more than one subnet", () => {
    renderDelete(2);
    expect(screen.getByText(/Cascades 2 subnets and the network’s own DHCP port/)).toBeInTheDocument();
  });

  it("claims nothing else is using the network, not merely no instances or routers", () => {
    // This dialog only opens when the pre-flight found no port Neutron would refuse to cascade,
    // so the all-clear must cover every kind of port. Naming instances and routers alone would
    // read as a clean bill of health while an unattached user port could still answer 409.
    renderDelete(1);
    expect(screen.getByText(/Nothing else is using this network/)).toBeInTheDocument();
    expect(screen.queryByText(/No instance or router ports/)).not.toBeInTheDocument();
  });
});
